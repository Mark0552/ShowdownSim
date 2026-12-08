/**
 * Malformed input must never throw inside the engine: the server calls
 * processAction straight from the WebSocket message listener, so an exception
 * there takes down every room.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, processAction, skipToPitch } from './helpers.js';
import { plainGame, withRunners, playOutcome, patchBatter } from './atbat-fixtures.js';
import { parseRange, resolveChart } from '../engine/dice.js';

test('parseRange tolerates chart values that are not strings', () => {
    assert.deepEqual(parseRange(7), { low: 7, high: 7 });
    assert.equal(parseRange({ low: 1 }), null);
    assert.equal(parseRange(['1-5']), null);
    assert.equal(parseRange(true), null);
    assert.equal(parseRange(null), null);
    assert.deepEqual(parseRange('3-9'), { low: 3, high: 9 });
    assert.deepEqual(parseRange('18+'), { low: 18, high: 99 });
});

test('a chart with non-string ranges still resolves a swing', () => {
    assert.equal(resolveChart({ SO: 5, GB: ['6-10'], S: '6-20' }, 5, true), 'SO');
    assert.equal(resolveChart({ SO: 5, GB: ['6-10'], S: '6-20' }, 8, true), 'S');
});

test('a swing against a numeric chart value does not throw', () => {
    let state = skipToPitch(plainGame());
    state = act(state, { type: 'ROLL_PITCH' }, [1]);
    state = patchBatter({ ...state, usedPitcherChart: false }, { chart: { SO: 20, S: { bad: true } } });
    const after = act(state, { type: 'ROLL_SWING' }, [20]);
    assert.equal(after.lastOutcome, 'SO');
});

test('SEND_RUNNERS with a non-array runnerIds is ignored', () => {
    const offer = playOutcome(withRunners(plainGame(), { second: 5 }), 'S');
    assert.equal(offer.phase, 'extra_base_offer');
    const runnerId = offer.extraBaseEligible[0].runnerId;
    for (const runnerIds of [5, runnerId, { length: 1 }, true]) {
        const after = processAction(offer, { type: 'SEND_RUNNERS', runnerIds });
        assert.equal(after, offer, `runnerIds=${JSON.stringify(runnerIds)} must leave the state untouched`);
    }
});

test('processAction ignores an action that is not an object', () => {
    const state = plainGame();
    for (const action of [null, undefined, 'ROLL_PITCH', 42]) {
        assert.equal(processAction(state, action), state);
    }
});
