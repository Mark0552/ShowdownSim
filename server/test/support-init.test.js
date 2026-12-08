/**
 * Building a game from lineup data: the batting order, malformed lineup
 * data (in lineup mode it is whatever the client sent) and series context.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLineup, initializeGame, newGame, act, HOME, AWAY } from './helpers.js';
import { FIELD_SLOTS } from './support-fixtures.js';

const away = () => buildLineup({ offset: 12 });
const gameWith = (homeData, seriesContext) => initializeGame(homeData, away(), HOME, AWAY, seriesContext);

/** Lineup data with one field slot's entry rewritten. */
function withSlot(data, slotKey, patch) {
    return { ...data, slots: data.slots.map(s => (s.assignedPosition === slotKey ? { ...s, ...patch } : s)) };
}

function assertPlayableLineup(team) {
    assert.equal(team.lineup.length, 9);
    assert.equal(new Set(team.lineup.map(p => p.cardId)).size, 9, 'nine distinct players');
    assert.deepEqual(team.lineup.map(p => p.assignedPosition).sort(), [...FIELD_SLOTS].sort(), 'every slot is covered once');
    for (const slot of FIELD_SLOTS) assert.ok(team.fieldingAt[slot], `${slot} has a fielder`);
}

// ---------------------------------------------------------------------------
// Batting order
// ---------------------------------------------------------------------------

test('lineup hitters bat in battingOrder, whatever order the slots arrive in', () => {
    const data = buildLineup({ order: ['CF', 'SS', 'C', 'DH', '1B', '2B', '3B', 'LF-RF-1', 'LF-RF-2'] });
    const shuffled = { ...data, slots: [...data.slots].reverse() };
    const { homeTeam } = gameWith(shuffled);
    assert.deepEqual(homeTeam.lineup.map(p => p.assignedPosition),
        ['CF', 'SS', 'C', 'DH', '1B', '2B', '3B', 'LF-RF-1', 'LF-RF-2']);
});

test('a lineup hitter saved without a batting order still plays, in the spot left open', () => {
    // What the team builder saves after a card is dropped onto a filled slot:
    // the replaced card's order number is gone and the new card has none.
    const data = buildLineup();
    const ssOrder = data.slots.find(s => s.assignedPosition === 'SS').battingOrder;
    const ssCard = data.slots.find(s => s.assignedPosition === 'SS').card;
    const { homeTeam } = gameWith(withSlot(data, 'SS', { battingOrder: null }));

    assertPlayableLineup(homeTeam);
    assert.equal(homeTeam.lineup[ssOrder - 1].cardId, ssCard.id, 'he bats where the card he replaced did');
    assert.equal(homeTeam.fieldingAt.SS, ssCard.id);
});

test('a lineup with no batting orders at all bats in slot order', () => {
    const data = buildLineup();
    const unordered = { ...data, slots: data.slots.map(s => ({ ...s, battingOrder: null })) };
    const { homeTeam } = gameWith(unordered);
    assertPlayableLineup(homeTeam);
    assert.deepEqual(homeTeam.lineup.map(p => p.assignedPosition), FIELD_SLOTS);
});

test('two hitters claiming the same batting spot both play', () => {
    const data = buildLineup();
    const { homeTeam } = gameWith(withSlot(data, 'CF', { battingOrder: 1 }));
    assertPlayableLineup(homeTeam);
    assert.equal(homeTeam.lineup[0].assignedPosition, 'C', 'the first claim keeps the spot');
});

test('bench hitters never bat, even with a batting order on them', () => {
    const data = buildLineup();
    const benchIds = data.slots.filter(s => s.assignedPosition === 'bench').map(s => s.card.id);
    const stamped = { ...data, slots: data.slots.map(s => (s.assignedPosition === 'bench' ? { ...s, battingOrder: 1 } : s)) };
    const { homeTeam } = gameWith(stamped);
    assertPlayableLineup(homeTeam);
    assert.deepEqual(homeTeam.bench.map(p => p.cardId), benchIds);
    assert.ok(!homeTeam.lineup.some(p => benchIds.includes(p.cardId)));
});

test('a short lineup is filled with distinct placeholders, not a repeated player', () => {
    const data = buildLineup();
    const short = { ...data, slots: data.slots.filter(s => !['SS', 'CF'].includes(s.assignedPosition)) };
    const { homeTeam } = gameWith(short);
    assertPlayableLineup(homeTeam);
    assert.equal(homeTeam.lineup.filter(p => p.name === 'Empty').length, 2);
});
