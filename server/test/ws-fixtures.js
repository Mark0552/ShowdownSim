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
 * state easy to tell from a freshly initialised one.
 */
export function playState(homeId, awayId, overrides = {}) {
    const homeLineup = buildLineup();
    const awayLineup = buildLineup({ offset: 12 });
    let state = initializeGame(homeLineup, awayLineup, homeId, awayId);
    state = acceptDefenseSetup(act(state, { type: 'ROLL_STARTERS' }, [1]));
    return { ...state, homeLineup, awayLineup, ...overrides };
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
