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
import { plainGame, withRunners, playOutcome, batterAt, patchPitcher, patchPlayer } from './atbat-fixtures.js';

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

// ---------------------------------------------------------------------------
// rollSequence
// ---------------------------------------------------------------------------

test('rollSequence counts the rolls of one game: +1 per rolling action, unchanged otherwise', () => {
    let state = newGame();
    assert.equal(state.rollSequence, 0);
    state = act(state, { type: 'ROLL_STARTERS' }, [1]);
    assert.equal(state.rollSequence, 1);
    state = skipToPitch(state);
    assert.equal(state.rollSequence, 1, 'skipping subs rolls nothing');
    state = act(state, { type: 'ROLL_PITCH' }, [10]);
    assert.equal(state.rollSequence, 2);
    state = act(state, { type: 'ROLL_SWING' }, [10]);
    assert.equal(state.rollSequence, 3);
});

test('two games in the same process do not share a roll sequence', () => {
    let a = skipToPitch(plainGame());
    let b = skipToPitch(plainGame());
    assert.equal(a.rollSequence, 1);
    assert.equal(b.rollSequence, 1);
    a = act(a, { type: 'ROLL_PITCH' }, [10]);
    a = act(a, { type: 'ROLL_SWING' }, [10]);
    b = act(b, { type: 'ROLL_PITCH' }, [10]);
    assert.equal(a.rollSequence, 3);
    assert.equal(b.rollSequence, 2);
});

test('a restored game continues its own sequence', () => {
    // A state loaded from the database after a server restart.
    const restored = { ...skipToPitch(plainGame()), rollSequence: 500 };
    const pitched = act(restored, { type: 'ROLL_PITCH' }, [10]);
    assert.equal(pitched.rollSequence, 501);
    const gb = { ...playOutcome(withRunners(plainGame(), { first: 5 }), 'GB'), rollSequence: 700 };
    assert.equal(act(gb, { type: 'GB_DECISION', choice: 'dp' }, [4]).rollSequence, 701);
});

test('a steal throw advances the sequence by one like any other roll', () => {
    const start = { ...withRunners(plainGame(), { first: 5 }), phase: 'pre_atbat', subPhaseStep: 'offense_first', rollSequence: 40 };
    const runner = batterAt(start, 5);
    const resolve = act(start, { type: 'STEAL', runnerId: runner.cardId });
    assert.equal(resolve.phase, 'steal_resolve');
    assert.equal(resolve.rollSequence, 40);
    const thrown = act(resolve, { type: 'STEAL_G_DECISION' }, [5]);
    assert.equal(thrown.lastRoll, 5);
    assert.equal(thrown.rollSequence, 41);
});

// ---------------------------------------------------------------------------
// Pending results
// ---------------------------------------------------------------------------

const STALE = {
    pendingDpResult: { roll: 2, defenseTotal: 5, offenseSpeed: 12, isDP: false, goldGloveUsed: false, choice: 'dp' },
    pendingExtraBaseResult: { runnerId: 'x', runnerName: 'X', roll: 3, defenseTotal: 6, runnerSpeed: 15, safe: true, goldGloveUsed: false },
    pendingStealResult: { runnerId: 'y', runnerName: 'Y', roll: 4, defenseTotal: 7, runnerSpeed: 14, safe: true, goldGloveUsed: false },
};

const pendingCount = (state) =>
    [state.pendingDpResult, state.pendingExtraBaseResult, state.pendingStealResult].filter(Boolean).length;

test('an inning-ending double play is still described when the next half starts', () => {
    const gb = playOutcome({ ...withRunners(plainGame(), { first: 5 }), outs: 1 }, 'GB');
    const after = act(gb, { type: 'GB_DECISION', choice: 'dp' }, [20]);
    assert.equal(after.halfInning, 'bottom');
    assert.equal(after.outs, 0);
    assert.equal(after.pendingDpResult.isDP, true);
    assert.equal(after.lastRollType, 'fielding');

    const pitched = act(skipToPitch(after), { type: 'ROLL_PITCH' }, [10]);
    assert.equal(pendingCount(pitched), 0, 'the next pitch clears it');
});

test('a runner thrown out to end the inning is still described when the next half starts', () => {
    let start = { ...withRunners(plainGame(), { second: 5 }), outs: 2 };
    const runner = batterAt(start, 5);
    // Slow enough that a 20 beats him even with the +5 home and +5 two-out bonuses.
    start = patchPlayer(start, 'awayTeam', runner.cardId, { speed: 8 });
    let state = playOutcome(start, 'S');
    state = act(state, { type: 'SEND_RUNNERS', runnerIds: [runner.cardId] });
    state = act(state, { type: 'EXTRA_BASE_THROW', runnerId: runner.cardId }, [20]);
    assert.equal(state.halfInning, 'bottom');
    assert.equal(state.pendingExtraBaseResult.safe, false);
    assert.equal(state.pendingExtraBaseResult.runnerId, runner.cardId);

    const pitched = act(skipToPitch(state), { type: 'ROLL_PITCH' }, [10]);
    assert.equal(pendingCount(pitched), 0);
});

test('a new fielding result replaces whatever result was still pending', () => {
    // The pitch has normally cleared everything by this point; each handler
    // still enforces the one-at-a-time contract on its own.
    const gb = { ...playOutcome(withRunners(plainGame(), { first: 5 }), 'GB'), ...STALE, pendingDpResult: null };
    const afterGb = act(gb, { type: 'GB_DECISION', choice: 'dp' }, [1]);
    assert.ok(afterGb.pendingDpResult);
    assert.equal(pendingCount(afterGb), 1);

    const start = withRunners(plainGame(), { second: 5 });
    const runner = batterAt(start, 5);
    let offer = playOutcome(start, 'S');
    offer = act({ ...offer, ...STALE, pendingExtraBaseResult: null }, { type: 'SEND_RUNNERS', runnerIds: [runner.cardId] });
    const afterThrow = act(offer, { type: 'EXTRA_BASE_THROW', runnerId: runner.cardId }, [1]);
    assert.ok(afterThrow.pendingExtraBaseResult);
    assert.equal(pendingCount(afterThrow), 1);
});

test('a bunt or an intentional walk leaves no earlier result pending', () => {
    const bunt = act({ ...buntDecision({ GB: '1-20' }), ...STALE }, { type: 'SAC_BUNT' }, [9]);
    assert.equal(pendingCount(bunt), 0);

    const walk = act({ ...plainGame(), ...STALE }, { type: 'INTENTIONAL_WALK' });
    assert.equal(walk.lastOutcome, 'IBB');
    assert.equal(pendingCount(walk), 0);
});

test('the starting-pitcher roll is typed sp', () => {
    const state = act(newGame(), { type: 'ROLL_STARTERS' }, [8]);
    assert.equal(state.lastRollType, 'sp');
    assert.equal(fieldingTeam(state).pitcher.assignedPosition, 'Starter-2');
});
