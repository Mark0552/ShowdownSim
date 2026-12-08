/**
 * Saved-state fixtures for the WebSocket server tests: what a games row
 * holds at each stage, built with the real engine so the shapes match
 * production.
 */

import { getAllCards } from '../cards.js';
import {
    initializeDraft, applyDraftPick, isDraftComplete, whoseDraftTurn, buildLineupFromDraftedTeam,
} from '../engine/draft.js';
import { checkEligibility, buildAvailablePool } from '../engine/draftConstraints.js';
import { buildLineup, initializeGame, act, acceptDefenseSetup } from './helpers.js';

/**
 * A play state a few steps into game 1 (starters rolled, first at-bat
 * pending), stamped with both lineups the way the server saves it.
 * `overrides` are merged on top, e.g. `{ inning: 7 }` to make a restored
 * state easy to tell from a freshly initialised one. `spRoll` is the d20 for
 * the starting-pitcher roll (1-5 = SP1, 6-10 = SP2, ...).
 */
export function playState(homeId, awayId, overrides = {}, spRoll = 1) {
    const homeLineup = buildLineup();
    const awayLineup = buildLineup({ offset: 12 });
    let state = initializeGame(homeLineup, awayLineup, homeId, awayId);
    state = acceptDefenseSetup(act(state, { type: 'ROLL_STARTERS' }, [spRoll]));
    return { ...state, homeLineup, awayLineup, ...overrides };
}

/**
 * A finished game in which the home starter and the listed home relievers
 * (card ids) each faced batters, as the series bookkeeping reads it.
 */
export function finishedGameState(homeId, awayId, { spRoll = 1, homeRelieversUsed = [] } = {}) {
    const state = playState(homeId, awayId, { isOver: true, winnerId: homeId }, spRoll);
    const pitcherStats = { ...state.homeTeam.pitcherStats };
    for (const cardId of [state.homeTeam.pitcher.cardId, ...homeRelieversUsed]) {
        pitcherStats[cardId] = { ...pitcherStats[cardId], bf: 9 };
    }
    return { ...state, homeTeam: { ...state.homeTeam, pitcherStats } };
}

/**
 * The same game one out from over: top of the 9th, two out, home ahead.
 * Whatever the dice do from here, a handful of plate appearances ends it.
 */
export function lateGameState(homeId, awayId) {
    const state = playState(homeId, awayId);
    return {
        ...state,
        inning: 9,
        outs: 2,
        score: { home: 3, away: 0 },
        homeTeam: { ...state.homeTeam, runsPerInning: [3, 0, 0, 0, 0, 0, 0, 0] },
        awayTeam: { ...state.awayTeam, runsPerInning: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
    };
}

/** A legal action for whoever is on turn, picked to keep the game moving. */
export function legalAction(state) {
    switch (state.phase) {
        case 'sp_roll': return { type: 'ROLL_STARTERS' };
        case 'defense_setup': {
            const team = state.halfInning === 'top' ? state.homeTeam : state.awayTeam;
            const alignment = {};
            for (const p of team.lineup) alignment[p.assignedPosition] = p.cardId;
            return { type: 'DEFENSE_SETUP_COMMIT', alignment };
        }
        case 'pre_atbat':
        case 'defense_sub': return { type: 'SKIP_SUB' };
        case 'ibb_decision': return { type: 'SKIP_IBB' };
        case 'bunt_decision': return { type: 'SKIP_BUNT' };
        case 'pitch': return { type: 'ROLL_PITCH' };
        case 'swing': return { type: 'ROLL_SWING' };
        case 'result_icons': return { type: 'SKIP_ICONS' };
        case 'gb_decision': return { type: 'GB_DECISION', choice: state.gbOptions?.canDP ? 'dp' : 'advance' };
        case 'steal_sb': return { type: 'STEAL_SB_DECISION', useSB: false };
        case 'steal_trailing_decision': return { type: 'STEAL_TRAILING_DECISION', attempt: false };
        case 'steal_resolve': return { type: 'STEAL_G_DECISION' };
        case 'extra_base_offer': return { type: 'HOLD_RUNNERS' };
        case 'extra_base': return { type: 'EXTRA_BASE_THROW', runnerId: state.extraBaseEligible?.[0]?.runnerId };
        default: throw new Error(`no legal action known for phase '${state.phase}'`);
    }
}

/** A games row as the server reads it. */
export function gameRow(fields) {
    return {
        mode: 'lineup',
        status: 'lineup_select',
        state: {},
        series_id: null,
        game_number: 1,
        winner_user_id: null,
        ...fields,
    };
}

let cachedDraft = null;

/**
 * A finished 40-pick draft. Every pick goes through the server's own
 * validation, taking the cheapest card it accepts, so the result is a roster
 * the constraint engine considers legal. Computed once per process.
 */
export function completedDraft() {
    if (cachedDraft) return cachedDraft;
    const cards = getAllCards();
    const byCost = [...cards].sort((a, b) => a.points - b.points || (a.id < b.id ? -1 : 1));
    let state = initializeDraft();
    while (!isDraftComplete(state)) {
        const actor = whoseDraftTurn(state);
        const drafted = new Set(state.picks.map(p => p.cardId));
        const pool = buildAvailablePool(cards, drafted);
        let pick = null;
        for (const card of byCost) {
            if (drafted.has(card.id)) continue;
            const result = checkEligibility(card, state[actor], cards, drafted, pool);
            if (result.eligible) { pick = { cardId: card.id, bucket: result.buckets[0] }; break; }
        }
        if (!pick) throw new Error(`completedDraft: no eligible card at pick ${state.pickIndex + 1}`);
        state = applyDraftPick(state, { type: 'DRAFT_PICK', actor, ...pick }, cards);
    }
    cachedDraft = state;
    return state;
}

/** The set-lineup step right after the draft: default lineups, nobody submitted. */
export function settingLineupState() {
    const cards = getAllCards();
    const draft = completedDraft();
    return {
        type: 'setting_lineup',
        draft,
        homeLineup: buildLineupFromDraftedTeam(draft.home, cards, 'Home'),
        awayLineup: buildLineupFromDraftedTeam(draft.away, cards, 'Away'),
        homeSubmitted: false,
        awaySubmitted: false,
    };
}
