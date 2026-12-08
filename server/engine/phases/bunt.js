/**
 * Sacrifice bunt handler.
 * Rules: Can't bunt with 2 outs. Can't bunt with runner on 3rd.
 * Roll on pitcher's chart: PU = out + runners hold, anything else = out + runners advance 1.
 */

import { rollD20, resolveChart } from '../dice.js';
import { addBatterStat, addPitcherStat } from '../stats.js';
import { advanceBatter, scoreRuns } from './baserunning.js';

export function handleSacBunt(state) {
    if (state.phase !== 'bunt_decision') return state;

    // Can't bunt with 2 outs or runner on 3rd
    if (state.outs >= 2) return state;
    if (state.bases.third) return state;

    // Must have at least one runner
    if (!state.bases.first && !state.bases.second) return state;

    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const pitcher = state[fieldingSide].pitcher;
    const batter = state[battingSide].lineup[state[battingSide].currentBatterIndex];

    const roll = rollD20();
    const chartResult = resolveChart(pitcher.chart, roll, false);

    const bases = { ...state.bases };
    const outs = state.outs + 1; // batter always out
    const logs = [`${batter.name} lays down a sacrifice bunt (roll: ${roll})`];

    if (chartResult === 'PU') {
        logs.push('Bunt popped up — runners hold.');
    } else {
        // Runners advance 1 base
        if (bases.second) { bases.third = bases.second; bases.second = null; }
        if (bases.first) { bases.second = bases.first; bases.first = null; }
        logs.push('Sacrifice successful — runners advance.');
    }

    let battingTeam = { ...state[battingSide] };

    // Successful sac bunt: PA + SH (no AB).
    // Failed bunt (PU): PA + AB (official at-bat, no sacrifice credit).
    battingTeam = addBatterStat(battingTeam, batter.cardId, 'pa');
    if (chartResult !== 'PU') {
        battingTeam = addBatterStat(battingTeam, batter.cardId, 'sh');
    } else {
        battingTeam = addBatterStat(battingTeam, batter.cardId, 'ab');
    }

    let fieldingTeamUpdated = { ...state[fieldingSide] };
    fieldingTeamUpdated = addPitcherStat(fieldingTeamUpdated, pitcher.cardId, 'bf');
    // Track out for IP credit (sac bunt is always 1 out)
    fieldingTeamUpdated.outsRecordedByCurrentPitcher = (fieldingTeamUpdated.outsRecordedByCurrentPitcher || 0) + 1;

    const newState = {
        // A popped-up bunt is reported as 'PU' so the client can tell it
        // from a sacrifice that moved the runners.
        ...state, bases, outs, lastOutcome: chartResult === 'PU' ? 'PU' : 'SAC',
        [battingSide]: battingTeam, [fieldingSide]: fieldingTeamUpdated,
        lastRoll: roll, lastRollType: 'bunt',
        // No pitch is thrown on a bunt, so an earlier fielding result would
        // otherwise still be pending.
        pendingDpResult: null, pendingExtraBaseResult: null, pendingStealResult: null,
        gameLog: [...state.gameLog, ...logs],
    };

    // The guards above mean a bunt never scores a run (no runner on 3rd) and
    // never makes the third out (fewer than two outs), so the at-bat just
    // ends. scoreRuns still does its per-plate-appearance bookkeeping.
    return advanceBatter(scoreRuns(newState, []));
}
