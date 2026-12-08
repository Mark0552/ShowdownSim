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

export function priciestFirst() {
    return cheapestFirst().reverse();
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

/**
 * The buckets a team tries next under the default strategy, in order of
 * preference: lineup, rotation, then flex (three bench bats, then relievers,
 * falling back to the other flex kind when the budget rules one out).
 */
function nextBuckets(team) {
    if (team.starterHitters.length < 9) return ['starterHitter'];
    if (team.starterPitchers.length < 4) return ['starterPitcher'];
    return team.benchHitters.length < 3 ? ['benchHitter', 'reliefPitcher'] : ['reliefPitcher', 'benchHitter'];
}

function fitsBucket(card, bucket) {
    if (bucket === 'starterHitter' || bucket === 'benchHitter') return card.type === 'hitter';
    if (bucket === 'starterPitcher') return card.type === 'pitcher' && card.role === 'Starter';
    return card.type === 'pitcher' && card.role !== 'Starter';
}

/**
 * Make one pick for the team on the clock through applyDraftPick: the first
 * card in `order` (optionally narrowed by `only`) the engine accepts for
 * `bucket`. Returns the new state, or null when the engine accepts none.
 */
export function tryPick(state, bucket, order = cheapestFirst(), only = () => true) {
    const actor = whoseDraftTurn(state);
    const taken = draftedIds(state);
    for (const card of order) {
        if (taken.has(card.id) || !fitsBucket(card, bucket) || !only(card)) continue;
        try {
            return applyDraftPick(state, { type: 'DRAFT_PICK', actor, cardId: card.id, bucket }, getAllCards());
        } catch { /* rejected by the constraint engine; try the next card */ }
    }
    return null;
}

/** tryPick that fails loudly, for tests that expect the pick to exist. */
export function pickFirstAccepted(state, bucket, order = cheapestFirst(), only = () => true) {
    const next = tryPick(state, bucket, order, only);
    if (!next) throw new Error(`pickFirstAccepted: no card accepted for ${whoseDraftTurn(state)} ${bucket}`);
    return next;
}

/**
 * Run a draft through applyDraftPick, each side taking the first card in
 * `order` (default: cheapest first) the engine accepts. Stops after `picks`
 * picks (default: the whole draft). Throws if the team on the clock has no
 * acceptable pick.
 */
export function runDraft({ picks = Infinity, order = cheapestFirst() } = {}) {
    let state = initializeDraft();
    while (!isDraftComplete(state) && state.pickIndex < picks) {
        const actor = whoseDraftTurn(state);
        let next = null;
        for (const bucket of nextBuckets(state[actor])) {
            next = tryPick(state, bucket, order);
            if (next) break;
        }
        if (!next) throw new Error(`runDraft: ${actor} has no acceptable pick at pick ${state.pickIndex + 1}`);
        state = next;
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
