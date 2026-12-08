/**
 * Extra base attempt phase handlers.
 */

import { rollD20 } from '../dice.js';
import { playerHasIcon, canUseIcon, recordIconUse } from '../icons.js';
import { OUTFIELD_POSITIONS, gIconEligible } from '../fielding.js';
import { addBatterStat } from '../stats.js';
import { advanceBatter, scoreRuns, finishPlay } from './baserunning.js';
import { refuse } from '../refusal.js';

export function checkExtraBaseEligible(state, outcome) {
    const bases = state.bases;
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const battingTeam = state[battingSide];
    const batterId = battingTeam.lineup[battingTeam.currentBatterIndex]?.cardId;
    const eligible = [];
    const outsBeforeSwing = state.outsBeforeSwing || 0;

    if (outcome === 'S' || outcome === 'SPlus') {
        // Runner on 3rd (was on 2nd) can try for home
        if (bases.third) {
            const runner = battingTeam.lineup.find(p => p.cardId === bases.third);
            if (runner) {
                const target = runner.speed + 5 + (outsBeforeSwing >= 2 ? 5 : 0); // +5 home, +5 2-out
                eligible.push({ runnerId: runner.cardId, runnerName: runner.name, fromBase: 'third', toBase: 'home', runnerSpeed: runner.speed, targetWithBonuses: target });
            }
        }
        // Runner on 2nd (was on 1st) can try for 3rd
        // But NOT the batter who auto-advanced to 2nd on S+ (that advance IS the S+ bonus)
        if (bases.second && !(outcome === 'SPlus' && bases.second === batterId)) {
            const runner = battingTeam.lineup.find(p => p.cardId === bases.second);
            if (runner) {
                const target = runner.speed + (outsBeforeSwing >= 2 ? 5 : 0); // no home bonus
                eligible.push({ runnerId: runner.cardId, runnerName: runner.name, fromBase: 'second', toBase: 'third', runnerSpeed: runner.speed, targetWithBonuses: target });
            }
        }
    }

    if (outcome === 'DB') {
        // Runner on 3rd (was on 1st) can try for home
        if (bases.third) {
            const runner = battingTeam.lineup.find(p => p.cardId === bases.third);
            if (runner) {
                const target = runner.speed + 5 + (outsBeforeSwing >= 2 ? 5 : 0);
                eligible.push({ runnerId: runner.cardId, runnerName: runner.name, fromBase: 'third', toBase: 'home', runnerSpeed: runner.speed, targetWithBonuses: target });
            }
        }
    }

    if (outcome === 'FB') {
        // Tag-up. There is never a 2-out bonus here: the bonus goes by the
        // outs BEFORE the ball was hit (the fly ball itself adds one), and a
        // fly ball hit with two outs ends the inning before any tag-up.
        // Runner on 3rd can try to score
        if (bases.third) {
            const runner = battingTeam.lineup.find(p => p.cardId === bases.third);
            if (runner) {
                const target = runner.speed + 5; // +5 home
                eligible.push({ runnerId: runner.cardId, runnerName: runner.name, fromBase: 'third', toBase: 'home', runnerSpeed: runner.speed, targetWithBonuses: target });
            }
        }
        // Runner on 2nd can try for 3rd on FB tag-up
        if (bases.second) {
            const runner = battingTeam.lineup.find(p => p.cardId === bases.second);
            if (runner) {
                eligible.push({ runnerId: runner.cardId, runnerName: runner.name, fromBase: 'second', toBase: 'third', runnerSpeed: runner.speed, targetWithBonuses: runner.speed });
            }
        }
    }

    return eligible.length > 0 ? eligible : null;
}

export function handleSendRunners(state, action) {
    if (state.phase !== 'extra_base_offer') return state;
    const eligible = state.extraBaseEligible || [];
    const sentIds = action.runnerIds ?? [];
    if (!Array.isArray(sentIds)) return state;
    if (sentIds.length === 0) return handleHoldRunners(state);

    // Holding is said by sending nobody. A list that names only runners who
    // may not go is a mistake, not a decision to hold: the offer stays open.
    const sent = eligible.filter(e => sentIds.includes(e.runnerId));
    if (sent.length === 0) return state;

    // A runner cannot take a base that is still occupied: the runner ahead
    // of him has to be sent too, otherwise the throw handler would write
    // him over that runner.
    const sentRunnerIds = new Set(sent.map(e => e.runnerId));
    const blocked = sent.find(e => {
        const occupant = e.toBase === 'home' ? null : state.bases[e.toBase];
        return occupant && !sentRunnerIds.has(occupant);
    });
    if (blocked) {
        const ahead = eligible.find(e => e.runnerId === state.bases[blocked.toBase]);
        refuse(`${blocked.runnerName} cannot go unless ${ahead ? ahead.runnerName : 'the runner ahead of him'} goes too`);
    }

    const logs = sent.map(r => `${r.runnerName} sent for ${r.toBase}`);
    return { ...state, phase: 'extra_base', extraBaseEligible: sent, gameLog: [...state.gameLog, ...logs] };
}

export function handleHoldRunners(state) {
    if (state.phase !== 'extra_base_offer') return state;
    return advanceBatter({ ...state, extraBaseEligible: null });
}

export function handleExtraBaseThrow(state, action) {
    if (state.phase !== 'extra_base') return state;
    const eligible = state.extraBaseEligible;
    if (!eligible || eligible.length === 0) return advanceBatter({ ...state, extraBaseEligible: null });

    const target = eligible.find(e => e.runnerId === action.runnerId);
    if (!target) return state;

    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    let fieldingTeam = { ...state[fieldingSide] };

    let ofFielding = fieldingTeam.totalOutfieldFielding;
    let goldGloveUsed = false;

    // G icon — defense chooses which player's G to use (must be an outfielder
    // for extra-base throws, AND on-card at their assigned position). A
    // glove that cannot be used refuses the throw, before the die is rolled:
    // the sender asked for this throw with +10, not for the bare one.
    if (action.goldGloveCardId) {
        const gPlayer = fieldingTeam.lineup.find(p => p.cardId === action.goldGloveCardId);
        const gPos = gPlayer ? (gPlayer.assignedPosition || '').replace(/-\d+$/, '') : '';
        if (!gPlayer
            || !playerHasIcon(gPlayer, 'G')
            || !canUseIcon(fieldingTeam, gPlayer.cardId, 'G')
            || !OUTFIELD_POSITIONS.includes(gPos)
            || !gIconEligible(gPlayer, gPlayer.assignedPosition)) {
            refuse('That Gold Glove cannot be used on this throw');
        }
        ofFielding += 10;
        goldGloveUsed = true;
        fieldingTeam = recordIconUse(fieldingTeam, gPlayer.cardId, 'G');
    }

    const roll = rollD20();
    const defenseTotal = roll + ofFielding;
    // Defense must BEAT the target. Ties go to runner.
    const safe = !(defenseTotal > target.targetWithBonuses);
    // Every line that reports this throw carries the die: the client counts
    // a fielding roll by the d20(N) in the log.
    const throwMath = `d20(${roll})+OF(${ofFielding})=${defenseTotal}`;

    const bases = { ...state.bases };
    const logs = [];
    let outs = state.outs;
    // Runners who cross the plate on this play, in the order it happens
    const scored = [];

    // Snapshot each sent runner's cardId AT THEIR FROM-BASE before any mutation,
    // and pre-clear those from-bases. This prevents a collision when the target
    // is a trailing runner advancing into a base that a lead runner is about to
    // vacate (e.g. single w/ runners on 1st+2nd: target = runner-to-3rd SAFE,
    // remaining = runner-to-home — without the snapshot, the target's
    // `bases[toBase] = bases[fromBase]` would overwrite the lead runner on 3rd,
    // and the remaining loop would then clear the just-placed target as if
    // they vanished, producing the phantom-out-at-third animation bug.
    const runnerIdAtFromBase = {};
    for (const e of eligible) {
        runnerIdAtFromBase[e.fromBase] = bases[e.fromBase];
        bases[e.fromBase] = null;
    }

    if (safe) {
        if (target.toBase === 'home') {
            scored.push(target.runnerId);
            logs.push(`${target.runnerName} scores! Spd ${target.targetWithBonuses} vs ${throwMath}`);
        } else {
            bases[target.toBase] = runnerIdAtFromBase[target.fromBase];
            logs.push(`${target.runnerName} advances to ${target.toBase}! Target ${target.targetWithBonuses} vs ${throwMath}`);
        }
    } else {
        outs++;
        // Rule 4: if thrown out going to 3rd, a runner going home still scores
        const otherHomeRunner = eligible.find(e => e.runnerId !== target.runnerId && e.toBase === 'home');
        if (target.toBase === 'third' && otherHomeRunner) {
            // The home runner scores even if this out is the 3rd out
            scored.push(otherHomeRunner.runnerId);
            logs.push(`${target.runnerName} thrown out at 3rd, but ${otherHomeRunner.runnerName}'s run still scores! Target ${target.targetWithBonuses} vs ${throwMath}`);
        } else {
            logs.push(`${target.runnerName} thrown out! Target ${target.targetWithBonuses} vs ${throwMath}`);
        }
        // Target's from-base was already cleared by the pre-clear above.
    }

    // Remaining sent runners advance automatically (defense only gets ONE throw).
    for (const runner of eligible) {
        if (runner.runnerId === target.runnerId || scored.includes(runner.runnerId)) continue;
        if (runner.toBase === 'home') {
            // from-base already cleared by the pre-clear loop above.
            scored.push(runner.runnerId);
            logs.push(`${runner.runnerName} scores (no throw)`);
        } else {
            // Use snapshot instead of `bases[runner.fromBase]` — that value is
            // null after the pre-clear, so without the snapshot we'd place
            // `null` at the toBase and erase any runner already there.
            bases[runner.toBase] = runnerIdAtFromBase[runner.fromBase];
            logs.push(`${runner.runnerName} advances to ${runner.toBase} (no throw)`);
        }
    }

    const pendingExtraBaseResult = {
        runnerId: target.runnerId, runnerName: target.runnerName,
        roll, defenseTotal, runnerSpeed: target.targetWithBonuses, safe, goldGloveUsed,
    };

    let battingTeam = { ...state[battingSide] };
    // The batter whose hit or fly ball started this play gets the RBIs.
    const batterId = battingTeam.lineup[battingTeam.currentBatterIndex]?.cardId;
    // SF: a runner tags up from 3rd and scores on a fly ball, however he
    // scores (beating the throw, no throw, or while the trailing runner is
    // put out at 3rd). A sacrifice fly is not an at-bat, so the AB recorded
    // when the fly ball was caught is taken back.
    const tagUpRun = state.lastOutcome === 'FB' && eligible.some(e =>
        e.fromBase === 'third' && scored.includes(e.runnerId));
    if (tagUpRun && batterId) {
        battingTeam = addBatterStat(battingTeam, batterId, 'sf');
        battingTeam = addBatterStat(battingTeam, batterId, 'ab', -1);
    }

    // Track outs recorded by current pitcher for IP credit
    const outsThisPlay = outs - state.outs;
    if (outsThisPlay > 0) {
        fieldingTeam.outsRecordedByCurrentPitcher = (fieldingTeam.outsRecordedByCurrentPitcher || 0) + outsThisPlay;
    }

    const newState = scoreRuns({
        ...state, bases, outs, extraBaseEligible: null,
        // One pending result at a time: it describes the latest fielding play.
        pendingExtraBaseResult, pendingDpResult: null, pendingStealResult: null,
        [fieldingSide]: fieldingTeam, [battingSide]: battingTeam,
        lastRoll: roll, lastRollType: 'extra_base',
        gameLog: [...state.gameLog, ...logs],
    }, scored, { batterId });

    return finishPlay(newState);
}
