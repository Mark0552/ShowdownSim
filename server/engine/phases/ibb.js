/**
 * Intentional walk (IBB) handler.
 * Defense can choose to intentionally walk the batter from its pre-pitch menu.
 * Batter goes to first, runners forced forward. No pitch, no swing.
 * Tracked as IBB stat (separate from BB).
 */

import { addBatterStat, addPitcherStat } from '../stats.js';
import { scoreRuns, finishPlay } from './baserunning.js';

export function handleIntentionalWalk(state) {
    if (state.phase !== 'defense_sub') return state;

    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    let battingTeam = { ...state[battingSide] };
    let fieldingTeamUpdated = { ...state[fieldingSide] };
    const batter = battingTeam.lineup[battingTeam.currentBatterIndex];
    const pitcher = fieldingTeamUpdated.pitcher;

    const bases = { ...state.bases };
    const logs = [`Intentional walk to ${batter.name}`];

    // Walk baserunning: force advancement
    const runnersScored = [];
    if (bases.first) {
        if (bases.second) {
            if (bases.third) { runnersScored.push(bases.third); logs.push('Runner scores on intentional walk (bases loaded)'); }
            bases.third = bases.second;
        }
        bases.second = bases.first;
    }
    bases.first = batter.cardId;

    // Record stats: IBB tracked strictly separately from BB (not double-counted)
    battingTeam = addBatterStat(battingTeam, batter.cardId, 'pa');
    battingTeam = addBatterStat(battingTeam, batter.cardId, 'ibb');
    fieldingTeamUpdated = addPitcherStat(fieldingTeamUpdated, pitcher.cardId, 'ibb');
    fieldingTeamUpdated = addPitcherStat(fieldingTeamUpdated, pitcher.cardId, 'bf');

    const newState = scoreRuns({
        ...state,
        bases,
        lastOutcome: 'IBB',
        lastRoll: null, lastRollType: null, lastPitchRoll: 0, lastSwingRoll: 0,
        // No pitch is thrown on an intentional walk, so an earlier fielding
        // result would otherwise still be pending.
        pendingDpResult: null, pendingExtraBaseResult: null, pendingStealResult: null,
        halfInningClean: false,
        [battingSide]: battingTeam,
        [fieldingSide]: fieldingTeamUpdated,
        gameLog: [...state.gameLog, ...logs],
    }, runnersScored, { batterId: batter.cardId });

    return finishPlay(newState, 'Walk-off intentional walk! Home team wins!');
}

export function handleSkipBunt(state) {
    if (state.phase !== 'bunt_decision') return state;
    return { ...state, phase: 'pitch', controlModifier: state.controlModifier || 0 };
}
