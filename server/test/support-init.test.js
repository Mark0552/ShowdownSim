/**
 * Building a game from lineup data: the batting order, malformed lineup
 * data (in lineup mode it is whatever the client sent) and series context.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLineup, initializeGame, newGame, act, battingTeam, HOME, AWAY } from './helpers.js';
import { plainGame } from './atbat-fixtures.js';
import { FIELD_SLOTS, atPreAtBat, late } from './support-fixtures.js';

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

// ---------------------------------------------------------------------------
// The state a game starts with
// ---------------------------------------------------------------------------

test('every starter begins with the full stat line a substitute gets on his first play', () => {
    // A pinch hitter has no line until the engine records his first stat.
    let scene = atPreAtBat(late(plainGame()));
    const sub = battingTeam(scene).bench[0];
    scene = act(scene, { type: 'PINCH_HIT', benchCardId: sub.cardId });
    assert.equal(battingTeam(scene).batterStats[sub.cardId], undefined);
    if (scene.phase === 'pre_atbat') scene = act(scene, { type: 'SKIP_SUB' });
    scene = act(scene, { type: 'INTENTIONAL_WALK' });
    const fullLine = Object.keys(battingTeam(scene).batterStats[sub.cardId]).sort();
    assert.ok(fullLine.includes('pa') && fullLine.includes('sf'));

    const fresh = newGame();
    for (const team of [fresh.homeTeam, fresh.awayTeam]) {
        for (const p of team.lineup) {
            const line = team.batterStats[p.cardId];
            assert.deepEqual(Object.keys(line).sort(), fullLine, `${p.name}'s batting line`);
            assert.ok(Object.values(line).every(v => v === 0));
        }
    }
});

test('a new game has nobody on base and no pitcher answering for a runner', () => {
    const state = newGame();
    assert.deepEqual(state.bases, { first: null, second: null, third: null });
    assert.deepEqual(state.runnerResponsiblePitcher, {});
});

// ---------------------------------------------------------------------------
// Malformed lineup data
// ---------------------------------------------------------------------------

test('lineup data of the wrong shape builds a game instead of throwing', () => {
    for (const bad of [null, undefined, {}, { slots: null }, { slots: 'x' }, { slots: [{}] }, { slots: [null, 7, { card: null }, { card: {} }] }]) {
        const state = gameWith(bad);
        assertPlayableLineup(state.homeTeam);
        assert.ok(state.homeTeam.pitcher, 'there is always a pitcher');
    }
});

test('a card with malformed positions, icons, chart or slot key is tolerated', () => {
    const data = buildLineup();
    const mangle = (s) => ({ ...s, card: { ...s.card, positions: 'SS', icons: 'G', chart: null } });
    let bad = { ...data, slots: data.slots.map(s => (s.assignedPosition === 'SS' ? mangle(s) : s)) };
    bad = withSlot(bad, 'Reliever', { assignedPosition: 7 });
    bad = { ...bad, slots: [...bad.slots, { card: { ...data.slots[0].card, id: 'p-x', type: 'pitcher', positions: [null, 3] }, assignedPosition: null }] };

    let state = gameWith(bad);
    assertPlayableLineup(state.homeTeam);
    const ss = state.homeTeam.lineup.find(p => p.assignedPosition === 'SS');
    assert.deepEqual([ss.positions, ss.icons, ss.chart], [[], [], {}]);
    assert.deepEqual(state.homeTeam.bullpen.find(p => p.cardId === 'p-x').positions, []);
    // And the game can start.
    state = act(state, { type: 'ROLL_STARTERS' }, [1]);
    assert.notEqual(state.phase, 'sp_roll');
});

// ---------------------------------------------------------------------------
// Series context
// ---------------------------------------------------------------------------

test('series game 2 advances the rotation one spot from game 1', () => {
    const state = newGame({ seriesContext: { gameNumber: 2, homeStarterOffset: 3, awayStarterOffset: 3 } });
    assert.equal(state.homeTeam.pitcher.assignedPosition, 'Starter-4');
    assert.equal(state.awayTeam.pitcher.assignedPosition, 'Starter-4');
    assert.notEqual(state.phase, 'sp_roll');
});

test('a series context without starter offsets falls back to SP1 in game 1', () => {
    const state = newGame({ seriesContext: { gameNumber: 2 } });
    assert.equal(state.homeTeam.pitcher.assignedPosition, 'Starter-2');
    assert.equal(state.awayTeam.pitcher.assignedPosition, 'Starter-2');
    assert.ok(!state.gameLog.some(line => line.includes('NaN')), state.gameLog.join(' | '));
});

test('a malformed series context is treated as a single game', () => {
    for (const seriesContext of [{ gameNumber: '2' }, { gameNumber: 2.5 }, { gameNumber: null }, 'x', 3]) {
        assert.equal(newGame({ seriesContext }).phase, 'sp_roll');
    }
});

test('reliever history of the wrong shape does not throw', () => {
    const data = buildLineup();
    const reliever = data.slots.find(s => s.assignedPosition === 'Reliever').card;
    const state = gameWith(data, {
        gameNumber: 3, homeStarterOffset: 1, awayStarterOffset: 1,
        relieverHistory: { creator: { [reliever.id]: 5 }, opponent: 'x' },
    });
    assert.equal(state.homeTeam.bullpen.find(p => p.cardId === reliever.id).ipPenalty, undefined);
});

test('a reliever who pitched in the previous games carries an IP penalty', () => {
    const data = buildLineup();
    const reliever = data.slots.find(s => s.assignedPosition === 'Reliever').card;
    const state = gameWith(data, {
        gameNumber: 3, homeStarterOffset: 1, awayStarterOffset: 1,
        relieverHistory: { creator: { [reliever.id]: [1, 2] }, opponent: {} },
    });
    assert.equal(state.homeTeam.bullpen.find(p => p.cardId === reliever.id).ipPenalty, 2);
});
