/**
 * Core baserunning: applyResult, advanceBatter, endHalfInning.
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
    let runs = 0;
    const logs = [];
    const side = state.halfInning === 'top' ? 'away' : 'home';
    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const batter = state[battingSide].lineup[state[battingSide].currentBatterIndex];
    let halfInningClean = state.halfInningClean;

    // Track which runners score so we can credit them with R stat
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
                // No runners or no special options — simple GB out at 1st
                outs++;
                if (bases.third) { runs++; runnersScored.push(bases.third); logs.push('Runner scores from 3rd on groundout'); }
                if (bases.second) { bases.third = bases.second; bases.second = null; }
                break;
            }

            // Enter gb_decision phase — outs NOT incremented yet (decision determines who is out)
            const battingTeam = { ...state[battingSide] };
            const rpi = [...battingTeam.runsPerInning];
            while (rpi.length < state.inning) rpi.push(0);
            battingTeam.runsPerInning = rpi;

            return {
                ...state,
                outs, // unchanged — no premature out
                lastOutcome: outcome,
                phase: 'gb_decision',
                gbOptions,
                gameLog: [...state.gameLog, `Ground Ball — defense decides...`],
                [battingSide]: battingTeam,
            };
        }

        case 'FB':
            outs++;
            // Tag-up handled by extra base check below
            break;

        case 'W':
            if (bases.first) {
                if (bases.second) {
                    if (bases.third) { runs++; runnersScored.push(bases.third); logs.push('Runner scores on walk'); }
                    bases.third = bases.second;
                }
                bases.second = bases.first;
            }
            bases.first = batterId;
            halfInningClean = false;
            break;

        case 'S': {
            if (bases.third) { runs++; runnersScored.push(bases.third); logs.push('Runner scores from third'); }
            bases.third = bases.second || null;
            bases.second = bases.first || null;
            bases.first = batterId;
            halfInningClean = false;
            break;
        }

        case 'SPlus': {
            // S+ = regular single, then batter auto-steals 2nd if open
            if (bases.third) { runs++; runnersScored.push(bases.third); logs.push('Runner scores from third'); }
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
            if (bases.third) { runs++; runnersScored.push(bases.third); }
            if (bases.second) { runs++; runnersScored.push(bases.second); }
            if (bases.first) { bases.third = bases.first; }
            else { bases.third = null; }
            bases.second = batterId;
            bases.first = null;
            halfInningClean = false;
            break;
        }

        case 'TR': {
            if (bases.third) { runs++; runnersScored.push(bases.third); }
            if (bases.second) { runs++; runnersScored.push(bases.second); }
            if (bases.first) { runs++; runnersScored.push(bases.first); }
            bases.third = batterId;
            bases.second = null;
            bases.first = null;
            halfInningClean = false;
            break;
        }

        case 'HR': {
            if (bases.third) { runs++; runnersScored.push(bases.third); }
            if (bases.second) { runs++; runnersScored.push(bases.second); }
            if (bases.first) { runs++; runnersScored.push(bases.first); }
            runs++; runnersScored.push(batterId); // batter scores too
            if (runs > 1) logs.push(`${runs}-run homer!`);
            else logs.push('Solo home run!');
            bases.first = null; bases.second = null; bases.third = null;
            halfInningClean = false;
            break;
        }
    }

    const isHit = ['S', 'SPlus', 'DB', 'TR', 'HR'].includes(outcome);
    const isOut = ['SO', 'GB', 'FB', 'PU'].includes(outcome);
    if (isHit) halfInningClean = false;

    const newScore = { ...state.score };
    newScore[side] += runs;

    let battingTeam = { ...state[battingSide] };
    const rpi = [...battingTeam.runsPerInning];
    while (rpi.length < state.inning) rpi.push(0);
    rpi[state.inning - 1] = (rpi[state.inning - 1] || 0) + runs;
    battingTeam.runsPerInning = rpi;
    if (isHit) battingTeam.hits = (battingTeam.hits || 0) + 1;

    // Record batter stats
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
    if (runs > 0) battingTeam = addBatterStat(battingTeam, batterId, 'rbi', runs);
    for (const runnerId of runnersScored) {
        battingTeam = addBatterStat(battingTeam, runnerId, 'r');
    }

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
    if (runs > 0) fieldingTeamUpdated = addPitcherStat(fieldingTeamUpdated, pitcherId, 'r', runs);

    // If S+ actually advanced the batter to 2nd, that auto-steal counts as
    // their one allowed steal for this trip to the bases.
    const runnersAlreadyStole = (outcome === 'SPlus' && bases.second === batterId)
        ? [...(state.runnersAlreadyStole || []), batterId]
        : (state.runnersAlreadyStole || []);

    let newState = {
        ...state, bases, outs, score: newScore, pendingDpResult: null, halfInningClean,
        runnersAlreadyStole,
        gameLog: [...state.gameLog, ...logs],
        [battingSide]: battingTeam,
        [fieldingSide]: fieldingTeamUpdated,
    };

    // Update W/L tracker if runs scored
    if (runs > 0) {
        newState = updateWLTracker(newState, state.score.home, state.score.away);
    }

    if (outs >= 3) return endHalfInning(newState);

    // Walk-off check
    if (state.inning >= 9 && state.halfInning === 'bottom' && newScore.home > newScore.away) {
        return { ...newState, phase: 'game_over', isOver: true, winnerId: state.homeTeam.userId, gameLog: [...newState.gameLog, 'Walk-off! Home team wins!'] };
    }

    // Extra base eligibility
    const extraBaseEligible = checkExtraBaseEligible(newState, outcome);
    if (extraBaseEligible && extraBaseEligible.length > 0) {
        return { ...newState, phase: 'extra_base_offer', extraBaseEligible };
    }

    return advanceBatter(newState);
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
    fieldingTeam.inningsPitched = (fieldingTeam.inningsPitched || 0) + 1;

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
            return { ...s, phase: 'game_over', isOver: true, winnerId: state.homeTeam.userId, gameLog: [...s.gameLog, `Game Over! Home team wins ${state.score.home}-${state.score.away}`] };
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
        return { ...s, phase: 'game_over', isOver: true, winnerId: winner, gameLog: [...s.gameLog, `Game Over! ${state.score.away}-${state.score.home}`] };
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
        gameLog: [...s.gameLog, `--- Top of ${state.inning + 1} ---`],
    };
    // Half-inning boundary — check if defense needs to set alignment first.
    return enterDefenseSetupOrPreAtBat(topState);
}
