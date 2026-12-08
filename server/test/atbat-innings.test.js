/**
 * Half-inning boundaries: the batting order, the CY icon and what is carried
 * into the next half-inning.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, fieldingTeam, battingTeam } from './helpers.js';
import { plainGame, withRunners, playOutcome, giveIcon } from './atbat-fixtures.js';
import { endHalfInning } from '../engine/phases/baserunning.js';

/** Strike out the side, returning the state at the start of the next half. */
function strikeOutSide(state) {
    for (let i = 0; i < 3; i++) state = playOutcome(state, 'SO');
    return state;
}

// ---------------------------------------------------------------------------
// Batting order
// ---------------------------------------------------------------------------

test('the batting order moves on when the third out ends a plate appearance', () => {
    const start = plainGame();
    const after = strikeOutSide(start);
    assert.equal(after.halfInning, 'bottom');
    assert.equal(after.awayTeam.currentBatterIndex, 3);
});

test('a third out made during a plate appearance leaves the batter due up next time', () => {
    // Cleanup hitter at the plate, two outs, a runner is put out on the bases.
    const start = withRunners(plainGame(), { first: 1 });
    const midAtBat = {
        ...start, outs: 3,
        awayTeam: { ...start.awayTeam, currentBatterIndex: 3 },
    };
    const kept = endHalfInning(midAtBat, { batterCompleted: false });
    assert.equal(kept.halfInning, 'bottom');
    assert.equal(kept.outs, 0);
    assert.equal(kept.awayTeam.currentBatterIndex, 3, 'he never finished his turn at bat');

    const completed = endHalfInning(midAtBat);
    assert.equal(completed.awayTeam.currentBatterIndex, 4, 'default: the batter made the out');
});

// ---------------------------------------------------------------------------
// CY icon
// ---------------------------------------------------------------------------

test('a CY pitcher who retires the side in order gains an inning', () => {
    let state = plainGame();
    const starter = fieldingTeam(state).pitcher;
    state = giveIcon(state, starter.cardId, 'CY');
    const after = strikeOutSide(state);
    assert.equal(after.homeTeam.cyBonusInnings, 1);
    assert.ok(after.gameLog.some(line => line.startsWith('CY icon:')));
});

test('a CY reliever who gets only the last out of a clean inning gains nothing', () => {
    let state = { ...plainGame(), inning: 8 };
    const closer = fieldingTeam(state).bullpen.find(p => p.role === 'Closer');
    state = giveIcon(state, closer.cardId, 'CY');

    state = playOutcome(state, 'SO');
    state = playOutcome(state, 'SO');
    if (state.phase === 'pre_atbat') state = act(state, { type: 'SKIP_SUB' });
    state = act(state, { type: 'PITCHING_CHANGE', bullpenCardId: closer.cardId });
    assert.equal(fieldingTeam(state).pitcher.cardId, closer.cardId);
    state = playOutcome(state, 'SO');

    assert.equal(state.halfInning, 'bottom');
    assert.equal(state.homeTeam.cyBonusInnings || 0, 0);
    assert.equal(state.homeTeam.iconUsage[closer.cardId]?.CY, undefined);
    assert.ok(!state.gameLog.some(line => line.startsWith('CY icon:')));
    assert.equal(state.homeTeam.pitcherStats[closer.cardId].ip, 1, 'he is credited with one out');
});

test('a baserunner spoils the CY inning even when three outs follow', () => {
    let state = plainGame();
    state = giveIcon(state, fieldingTeam(state).pitcher.cardId, 'CY');
    state = playOutcome(state, 'W');
    const after = strikeOutSide(state);
    assert.equal(after.halfInning, 'bottom');
    assert.equal(after.homeTeam.cyBonusInnings || 0, 0);
    assert.equal(battingTeam(after), after.homeTeam);
});
