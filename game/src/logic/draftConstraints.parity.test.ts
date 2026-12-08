// @vitest-environment node
/**
 * The draft constraint engine exists twice: this TypeScript module greys out
 * cards in the UI, and server/engine/draftConstraints.js is the authority
 * that accepts or rejects each pick. If they disagree, the client offers
 * picks the server refuses (or hides picks it would take). This suite runs
 * both over the real card pool and requires identical answers.
 *
 * It also checks that the client and the server parse the raw card JSON into
 * the same cards, since every draft message refers to cards by derived id.
 */

import { test, beforeAll, afterAll, vi } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Card, HitterCard } from '../types/cards';
import type { DraftBucket, DraftState, DraftTeamState } from '../types/draft';
import * as client from './draftConstraints';
import { loadCards } from '../data/cardData';
// The server modules are plain JS without type declarations; they are typed
// here through the client code they must mirror.
// @ts-ignore
import * as serverConstraintsJs from '../../../server/engine/draftConstraints.js';
// @ts-ignore
import * as serverDraftJs from '../../../server/engine/draft.js';
// @ts-ignore
import { getAllCards } from '../../../server/cards.js';

const server = serverConstraintsJs as typeof client;
const serverDraft = serverDraftJs as {
    initializeDraft(): DraftState;
    whoseDraftTurn(state: DraftState): 'home' | 'away' | null;
    isDraftComplete(state: DraftState): boolean;
    applyDraftPick(
        state: DraftState,
        action: { type: 'DRAFT_PICK'; actor: 'home' | 'away'; cardId: string; bucket: DraftBucket },
        allCards: Card[],
    ): DraftState;
};

const cards = getAllCards() as Card[];
const hitters = cards.filter((c): c is HitterCard => c.type === 'hitter');

/** Small seeded PRNG so every run drafts the same teams. */
function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function draftedSet(state: DraftState): Set<string> {
    const ids = new Set<string>();
    for (const team of [state.home, state.away]) {
        for (const id of [...team.starterHitters, ...team.benchHitters, ...team.starterPitchers, ...team.reliefPitchers]) {
            ids.add(id);
        }
    }
    return ids;
}

function fitsBucket(card: Card, bucket: DraftBucket): boolean {
    if (bucket === 'starterHitter' || bucket === 'benchHitter') return card.type === 'hitter';
    if (card.type !== 'pitcher') return false;
    return bucket === 'starterPitcher' ? card.role === 'Starter' : card.role !== 'Starter';
}

function openBuckets(team: DraftTeamState): DraftBucket[] {
    const out: DraftBucket[] = [];
    if (team.starterHitters.length < 9) out.push('starterHitter');
    if (team.starterPitchers.length < 4) out.push('starterPitcher');
    if (team.benchHitters.length + team.reliefPitchers.length < 7) out.push('benchHitter', 'reliefPitcher');
    return out;
}

/**
 * Advance a draft by one pick the server accepts: a random open bucket and
 * random cards for it until one is taken.
 */
function randomPick(state: DraftState, rand: () => number): DraftState {
    const actor = serverDraft.whoseDraftTurn(state)!;
    const taken = draftedSet(state);
    const buckets = openBuckets(state[actor]);
    for (let attempt = 0; attempt < 5000; attempt++) {
        const bucket = buckets[Math.floor(rand() * buckets.length)];
        const card = cards[Math.floor(rand() * cards.length)];
        if (taken.has(card.id) || !fitsBucket(card, bucket)) continue;
        try {
            return serverDraft.applyDraftPick(state, { type: 'DRAFT_PICK', actor, cardId: card.id, bucket }, cards);
        } catch { /* rejected; draw again */ }
    }
    throw new Error(`randomPick: no acceptable pick found for ${actor} at pick ${state.pickIndex + 1}`);
}

/** Draft states at the given pick counts along one seeded random draft. */
function checkpoints(seed: number, pickCounts: number[]): DraftState[] {
    const rand = mulberry32(seed);
    const out: DraftState[] = [];
    let state = serverDraft.initializeDraft();
    for (const target of pickCounts) {
        while (state.pickIndex < target) state = randomPick(state, rand);
        out.push(state);
    }
    return out;
}

test('hitterFitsSlot agrees for every hitter and slot', () => {
    assert.deepEqual([...server.HITTER_SLOTS], [...client.HITTER_SLOTS]);
    for (const h of hitters) {
        for (const slot of client.HITTER_SLOTS) {
            assert.equal(client.hitterFitsSlot(h, slot), server.hitterFitsSlot(h, slot), `${h.id} at ${slot}`);
        }
    }
});

test('seating agrees on random hitter groups', () => {
    const rand = mulberry32(7);
    for (let i = 0; i < 300; i++) {
        const group = Array.from({ length: 1 + Math.floor(rand() * 10) }, () => hitters[Math.floor(rand() * hitters.length)]);
        assert.equal(client.hitterMatchingSize(group), server.hitterMatchingSize(group));
        assert.equal(client.hittersAreAssignable(group), server.hittersAreAssignable(group));
        assert.deepEqual(client.assignHittersToSlots(group), server.assignHittersToSlots(group));
    }
});

test('effectiveCost agrees for every card and bucket', () => {
    const buckets: DraftBucket[] = ['starterHitter', 'benchHitter', 'starterPitcher', 'reliefPitcher'];
    for (const c of cards) {
        for (const b of buckets) assert.equal(client.effectiveCost(c, b), server.effectiveCost(c, b));
    }
});

for (const seed of [11, 23, 42, 77]) {
    test(`eligibility and budget bound agree along random draft #${seed}`, () => {
        for (const state of checkpoints(seed, [0, 9, 17, 24, 30, 34, 37, 38, 39])) {
            const drafted = draftedSet(state);
            const pool = client.buildAvailablePool(cards, drafted);
            assert.deepEqual(server.buildAvailablePool(cards, drafted), pool);

            for (const actor of ['home', 'away'] as const) {
                assert.equal(
                    client.budgetLowerBound(state[actor], pool, cards),
                    server.budgetLowerBound(state[actor], pool, cards),
                    `budget bound for ${actor} after ${state.pickIndex} picks`,
                );
                const mine = client.teamEligibility(state[actor], cards, drafted);
                const theirs = server.teamEligibility(state[actor], cards, drafted);
                assert.equal(mine.size, cards.length);
                for (const card of cards) {
                    const where = `${card.id} for ${actor} after ${state.pickIndex} picks`;
                    assert.deepEqual(mine.get(card.id), theirs.get(card.id), where);
                }
                // The single-card entry point must agree with the pool pass.
                for (let i = seed % 97; i < cards.length; i += 97) {
                    assert.deepEqual(client.checkEligibility(cards[i], state[actor], cards, drafted), mine.get(cards[i].id));
                    assert.deepEqual(server.checkEligibility(cards[i], state[actor], cards, drafted), mine.get(cards[i].id));
                }
            }
        }
    });
}

test('cap relief agrees for a team that is priced out', () => {
    // Eight starters who cannot play CF, with every centre fielder under 40
    // points off the board: the last lineup slot costs at least 40.
    const cheapest = [...hitters].sort((a, b) => a.points - b.points || (a.id < b.id ? -1 : 1));
    const noCf = cheapest.filter(h => !client.hitterFitsSlot(h, 'CF'));
    const starters: HitterCard[] = [];
    for (const slot of ['C', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', '1B', 'DH']) {
        starters.push(noCf.find(h => !starters.includes(h) && client.hitterFitsSlot(h, slot))!);
    }
    const drafted = new Set(starters.map(h => h.id));
    for (const h of hitters) {
        if (h.points < 40 && client.hitterFitsSlot(h, 'CF')) drafted.add(h.id);
    }
    const team = (pointsRemaining: number, flexOpen: number): DraftTeamState => ({
        pointsRemaining,
        starterHitters: starters.map(h => h.id),
        starterPitchers: ['a', 'b', 'c', 'd'],
        benchHitters: Array(7 - flexOpen).fill('x'),
        reliefPitchers: [],
    });

    // Needed: 40 for the centre fielder plus 2 per open flex slot.
    for (const [points, flexOpen] of [[16, 0], [30, 1], [0, 3], [43, 2]]) {
        const mine = client.teamEligibility(team(points, flexOpen), cards, drafted);
        const theirs = server.teamEligibility(team(points, flexOpen), cards, drafted);
        let relaxedPicks = 0;
        for (const card of cards) {
            assert.deepEqual(mine.get(card.id), theirs.get(card.id), `${card.id} with ${points} points`);
            if (mine.get(card.id)!.capRelaxed) relaxedPicks++;
        }
        assert.ok(relaxedPicks > 0, `expected relief with ${points} points and ${flexOpen} flex open`);
    }
});

// ---------------------------------------------------------------------------
// Card parsing
// ---------------------------------------------------------------------------

const rawJson = (name: string) =>
    readFileSync(fileURLToPath(new URL(`../../../simulation/${name}`, import.meta.url)), 'utf8');

beforeAll(() => {
    // The client fetches its card JSON; serve it the repo's source files.
    vi.stubGlobal('fetch', async (url: string) => {
        const name = String(url).split('/').pop()!;
        return { ok: true, status: 200, json: async () => JSON.parse(rawJson(name)) };
    });
});
afterAll(() => { vi.unstubAllGlobals(); });

test('client and server parse the card pool into the same cards', async () => {
    const { all } = await loadCards();
    assert.equal(all.length, cards.length);
    const serverById = new Map(cards.map(c => [c.id, c]));
    for (const mine of all) {
        const theirs = serverById.get(mine.id);
        assert.ok(theirs, `server has no card with id ${mine.id}`);
        const { imagePath: clientPath, ...clientCard } = mine;
        const { imagePath: serverPath, ...serverCard } = theirs;
        assert.deepEqual(clientCard, serverCard);
        // Only the image path differs: the client puts it under its base URL.
        assert.equal(clientPath, import.meta.env.BASE_URL + serverPath.replace(/\\/g, '/'));
    }
});
