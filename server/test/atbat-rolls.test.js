/**
 * The roll contract the client renders from: state.lastRollType names the
 * kind of roll, and at most one pending*Result describes the latest fielding
 * play until the next pitch replaces it.
 *
 *   'sp' starting pitchers · 'pitch' · 'swing' · 'fielding' ground-ball play
 *   'extra_base' outfield throw · 'steal' catcher throw · 'bunt' sacrifice bunt
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, newGame, skipToPitch, fieldingTeam } from './helpers.js';
import { plainGame, withRunners, playOutcome, batterAt, patchPitcher } from './atbat-fixtures.js';

/** Runner on 1st, nobody out, offense at its bunt decision. */
function buntDecision(pitcherChart) {
    let state = withRunners(plainGame(), { first: 5 });
    state = patchPitcher(state, { chart: pitcherChart });
    state = act(state, { type: 'SKIP_SUB' });
    assert.equal(state.phase, 'bunt_decision');
    return state;
}

test('pitch and swing rolls are typed', () => {
    let state = skipToPitch(plainGame());
    state = act(state, { type: 'ROLL_PITCH' }, [7]);
    assert.equal(state.lastRollType, 'pitch');
    assert.equal(state.lastRoll, 7);
    state = act(state, { type: 'ROLL_SWING' }, [3]);
    assert.equal(state.lastRollType, 'swing');
    assert.equal(state.lastRoll, 3);
});

test('a ground-ball play is a fielding roll with a DP result', () => {
    const gb = playOutcome(withRunners(plainGame(), { first: 5 }), 'GB');
    const after = act(gb, { type: 'GB_DECISION', choice: 'dp' }, [4]);
    assert.equal(after.lastRollType, 'fielding');
    assert.equal(after.lastRoll, 4);
    assert.equal(after.pendingDpResult.roll, 4);
    assert.equal(after.pendingExtraBaseResult, null);
    assert.equal(after.pendingStealResult, null);
});

test('an extra-base throw is an extra_base roll with its own result', () => {
    const start = withRunners(plainGame(), { second: 5 });
    const runner = batterAt(start, 5);
    let state = playOutcome(start, 'S');
    state = act(state, { type: 'SEND_RUNNERS', runnerIds: [runner.cardId] });
    state = act(state, { type: 'EXTRA_BASE_THROW', runnerId: runner.cardId }, [6]);
    assert.equal(state.lastRollType, 'extra_base');
    assert.equal(state.lastRoll, 6);
    assert.equal(state.pendingExtraBaseResult.roll, 6);
    assert.equal(state.pendingExtraBaseResult.safe, true);
});

test('a successful sacrifice bunt is a bunt roll with outcome SAC', () => {
    const after = act(buntDecision({ GB: '1-20' }), { type: 'SAC_BUNT' }, [9]);
    assert.equal(after.lastRollType, 'bunt');
    assert.equal(after.lastRoll, 9);
    assert.equal(after.lastOutcome, 'SAC');
    assert.equal(after.outs, 1);
    assert.equal(after.bases.first, null);
    assert.ok(after.bases.second);
});

test('a popped-up bunt is a bunt roll with outcome PU and the runner holds', () => {
    const before = buntDecision({ PU: '1-20' });
    const after = act(before, { type: 'SAC_BUNT' }, [9]);
    assert.equal(after.lastRollType, 'bunt');
    assert.equal(after.lastOutcome, 'PU');
    assert.equal(after.outs, 1);
    assert.equal(after.bases.first, before.bases.first);
});

test('the starting-pitcher roll is typed sp', () => {
    const state = act(newGame(), { type: 'ROLL_STARTERS' }, [8]);
    assert.equal(state.lastRollType, 'sp');
    assert.equal(fieldingTeam(state).pitcher.assignedPosition, 'Starter-2');
});
