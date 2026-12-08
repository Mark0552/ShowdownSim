/**
 * Fixtures for draft tests, built from the real card pool like helpers.js.
 */

import { getAllCards } from '../cards.js';
import {
    initializeDraft, applyDraftPick, whoseDraftTurn, isDraftComplete,
    buildLineupFromDraftedTeam,
} from '../engine/draft.js';

export function byPointsThenId(a, b) {
    return a.points - b.points || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Cheapest-first view of the pool; stable so drafts never change between runs. */
export function cheapestFirst() {
    return [...getAllCards()].sort(byPointsThenId);
}

export function draftedIds(state) {
    const ids = new Set();
    for (const side of ['home', 'away']) {
        const t = state[side];
        for (const id of [...t.starterHitters, ...t.benchHitters, ...t.starterPitchers, ...t.reliefPitchers]) {
            ids.add(id);
        }
    }
    return ids;
}

/** The bucket a team fills next under the default strategy: lineup, rotation, then flex. */
function nextBucket(team) {
    if (team.starterHitters.length < 9) return 'starterHitter';
    if (team.starterPitchers.length < 4) return 'starterPitcher';
    return team.benchHitters.length < 3 ? 'benchHitter' : 'reliefPitcher';
}

function fitsBucket(card, bucket) {
    if (bucket === 'starterHitter' || bucket === 'benchHitter') return card.type === 'hitter';
    if (bucket === 'starterPitcher') return card.type === 'pitcher' && card.role === 'Starter';
    return card.type === 'pitcher' && card.role !== 'Starter';
}

/**
 * Make one pick for the team on the clock through applyDraftPick: the first
 * card in `order` the engine accepts for `bucket`. Returns the new state.
 */
export function pickFirstAccepted(state, bucket, order = cheapestFirst()) {
    const actor = whoseDraftTurn(state);
    const taken = draftedIds(state);
    for (const card of order) {
        if (taken.has(card.id) || !fitsBucket(card, bucket)) continue;
        try {
            return applyDraftPick(state, { type: 'DRAFT_PICK', actor, cardId: card.id, bucket }, getAllCards());
        } catch { /* rejected by the constraint engine; try the next card */ }
    }
    throw new Error(`pickFirstAccepted: no card accepted for ${actor} ${bucket}`);
}

/**
 * Run a draft through applyDraftPick, each side taking the cheapest card the
 * engine accepts. Stops after `picks` picks (default: the whole draft).
 */
export function runDraft({ picks = Infinity, order = cheapestFirst() } = {}) {
    let state = initializeDraft();
    while (!isDraftComplete(state) && state.pickIndex < picks) {
        state = pickFirstAccepted(state, nextBucket(state[whoseDraftTurn(state)]), order);
    }
    return state;
}

/**
 * What a well-behaved client sends back for `side` after the draft: the
 * server's default lineup with each card's image path rewritten the way the
 * web client does (Vite base + forward slashes).
 */
export function clientLineup(state, side, base = '/ShowdownSim/') {
    const lineup = structuredClone(buildLineupFromDraftedTeam(state[side], getAllCards(), side));
    for (const slot of lineup.slots) {
        slot.card.imagePath = base + slot.card.imagePath.replace(/\\/g, '/');
    }
    return lineup;
}
