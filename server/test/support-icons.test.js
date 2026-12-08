/**
 * Listing the fielders whose Gold Glove can be offered on a play.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldingTeam } from './helpers.js';
import { plainGame, giveIcon, patchPlayer, withRunners, playOutcome } from './atbat-fixtures.js';
import { findAllGPlayers } from '../engine/icons.js';
import { INFIELD_POSITIONS, OUTFIELD_POSITIONS } from '../engine/fielding.js';

const at = (state, slot) => fieldingTeam(state).lineup.find(p => p.assignedPosition === slot);

/** A game in which the home fielders at the given slots hold a Gold Glove. */
function gloves(...slots) {
    let state = plainGame();
    for (const slot of slots) state = giveIcon(state, at(state, slot).cardId, 'G');
    return state;
}

const listed = (state, filter) => findAllGPlayers(fieldingTeam(state), filter).map(g => g.cardId).sort();
const ids = (state, ...slots) => slots.map(slot => at(state, slot).cardId).sort();

test('every fielder with an unused Gold Glove at his own position is listed', () => {
    const state = gloves('SS', 'CF', 'C');
    assert.deepEqual(listed(state), ids(state, 'SS', 'CF', 'C'));
    assert.deepEqual(findAllGPlayers(fieldingTeam(state)).find(g => g.cardId === at(state, 'SS').cardId),
        { cardId: at(state, 'SS').cardId, name: at(state, 'SS').name, position: 'SS' });
});

test('corner outfielders in the LF-RF slots are listed', () => {
    const state = gloves('LF-RF-1', 'LF-RF-2');
    assert.deepEqual(listed(state), ids(state, 'LF-RF-1', 'LF-RF-2'));
    assert.deepEqual(listed(state, OUTFIELD_POSITIONS), ids(state, 'LF-RF-1', 'LF-RF-2'));
    assert.deepEqual(findAllGPlayers(fieldingTeam(state)).map(g => g.position), ['LF-RF', 'LF-RF']);
});

test('the position filter keeps only the named positions', () => {
    const state = gloves('SS', '1B', 'CF', 'C');
    assert.deepEqual(listed(state, INFIELD_POSITIONS), ids(state, 'SS', '1B'));
    assert.deepEqual(listed(state, OUTFIELD_POSITIONS), ids(state, 'CF'));
});

test('a fielder out of position, a DH and a spent Gold Glove are not listed', () => {
    let state = gloves('SS', '3B', 'DH', '2B');
    // The shortstop is no shortstop; the second baseman already used his.
    state = patchPlayer(state, 'homeTeam', at(state, 'SS').cardId, { positions: [{ position: 'CF', fielding: 2 }] });
    const second = at(state, '2B').cardId;
    state = { ...state, homeTeam: { ...state.homeTeam, iconUsage: { [second]: { G: 1 } } } };
    assert.deepEqual(listed(state), ids(state, '3B'));
});

test('a ground ball offers the infield Gold Gloves and nobody else\'s', () => {
    const state = gloves('SS', 'CF', 'LF-RF-1', 'C');
    const gb = playOutcome(withRunners(state, { first: 5 }), 'GB');
    assert.equal(gb.phase, 'gb_decision');
    assert.deepEqual(gb.gbOptions.gPlayers.map(g => g.cardId), ids(state, 'SS'));
});
