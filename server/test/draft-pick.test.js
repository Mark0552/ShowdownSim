/**
 * The draft state machine: turn order, pick validation, bookkeeping.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allCards, findCard } from './helpers.js';
import { runDraft, pickFirstAccepted, draftedIds } from './draft-helpers.js';
import {
    initializeDraft, applyDraftPick, whoseDraftTurn, isDraftComplete, buildSnakeOrder,
} from '../engine/draft.js';

const cards = allCards();
const pick = (state, actor, card, bucket) =>
    applyDraftPick(state, { type: 'DRAFT_PICK', actor, cardId: card.id, bucket }, cards);

test('snake order: home first, then pairs, 20 picks a side', () => {
    const order = buildSnakeOrder();
    assert.deepEqual(order.slice(0, 7), ['home', 'away', 'away', 'home', 'home', 'away', 'away']);
    assert.equal(order.length, 40);
    assert.equal(order.filter(x => x === 'home').length, 20);
    assert.equal(order[39], 'home');
});

test('a new draft is empty with home on the clock', () => {
    const state = initializeDraft();
    assert.equal(whoseDraftTurn(state), 'home');
    assert.equal(isDraftComplete(state), false);
    for (const side of ['home', 'away']) {
        assert.equal(state[side].pointsRemaining, 5000);
        assert.equal(draftedIds(state).size, 0);
    }
});

test('a starter pick charges full cost; a bench pick charges a fifth', () => {
    const start = initializeDraft();
    const star = findCard(c => c.points >= 500, 'hitter');
    const afterStarter = pick(start, 'home', star, 'starterHitter');
    assert.equal(afterStarter.home.pointsRemaining, 5000 - star.points);
    assert.deepEqual(afterStarter.home.starterHitters, [star.id]);

    const afterBench = pick(start, 'home', star, 'benchHitter');
    assert.equal(afterBench.home.pointsRemaining, 5000 - Math.ceil(star.points / 5));
    assert.deepEqual(afterBench.home.benchHitters, [star.id]);
});

test('a pick is appended to the history and passes the turn without touching the old state', () => {
    const start = initializeDraft();
    const sp = findCard(c => c.role === 'Starter', 'pitcher');
    const next = pick(start, 'home', sp, 'starterPitcher');

    assert.deepEqual(next.picks, [{ pickNumber: 1, actor: 'home', cardId: sp.id, bucket: 'starterPitcher' }]);
    assert.equal(next.pickIndex, 1);
    assert.equal(whoseDraftTurn(next), 'away');
    assert.equal(start.pickIndex, 0);
    assert.deepEqual(start.home.starterPitchers, []);
    assert.deepEqual(start.picks, []);
});

test('rejects picks out of turn, unknown cards, drafted cards and wrong buckets', () => {
    const start = initializeDraft();
    const hitter = findCard(() => true, 'hitter');
    const sp = findCard(c => c.role === 'Starter', 'pitcher');
    const closer = findCard(c => c.role === 'Closer', 'pitcher');

    assert.throws(() => pick(start, 'away', hitter, 'starterHitter'), /Not your pick/);
    assert.throws(() => pick(start, 'home', { id: 'no-such-card' }, 'starterHitter'), /Unknown card/);
    assert.throws(() => pick(start, 'home', hitter, 'starterPitcher'), /not available for this card/);
    assert.throws(() => pick(start, 'home', sp, 'reliefPitcher'), /not available for this card/);
    assert.throws(() => pick(start, 'home', closer, 'starterPitcher'), /not available for this card/);
    assert.throws(() => pick(start, 'home', hitter, undefined), /not available for this card/);

    const afterHome = pick(start, 'home', hitter, 'starterHitter');
    assert.throws(() => pick(afterHome, 'away', hitter, 'starterHitter'), /Pick rejected: drafted/);
});

test('a team cannot take a fifth starting pitcher or an eighth flex player', () => {
    let state = runDraft();
    // Rewind to a hand-built state: home has its rotation and its flex full.
    const home = state.home;
    state = { ...initializeDraft(), home: { ...home, starterHitters: [] } };
    const taken = draftedIds(state);
    const free = (pred) => cards.find(c => !taken.has(c.id) && pred(c));

    assert.throws(
        () => pick(state, 'home', free(c => c.type === 'pitcher' && c.role === 'Starter'), 'starterPitcher'),
        /Pick rejected: no-bucket/,
    );
    assert.throws(
        () => pick(state, 'home', free(c => c.type === 'pitcher' && c.role !== 'Starter'), 'reliefPitcher'),
        /Pick rejected: no-bucket/,
    );
    assert.throws(
        () => pick(state, 'home', free(c => c.type === 'hitter'), 'benchHitter'),
        /not available for this card/,
    );
});

test('a full draft gives each side 9 + 4 + 7 distinct cards within the cap', () => {
    const state = runDraft();
    assert.equal(isDraftComplete(state), true);
    assert.equal(whoseDraftTurn(state), null);
    assert.equal(state.picks.length, 40);
    assert.equal(draftedIds(state).size, 40);

    const byId = new Map(cards.map(c => [c.id, c]));
    for (const side of ['home', 'away']) {
        const t = state[side];
        assert.equal(t.starterHitters.length, 9);
        assert.equal(t.starterPitchers.length, 4);
        assert.equal(t.benchHitters.length + t.reliefPitchers.length, 7);
        const spent = [...t.starterHitters, ...t.starterPitchers, ...t.reliefPitchers]
            .reduce((sum, id) => sum + byId.get(id).points, 0)
            + t.benchHitters.reduce((sum, id) => sum + Math.ceil(byId.get(id).points / 5), 0);
        assert.equal(t.pointsRemaining, 5000 - spent);
        assert.ok(t.pointsRemaining >= 0);
    }
    assert.throws(
        () => pick(state, 'home', cards.find(c => !draftedIds(state).has(c.id)), 'starterHitter'),
        /already complete/,
    );
});

test('a spendthrift draft is still completable: the budget bound leaves room for the rest', () => {
    // Each side always takes the most expensive card the engine accepts, so
    // every pick leans on the forward-looking budget check.
    const priciest = [...cards].sort((a, b) => b.points - a.points || (a.id < b.id ? -1 : 1));
    const state = runDraft({ order: priciest });
    assert.equal(isDraftComplete(state), true);
    assert.ok(state.home.pointsRemaining >= 0 && state.away.pointsRemaining >= 0);
});

test('pickFirstAccepted skips cards the engine rejects', () => {
    // Four catcher-only starters cannot be seated (C, 1B, DH), so the fourth
    // starter pick has to move past the remaining catcher-only cards.
    const catcherOnly = (c) => c.type === 'hitter' && c.positions.every(p => p.position === 'C');
    const order = [...cards.filter(catcherOnly), ...cards.filter(c => !catcherOnly(c))];
    let state = initializeDraft();
    for (let i = 0; i < 8; i++) state = pickFirstAccepted(state, 'starterHitter', order);

    const byId = new Map(cards.map(c => [c.id, c]));
    for (const side of ['home', 'away']) {
        const picked = state[side].starterHitters.map(id => byId.get(id));
        assert.equal(picked.length, 4);
        assert.equal(picked.filter(catcherOnly).length, 3);
    }
});
