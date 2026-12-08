/**
 * Default lineup built from a drafted roster, and the slot seating behind it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCard, allCards } from './helpers.js';
import { runDraft } from './draft-helpers.js';
import { buildLineupFromDraftedTeam } from '../engine/draft.js';
import {
    HITTER_SLOTS, hitterFitsSlot, assignHittersToSlots, hitterMatchingSize,
} from '../engine/draftConstraints.js';

const onlyPlays = (...positions) => (c) =>
    c.positions.length > 0 && c.positions.every(p => positions.includes(p.position));

test('assignHittersToSlots seats each hitter in a distinct slot it can play', () => {
    const hitters = [
        findCard(onlyPlays('C'), 'hitter'),
        findCard(onlyPlays('SS'), 'hitter'),
        findCard(onlyPlays('CF'), 'hitter'),
        findCard(onlyPlays('LF', 'RF'), 'hitter'),
    ];
    const seats = assignHittersToSlots(hitters);
    const byId = new Map(hitters.map(h => [h.id, h]));
    assert.equal(Object.keys(seats).length, hitters.length);
    assert.equal(new Set(Object.values(seats)).size, hitters.length);
    for (const [slot, id] of Object.entries(seats)) {
        assert.ok(HITTER_SLOTS.includes(slot));
        assert.ok(hitterFitsSlot(byId.get(id), slot), `${byId.get(id).name} at ${slot}`);
    }
});

test('assignHittersToSlots returns null when the hitters cannot all be seated', () => {
    const catchers = allCards().filter(c => c.type === 'hitter' && onlyPlays('C')(c)).slice(0, 4);
    assert.equal(catchers.length, 4, 'fixture needs four catcher-only cards');
    // C, 1B and DH are the only slots a catcher-only card can take.
    assert.equal(hitterMatchingSize(catchers), 3);
    assert.equal(assignHittersToSlots(catchers), null);
    assert.notEqual(assignHittersToSlots(catchers.slice(0, 3)), null);
});

test('slot order sets seat preference without changing who can be seated', () => {
    const shortstop = findCard(onlyPlays('SS'), 'hitter');
    assert.deepEqual(assignHittersToSlots([shortstop], ['1B', 'SS', 'DH']), { '1B': shortstop.id });
    assert.deepEqual(assignHittersToSlots([shortstop], ['SS', '1B', 'DH']), { SS: shortstop.id });
});

test('a completed draft yields a full default lineup the engine can start from', () => {
    const state = runDraft();
    const cards = allCards();
    const byId = new Map(cards.map(c => [c.id, c]));

    for (const side of ['home', 'away']) {
        const team = state[side];
        const lineup = buildLineupFromDraftedTeam(team, cards, side);
        assert.equal(lineup.slots.length, 20);

        const starters = lineup.slots.filter(s => s.card.type === 'hitter' && s.assignedPosition !== 'bench');
        assert.deepEqual(starters.map(s => s.assignedPosition).sort(), [...HITTER_SLOTS].sort());
        assert.deepEqual(starters.map(s => s.battingOrder).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
        for (const s of starters) {
            assert.ok(hitterFitsSlot(byId.get(s.card.id), s.assignedPosition), `${s.card.name} at ${s.assignedPosition}`);
            assert.equal(s.isBackup, false);
        }

        const rotation = lineup.slots.filter(s => s.assignedPosition.startsWith('Starter-'));
        assert.deepEqual(rotation.map(s => s.assignedPosition), ['Starter-1', 'Starter-2', 'Starter-3', 'Starter-4']);
        assert.deepEqual(rotation.map(s => s.card.id), team.starterPitchers);

        const bench = lineup.slots.filter(s => s.assignedPosition === 'bench');
        assert.deepEqual(bench.map(s => s.card.id), team.benchHitters);
        assert.ok(bench.every(s => s.isBackup && s.battingOrder === null));

        const pen = lineup.slots.filter(s => s.assignedPosition === 'Reliever' || s.assignedPosition === 'Closer');
        assert.deepEqual(pen.map(s => s.card.id), team.reliefPitchers);
        for (const s of pen) assert.equal(s.assignedPosition, s.card.role);
    }
});

test('the default lineup prefers natural positions over 1B and DH', () => {
    const cards = allCards();
    const hitters = [
        findCard(onlyPlays('C'), 'hitter'),
        findCard(onlyPlays('SS'), 'hitter'),
        findCard(onlyPlays('CF'), 'hitter'),
    ];
    const team = {
        pointsRemaining: 0,
        starterHitters: hitters.map(h => h.id),
        benchHitters: [], starterPitchers: [], reliefPitchers: [],
    };
    const lineup = buildLineupFromDraftedTeam(team, cards);
    assert.deepEqual(lineup.slots.map(s => s.assignedPosition), ['C', 'SS', 'CF']);
});
