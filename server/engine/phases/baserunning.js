/**
 * Core baserunning: applyResult, plus the steps every play shares — scoring
 * runs (scoreRuns), deciding what follows a resolved play (finishPlay),
 * advanceBatter and endHalfInning.
 */

import { addBatterStat, addPitcherStat, updateWLTracker } from '../stats.js';
import { playerHasIcon, canUseIcon, recordIconUse } from '../icons.js';
import { enterPreAtBat } from './substitutions.js';
import { enterDefenseSetupOrPreAtBat } from './defenseSetup.js';
import { buildGbOptions } from './groundball.js';
import { checkExtraBaseEligible } from './extrabase.js';

export function applyResult(state, outcome, batterId) {
    const bases = { ...state.bases };
    let outs = state.outs;
    const logs = [];
    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const batter = state[battingSide].lineup[state[battingSide].currentBatterIndex];
    let halfInningClean = state.halfInningClean;

    // Who crosses the plate on this result, lead runner first
    const runnersScored = [];

    switch (outcome) {
        case 'SO':
        case 'PU':
            outs++;
            break;

        case 'GB': {
            // Check if this is the 3rd out (simple out, no decisions)
            if (outs + 1 >= 3) {
                outs++;
                break;
            }

            // With 0-1 outs, check if defense has options (DP, force home, hold)
            const gbOptions = buildGbOptions(state, bases);

            if (!gbOptions.canDP && !gbOptions.canHoldRunners && !gbOptions.canHoldThird && !gbOptions.canForceHome) {
                // Every base situation with a runner on offers one of these
                // options, so this is the bases-empty groundout at 1st.
                outs++;
                break;
            }

            // Enter gb_decision phase — outs NOT incremented yet (decision determines who is out)
            return {
                ...state,
                outs, // unchanged — no premature out
                lastOutcome: outcome,
                phase: 'gb_decision',
                gbOptions,
                gameLog: [...state.gameLog, `Ground Ball — defense decides...`],
            };
        }

        case 'FB':
            outs++;
            // Tag-up handled by extra base check below
            break;

        case 'W':
            if (bases.first) {
                if (bases.second) {
                    if (bases.third) { runnersScored.push(bases.third); logs.push('Runner scores on walk'); }
                    bases.third = bases.second;
                }
                bases.second = bases.first;
            }
            bases.first = batterId;
            halfInningClean = false;
            break;

        case 'S': {
            if (bases.third) { runnersScored.push(bases.third); logs.push('Runner scores from third'); }
            bases.third = bases.second || null;
            bases.second = bases.first || null;
            bases.first = batterId;
            halfInningClean = false;
            break;
        }

        case 'SPlus': {
            // S+ = regular single, then batter auto-steals 2nd if open
            if (bases.third) { runnersScored.push(bases.third); logs.push('Runner scores from third'); }
            bases.third = bases.second || null;
            bases.second = bases.first || null;
            bases.first = batterId;
            if (!bases.second) {
                bases.second = batterId;
                bases.first = null;
                logs.push(`${batter.name} steals 2nd on S+ (auto)`);
            }
            halfInningClean = false;
            break;
        }

        case 'DB': {
            if (bases.third) { runnersScored.push(bases.third); }
            if (bases.second) { runnersScored.push(bases.second); }
            if (bases.first) { bases.third = bases.first; }
            else { bases.third = null; }
            bases.second = batterId;
            bases.first = null;
            halfInningClean = false;
            break;
        }

        case 'TR': {
            if (bases.third) { runnersScored.push(bases.third); }
            if (bases.second) { runnersScored.push(bases.second); }
            if (bases.first) { runnersScored.push(bases.first); }
            bases.third = batterId;
            bases.second = null;
            bases.first = null;
            halfInningClean = false;
            break;
        }

        case 'HR': {
            if (bases.third) { runnersScored.push(bases.third); }
            if (bases.second) { runnersScored.push(bases.second); }
            if (bases.first) { runnersScored.push(bases.first); }
            runnersScored.push(batterId); // batter scores too
            if (runnersScored.length > 1) logs.push(`${runnersScored.length}-run homer!`);
            else logs.push('Solo home run!');
            bases.first = null; bases.second = null; bases.third = null;
            halfInningClean = false;
            break;
        }
    }

    const isHit = ['S', 'SPlus', 'DB', 'TR', 'HR'].includes(outcome);
    if (isHit) halfInningClean = false;

    let battingTeam = { ...state[battingSide] };

    // Record batter stats (R and RBI are credited by scoreRuns below)
    // PA = every plate appearance; AB excludes walks, sac bunts, sac flies
    battingTeam = addBatterStat(battingTeam, batterId, 'pa');
    const isAB = !['W', 'SAC'].includes(outcome); // walks and sac bunts don't count as AB
    if (isAB) battingTeam = addBatterStat(battingTeam, batterId, 'ab');
    if (isHit) battingTeam = addBatterStat(battingTeam, batterId, 'h');
    if (outcome === 'W') battingTeam = addBatterStat(battingTeam, batterId, 'bb');
    if (outcome === 'SO') battingTeam = addBatterStat(battingTeam, batterId, 'so');
    if (outcome === 'HR') { battingTeam = addBatterStat(battingTeam, batterId, 'hr'); battingTeam = addBatterStat(battingTeam, batterId, 'tb', 4); }
    if (outcome === 'TR') { battingTeam = addBatterStat(battingTeam, batterId, 'tr'); battingTeam = addBatterStat(battingTeam, batterId, 'tb', 3); }
    if (outcome === 'DB') { battingTeam = addBatterStat(battingTeam, batterId, 'db'); battingTeam = addBatterStat(battingTeam, batterId, 'tb', 2); }
    if (outcome === 'S' || outcome === 'SPlus') battingTeam = addBatterStat(battingTeam, batterId, 'tb', 1);
    // S+ auto-steal: batter is now on 2nd → credit a stolen base
    if (outcome === 'SPlus' && bases.second === batterId) battingTeam = addBatterStat(battingTeam, batterId, 'sb');

    // Track outs recorded by current pitcher for IP credit
    const outsThisPlay = outs - state.outs;

    // Record pitcher stats
    let fieldingTeamUpdated = { ...state[fieldingSide] };
    if (outsThisPlay > 0) {
        fieldingTeamUpdated.outsRecordedByCurrentPitcher = (fieldingTeamUpdated.outsRecordedByCurrentPitcher || 0) + outsThisPlay;
    }
    const pitcherId = fieldingTeamUpdated.pitcher.cardId;
    fieldingTeamUpdated = addPitcherStat(fieldingTeamUpdated, pitcherId, 'bf');
    if (isHit) fieldingTeamUpdated = addPitcherStat(fieldingTeamUpdated, pitcherId, 'h');
    if (outcome === 'W') fieldingTeamUpdated = addPitcherStat(fieldingTeamUpdated, pitcherId, 'bb');
    if (outcome === 'SO') fieldingTeamUpdated = addPitcherStat(fieldingTeamUpdated, pitcherId, 'so');
    if (outcome === 'HR') fieldingTeamUpdated = addPitcherStat(fieldingTeamUpdated, pitcherId, 'hr');

    // If S+ actually advanced the batter to 2nd, that auto-steal counts as
    // their one allowed steal for this trip to the bases.
    const runnersAlreadyStole = (outcome === 'SPlus' && bases.second === batterId)
        ? [...(state.runnersAlreadyStole || []), batterId]
        : (state.runnersAlreadyStole || []);

    const newState = scoreRuns({
        ...state, bases, outs, pendingDpResult: null, halfInningClean,
        runnersAlreadyStole,
        gameLog: [...state.gameLog, ...logs],
        [battingSide]: battingTeam,
        [fieldingSide]: fieldingTeamUpdated,
    }, runnersScored, { batterId });

    // Extra bases are only offered while the half-inning and the game go on
    if (newState.outs < 3 && !isWalkOff(newState)) {
        const extraBaseEligible = checkExtraBaseEligible(newState, outcome);
        if (extraBaseEligible) {
            return { ...newState, phase: 'extra_base_offer', extraBaseEligible };
        }
    }

    return finishPlay(newState);
}

/**
 * Score runs for the team at bat: the line score, R for every runner in
 * `runnerIds` (the batter himself on a home run), RBI for the batter, the
 * runs charged to the responsible pitchers and the win/loss tracker.
 * `runnerIds` is in the order the runners cross the plate, lead runner first.
 *
 * A run is charged to the pitcher who was pitching when that runner reached
 * base, not to whoever is pitching when he scores. The same goes for the
 * loss: when these runs put the batting team ahead, the losing-pitcher
 * candidate is the pitcher charged with the go-ahead run.
 * state.runnerResponsiblePitcher ({ [runnerCardId]: pitcherCardId } for the
 * runners currently on base) records that, and this function keeps it
 * current: scorers and runners put out drop out, and a runner with no entry
 * reached base on this play, against the pitcher on the mound. Pass the
 * state with the bases as the play left them.
 *
 * Call it for every completed plate appearance, even with no runners
 * scoring: besides the pitcher map it opens the inning's line-score cell,
 * which is how the scoreboard shows a team has batted in that inning.
 *
 * options.batterId: who gets the RBI; options.rbi: false when the runs
 * score without an RBI being credited.
 */
export function scoreRuns(state, runnerIds, { batterId = null, rbi = true } = {}) {
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    const side = state.halfInning === 'top' ? 'away' : 'home';
    const runs = runnerIds.length;

    let battingTeam = { ...state[battingSide] };
    const rpi = [...battingTeam.runsPerInning];
    while (rpi.length < state.inning) rpi.push(0);
    rpi[state.inning - 1] = (rpi[state.inning - 1] || 0) + runs;
    battingTeam.runsPerInning = rpi;

    let fieldingTeam = state[fieldingSide];
    const currentPitcherId = fieldingTeam.pitcher.cardId;
    const responsible = state.runnerResponsiblePitcher || {};
    for (const runnerId of runnerIds) {
        battingTeam = addBatterStat(battingTeam, runnerId, 'r');
        // No entry: the batter himself (home run), or a runner nobody
        // recorded. Either way the run belongs to the pitcher on the mound.
        fieldingTeam = addPitcherStat(fieldingTeam, responsible[runnerId] ?? currentPitcherId, 'r');
    }
    if (runs > 0 && rbi && batterId) battingTeam = addBatterStat(battingTeam, batterId, 'rbi', runs);

    const runnerResponsiblePitcher = {};
    for (const runnerId of [state.bases.first, state.bases.second, state.bases.third]) {
        if (runnerId) runnerResponsiblePitcher[runnerId] = responsible[runnerId] ?? currentPitcherId;
    }

    // The go-ahead run is the first one past a tie: with the batting team
    // `deficit` runs behind, the runner at that index. A play that leaves the
    // score tied or the batting team still behind has none.
    const deficit = state.score[side === 'away' ? 'home' : 'away'] - state.score[side];
    const goAheadRunnerId = deficit >= 0 && deficit < runs ? runnerIds[deficit] : null;
    const goAheadPitcherId = goAheadRunnerId ? (responsible[goAheadRunnerId] ?? currentPitcherId) : null;

    const scored = {
        ...state,
        score: { ...state.score, [side]: state.score[side] + runs },
        [battingSide]: battingTeam,
        [fieldingSide]: fieldingTeam,
        runnerResponsiblePitcher,
    };
    return runs > 0 ? updateWLTracker(scored, state.score.home, state.score.away, goAheadPitcherId) : scored;
}

/** The home team has taken the lead in the bottom of the 9th or later. */
function isWalkOff(state) {
    return state.inning >= 9 && state.halfInning === 'bottom' && state.score.home > state.score.away;
}

/**
 * Final state of a finished game. Innings pitched are normally banked by
 * endHalfInning, which a walk-off never reaches, so the pitcher on the mound
 * is credited here with the outs he recorded in the unfinished half-inning.
 */
function gameOver(state, winnerId, logLine) {
    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    let fieldingTeam = state[fieldingSide];
    const unbankedOuts = fieldingTeam.outsRecordedByCurrentPitcher || 0;
    if (unbankedOuts > 0) {
        fieldingTeam = addPitcherStat(fieldingTeam, fieldingTeam.pitcher.cardId, 'ip', unbankedOuts);
        fieldingTeam = { ...fieldingTeam, outsRecordedByCurrentPitcher: 0 };
    }
    return {
        ...state, [fieldingSide]: fieldingTeam,
        phase: 'game_over', isOver: true, winnerId,
        gameLog: [...state.gameLog, logLine],
    };
}

/**
 * What follows a fully resolved play: the next half-inning after a third
 * out, the end of the game on a walk-off, otherwise the next batter.
 */
export function finishPlay(state, walkOffLog = 'Walk-off! Home team wins!') {
    if (state.outs >= 3) return endHalfInning(state);
    if (isWalkOff(state)) return gameOver(state, state.homeTeam.userId, walkOffLog);
    return advanceBatter(state);
}

export function advanceBatter(state) {
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const team = { ...state[battingSide] };
    team.currentBatterIndex = (team.currentBatterIndex + 1) % 9;
    // Fresh pre-at-bat for the new batter — the per-PA steal cap resets.
    return enterPreAtBat({
        ...state,
        [battingSide]: team,
        matchupLogged: false,
        stealUsedThisPreAtBat: false,
    });
}

/**
 * End the half-inning after the third out.
 *
 * `batterCompleted` says whether the batter at the plate finished his plate
 * appearance on this play. It is false when the third out is made on the
 * bases mid plate appearance (a caught stealing): that batter has not had
 * his turn, so he leads off the team's next turn at bat.
 */
export function endHalfInning(state, { batterCompleted = true } = {}) {
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const battingTeam = { ...state[battingSide] };
    if (batterCompleted) {
        battingTeam.currentBatterIndex = (battingTeam.currentBatterIndex + 1) % 9;
    }

    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    let fieldingTeam = { ...state[fieldingSide] };

    // Record pitcher IP: credit current pitcher with their outs recorded (not always 3)
    const pitcherId = fieldingTeam.pitcher.cardId;
    const outsForCurrentPitcher = fieldingTeam.outsRecordedByCurrentPitcher || 0;
    fieldingTeam = addPitcherStat(fieldingTeam, pitcherId, 'ip', outsForCurrentPitcher);
    fieldingTeam.outsRecordedByCurrentPitcher = 0; // reset for next half-inning

    // CY icon check — 1-2-3 inning increases effective IP by 1. The pitcher
    // must have recorded all three outs himself: a reliever who enters a
    // clean inning to get the last out has not thrown a 1-2-3 inning.
    if (state.halfInningClean && outsForCurrentPitcher === 3 && playerHasIcon(fieldingTeam.pitcher, 'CY')) {
        const pitcher = fieldingTeam.pitcher;
        if (canUseIcon(fieldingTeam, pitcher.cardId, 'CY')) {
            fieldingTeam = recordIconUse(fieldingTeam, pitcher.cardId, 'CY');
            fieldingTeam.cyBonusInnings = (fieldingTeam.cyBonusInnings || 0) + 1;
            state = { ...state, gameLog: [...state.gameLog, `CY icon: ${pitcher.name} threw a 1-2-3 inning! +1 effective IP`] };
        }
    }

    let s = { ...state, [battingSide]: battingTeam, [fieldingSide]: fieldingTeam };

    if (state.halfInning === 'top') {
        if (state.inning >= 9 && state.score.home > state.score.away) {
            return gameOver(s, state.homeTeam.userId, `Game Over! Home team wins ${state.score.home}-${state.score.away}`);
        }
        // pendingDpResult / pendingExtraBaseResult / pendingStealResult are
        // deliberately carried over: the client still has to show the play
        // that ended the half-inning. The next pitch clears them.
        const bottomState = {
            ...s, halfInning: 'bottom', outs: 0, bases: { first: null, second: null, third: null },
            extraBaseEligible: null,
            iconPrompt: null, halfInningClean: true, icon20UsedThisInning: false, gbOptions: null,
            pendingSteal: null, matchupLogged: false,
            stealUsedThisPreAtBat: false, runnersAlreadyStole: [],
            runnerResponsiblePitcher: {},
            // RP bonus is per-pitcher and only applies while that pitcher is on
            // the mound. A new half-inning means a new pitcher (the other team's),
            // so always reset. Leaving the home pitcher's +3 lingering caused
            // a +6 stack when both teams activated RP in the same inning.
            controlModifier: 0,
            rpActivePitcherId: null,
            gameLog: [...s.gameLog, `--- Bottom of ${state.inning} ---`],
        };
        // Half-inning boundary — check if defense needs to set alignment first.
        return enterDefenseSetupOrPreAtBat(bottomState);
    }

    if (state.inning >= 9 && state.score.home !== state.score.away) {
        const winner = state.score.home > state.score.away ? state.homeTeam.userId : state.awayTeam.userId;
        return gameOver(s, winner, `Game Over! ${state.score.away}-${state.score.home}`);
    }

    const away = { ...s.awayTeam, runsPerInning: [...s.awayTeam.runsPerInning] };
    const home = { ...s.homeTeam, runsPerInning: [...s.homeTeam.runsPerInning] };
    // Only pad the away team (about to bat in top of next inning)
    // Home team's next inning stays undefined until they actually bat
    while (away.runsPerInning.length < state.inning + 1) away.runsPerInning.push(0);

    const topState = {
        ...s, awayTeam: away, homeTeam: home,
        inning: state.inning + 1, halfInning: 'top',
        outs: 0, bases: { first: null, second: null, third: null },
        // Pending fielding results are carried over, as at the top→bottom boundary.
        extraBaseEligible: null,
        iconPrompt: null, halfInningClean: true, icon20UsedThisInning: false,
        // Same as the top→bottom boundary: RP bonus belongs to the activating
        // pitcher only. New half-inning, new pitcher, fresh slate. The old
        // condition (rpActiveInning === inning+1) was never true anyway since
        // rpActiveInning is set to the inning the icon fired in.
        controlModifier: 0, rpActivePitcherId: null, gbOptions: null,
        pendingSteal: null, matchupLogged: false,
        stealUsedThisPreAtBat: false, runnersAlreadyStole: [],
        runnerResponsiblePitcher: {},
        gameLog: [...s.gameLog, `--- Top of ${state.inning + 1} ---`],
    };
    // Half-inning boundary — check if defense needs to set alignment first.
    return enterDefenseSetupOrPreAtBat(topState);
}
