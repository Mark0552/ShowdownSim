/**
 * Extra base attempt phase handlers.
 */

import { rollD20, getRollSequence } from '../dice.js';
import { playerHasIcon, canUseIcon, recordIconUse } from '../icons.js';
import { OUTFIELD_POSITIONS, gIconEligible } from '../fielding.js';
import { addBatterStat, addPitcherStat, updateWLTracker } from '../stats.js';
import { advanceBatter, endHalfInning } from './baserunning.js';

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

    if (outcome === 'FB' && state.outs < 3) {
        // Tag-up: 2-out bonus uses outs BEFORE the fly ball (outsBeforeSwing), not after.
        // The FB itself adds an out, so with 1 out before → 2 outs now, but the tag-up
        // shouldn't get the 2-out bonus since there were only 1 out when the ball was hit.
        const outsBeforeFB = state.outsBeforeSwing || 0;
        // Runner on 3rd can try to score
        if (bases.third) {
            const runner = battingTeam.lineup.find(p => p.cardId === bases.third);
            if (runner) {
                const target = runner.speed + 5 + (outsBeforeFB >= 2 ? 5 : 0);
                eligible.push({ runnerId: runner.cardId, runnerName: runner.name, fromBase: 'third', toBase: 'home', runnerSpeed: runner.speed, targetWithBonuses: target });
            }
        }
        // Runner on 2nd can try for 3rd on FB tag-up
        if (bases.second) {
            const runner = battingTeam.lineup.find(p => p.cardId === bases.second);
            if (runner) {
                const target = runner.speed + (outsBeforeFB >= 2 ? 5 : 0);
                eligible.push({ runnerId: runner.cardId, runnerName: runner.name, fromBase: 'second', toBase: 'third', runnerSpeed: runner.speed, targetWithBonuses: target });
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

    const sent = eligible.filter(e => sentIds.includes(e.runnerId));
    if (sent.length === 0) return handleHoldRunners(state);

    // A runner cannot take a base that is still occupied: the runner ahead
    // of him has to be sent too, otherwise the throw handler would write
    // him over that runner.
    const sentRunnerIds = new Set(sent.map(e => e.runnerId));
    const blocked = sent.some(e => {
        const occupant = e.toBase === 'home' ? null : state.bases[e.toBase];
        return occupant && !sentRunnerIds.has(occupant);
    });
    if (blocked) return state;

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
    const side = state.halfInning === 'top' ? 'away' : 'home';

    const roll = rollD20();
    let ofFielding = fieldingTeam.totalOutfieldFielding;
    let goldGloveUsed = false;

    // G icon — defense chooses which player's G to use (must be an outfielder
    // for extra-base throws, AND on-card at their assigned position).
    if (action.goldGloveCardId) {
        const gPlayer = fieldingTeam.lineup.find(p => p.cardId === action.goldGloveCardId);
        const gPos = gPlayer ? (gPlayer.assignedPosition || '').replace(/-\d+$/, '') : '';
        if (gPlayer
            && playerHasIcon(gPlayer, 'G')
            && canUseIcon(fieldingTeam, gPlayer.cardId, 'G')
            && OUTFIELD_POSITIONS.includes(gPos)
            && gIconEligible(gPlayer, gPlayer.assignedPosition)) {
            ofFielding += 10;
            goldGloveUsed = true;
            fieldingTeam = recordIconUse(fieldingTeam, gPlayer.cardId, 'G');
        }
    }

    const defenseTotal = roll + ofFielding;
    // Defense must BEAT the target. Ties go to runner.
    const safe = !(defenseTotal > target.targetWithBonuses);

    const bases = { ...state.bases };
    const newScore = { ...state.score };
    const logs = [];
    let outs = state.outs;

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
            newScore[side]++;
            logs.push(`${target.runnerName} scores! Spd ${target.targetWithBonuses} vs d20(${roll})+OF(${ofFielding})=${defenseTotal}`);
        } else {
            bases[target.toBase] = runnerIdAtFromBase[target.fromBase];
            logs.push(`${target.runnerName} advances to ${target.toBase}! Target ${target.targetWithBonuses} vs ${defenseTotal}`);
        }
    } else {
        outs++;
        // Rule 4: if thrown out going to 3rd, a runner going home still scores
        const otherHomeRunner = eligible.find(e => e.runnerId !== target.runnerId && e.toBase === 'home');
        if (target.toBase === 'third' && otherHomeRunner) {
            // The home runner scores even if this out is the 3rd out
            newScore[side]++;
            logs.push(`${target.runnerName} thrown out at 3rd, but ${otherHomeRunner.runnerName}'s run still scores!`);
        } else {
            logs.push(`${target.runnerName} thrown out! Target ${target.targetWithBonuses} vs d20(${roll})+OF(${ofFielding})=${defenseTotal}`);
        }
        // Target's from-base was already cleared by the pre-clear above.
    }

    const pendingExtraBaseResult = {
        runnerId: target.runnerId, runnerName: target.runnerName,
        roll, defenseTotal, runnerSpeed: target.targetWithBonuses, safe, goldGloveUsed,
    };

    let battingTeam = { ...state[battingSide] };
    const batterId = battingTeam.lineup[battingTeam.currentBatterIndex]?.cardId;
    // Guard so SF is credited at most once per play (physically there's only
    // ever one tag-up from 3rd on a given FB, but belt-and-suspenders).
    let sfCreditedThisPlay = false;
    if (safe && target.toBase === 'home') {
        const rpi = [...battingTeam.runsPerInning];
        while (rpi.length < state.inning) rpi.push(0);
        rpi[state.inning - 1] = (rpi[state.inning - 1] || 0) + 1;
        battingTeam.runsPerInning = rpi;
        battingTeam = addBatterStat(battingTeam, target.runnerId, 'r');
        // RBI for any runner scored by the batter's extra-base play
        if (batterId) battingTeam = addBatterStat(battingTeam, batterId, 'rbi');
        // SF: runner scores from 3rd on a fly ball tag-up (at most one per FB)
        if (state.lastOutcome === 'FB' && target.fromBase === 'third' && !sfCreditedThisPlay) {
            if (batterId) battingTeam = addBatterStat(battingTeam, batterId, 'sf');
            sfCreditedThisPlay = true;
        }
    }

    // Track thrown-out-at-3rd scenario where home runner still scores.
    // The newScore[side]++ for that run was already done above (line ~152),
    // so here we only credit stats. This runner must ALSO be excluded from
    // the "remaining" auto-advance loop below to prevent double counting.
    let alreadyScoredRunnerId = null;
    if (!safe && target.toBase === 'third') {
        const otherHomeRunner = eligible.find(e => e.runnerId !== target.runnerId && e.toBase === 'home');
        if (otherHomeRunner) {
            alreadyScoredRunnerId = otherHomeRunner.runnerId;
            battingTeam = addBatterStat(battingTeam, otherHomeRunner.runnerId, 'r');
            // RBI to batter for the run produced by their action
            if (batterId) battingTeam = addBatterStat(battingTeam, batterId, 'rbi');
            const rpi2 = [...battingTeam.runsPerInning];
            while (rpi2.length < state.inning) rpi2.push(0);
            rpi2[state.inning - 1] = (rpi2[state.inning - 1] || 0) + 1;
            battingTeam.runsPerInning = rpi2;
        }
    }

    // Track outs recorded by current pitcher for IP credit
    const outsThisPlay = outs - state.outs;
    if (outsThisPlay > 0) {
        fieldingTeam.outsRecordedByCurrentPitcher = (fieldingTeam.outsRecordedByCurrentPitcher || 0) + outsThisPlay;
    }

    let newState = {
        ...state, bases, outs, score: newScore,
        // One pending result at a time: it describes the latest fielding play.
        pendingExtraBaseResult, pendingDpResult: null, pendingStealResult: null,
        [fieldingSide]: fieldingTeam, [battingSide]: battingTeam,
        lastRoll: roll, lastRollType: 'extra_base', rollSequence: getRollSequence(),
        gameLog: [...state.gameLog, ...logs],
    };

    // Remaining sent runners advance automatically (defense only gets ONE throw).
    // Exclude the home runner already credited above when the thrown-out-at-3rd
    // path ran — otherwise their score, R, RBI, and RPI would be double counted.
    const remaining = eligible.filter(e =>
        e.runnerId !== target.runnerId && e.runnerId !== alreadyScoredRunnerId
    );
    for (const runner of remaining) {
        if (runner.toBase === 'home') {
            newScore[side]++;
            // from-base already cleared by the pre-clear loop above.
            logs.push(`${runner.runnerName} scores (no throw)`);
            battingTeam = addBatterStat(battingTeam, runner.runnerId, 'r');
            // RBI to batter for any run produced by their at-bat / extra-base play
            if (batterId) battingTeam = addBatterStat(battingTeam, batterId, 'rbi');
            // SF: tag-up from 3rd on FB, if not already credited for this play
            if (state.lastOutcome === 'FB' && runner.fromBase === 'third' && !sfCreditedThisPlay) {
                if (batterId) battingTeam = addBatterStat(battingTeam, batterId, 'sf');
                sfCreditedThisPlay = true;
            }
            const rpi = [...battingTeam.runsPerInning];
            while (rpi.length < state.inning) rpi.push(0);
            rpi[state.inning - 1] = (rpi[state.inning - 1] || 0) + 1;
            battingTeam.runsPerInning = rpi;
        } else {
            // Use snapshot instead of `bases[runner.fromBase]` — that value is
            // null after the pre-clear, so without the snapshot we'd place
            // `null` at the toBase and erase any runner already there.
            bases[runner.toBase] = runnerIdAtFromBase[runner.fromBase];
            logs.push(`${runner.runnerName} advances to ${runner.toBase} (no throw)`);
        }
    }
    // Credit pitcher with all runs scored during extra base play
    const totalRunsThisPlay = newScore[side] - (state.score[side] || 0);
    if (totalRunsThisPlay > 0) {
        fieldingTeam = addPitcherStat(fieldingTeam, fieldingTeam.pitcher.cardId, 'r', totalRunsThisPlay);
    }

    // Re-apply updated bases/score/teams. `logs` holds every line of this
    // play, so rebuild the log from the pre-play state rather than appending
    // to newState.gameLog, which already has the lines pushed before the loop.
    newState = { ...newState, bases, score: newScore, [fieldingSide]: fieldingTeam, [battingSide]: battingTeam, gameLog: [...state.gameLog, ...logs] };

    if (newScore.home !== state.score.home || newScore.away !== state.score.away) {
        newState = updateWLTracker(newState, state.score.home, state.score.away);
    }

    if (outs >= 3) return endHalfInning(newState);
    if (state.inning >= 9 && state.halfInning === 'bottom' && newScore.home > newScore.away) {
        return { ...newState, phase: 'game_over', isOver: true, winnerId: state.homeTeam.userId, gameLog: [...newState.gameLog, 'Walk-off! Home team wins!'] };
    }
    return advanceBatter({ ...newState, extraBaseEligible: null });
}

export function handleSkipExtraBase(state) {
    if (state.phase !== 'extra_base') return state;
    const eligible = state.extraBaseEligible || [];
    const bases = { ...state.bases };
    const newScore = { ...state.score };
    const side = state.halfInning === 'top' ? 'away' : 'home';
    const logs = [];
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    let battingTeam = { ...state[battingSide] };
    let extraRuns = 0;

    // Snapshot + pre-clear: see handleExtraBaseThrow for why. Processing
    // sent runners sequentially would have a trailing runner overwrite a
    // lead runner whose base is about to vacate.
    const runnerIdAtFromBase = {};
    for (const e of eligible) {
        runnerIdAtFromBase[e.fromBase] = bases[e.fromBase];
        bases[e.fromBase] = null;
    }

    for (const runner of eligible) {
        if (runner.toBase === 'home') {
            newScore[side]++; extraRuns++;
            logs.push(`${runner.runnerName} scores (no throw)`);
        } else {
            bases[runner.toBase] = runnerIdAtFromBase[runner.fromBase];
            logs.push(`${runner.runnerName} advances to ${runner.toBase} (no throw)`);
        }
    }

    if (extraRuns > 0) {
        const rpi = [...battingTeam.runsPerInning];
        while (rpi.length < state.inning) rpi.push(0);
        rpi[state.inning - 1] = (rpi[state.inning - 1] || 0) + extraRuns;
        battingTeam.runsPerInning = rpi;
    }

    // Record R stat for runners who scored + RBI for the batter; SF if FB tag-up.
    const batterIdSkip = battingTeam.lineup[battingTeam.currentBatterIndex]?.cardId;
    let sfCreditedSkip = false;
    for (const runner of eligible) {
        if (runner.toBase === 'home') {
            battingTeam = addBatterStat(battingTeam, runner.runnerId, 'r');
            // RBI for every run the batter caused (matches applyResult convention)
            if (batterIdSkip) battingTeam = addBatterStat(battingTeam, batterIdSkip, 'rbi');
            // SF at most once per play
            if (state.lastOutcome === 'FB' && runner.fromBase === 'third' && !sfCreditedSkip) {
                if (batterIdSkip) battingTeam = addBatterStat(battingTeam, batterIdSkip, 'sf');
                sfCreditedSkip = true;
            }
        }
    }

    // Credit pitcher with runs scored
    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    let fieldingTeamSkip = { ...state[fieldingSide] };
    if (extraRuns > 0) {
        fieldingTeamSkip = addPitcherStat(fieldingTeamSkip, fieldingTeamSkip.pitcher.cardId, 'r', extraRuns);
    }
    let newState = { ...state, bases, score: newScore, extraBaseEligible: null, [battingSide]: battingTeam, [fieldingSide]: fieldingTeamSkip, gameLog: [...state.gameLog, ...logs] };
    if (extraRuns > 0) newState = updateWLTracker(newState, state.score.home, state.score.away);
    if (state.inning >= 9 && state.halfInning === 'bottom' && newScore.home > newScore.away) {
        return { ...newState, phase: 'game_over', isOver: true, winnerId: state.homeTeam.userId, gameLog: [...newState.gameLog, 'Walk-off! Home team wins!'] };
    }
    return advanceBatter(newState);
}
