/**
 * Smoke tests for the test scaffolding itself plus two owner-confirmed rules
 * from CLAUDE.md ("Rule Clarifications"). Area-specific suites live next to
 * this file.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    newGame, startedGame, skipToPitch, pitchAndSwing, act, rollFor,
    currentBatter, fieldingTeam, whoseTurn,
} from './helpers.js';

test('a new game waits for the starting-pitcher roll', () => {
    const state = newGame();
    assert.equal(state.phase, 'sp_roll');
    assert.equal(whoseTurn(state), 'home');
    assert.equal(state.homeTeam.lineup.length, 9);
    assert.equal(state.awayTeam.lineup.length, 9);
});

test('the starter roll picks the same rotation slot for both teams', () => {
    const state = startedGame({ spRoll: 11 }); // 11-15 = SP3
    assert.equal(state.homeTeam.pitcher.assignedPosition, 'Starter-3');
    assert.equal(state.awayTeam.pitcher.assignedPosition, 'Starter-3');
    assert.equal(state.inning, 1);
    assert.equal(state.halfInning, 'top');
});

test('default lineups field nine distinct players per team', () => {
    const state = startedGame();
    for (const team of [state.homeTeam, state.awayTeam]) {
        assert.equal(new Set(team.lineup.map(p => p.cardId)).size, 9);
        assert.equal(new Set(team.lineup.map(p => p.name)).size, 9);
    }
});

test('pitch total must be strictly greater than On-Base to use the pitcher chart', () => {
    const base = skipToPitch(startedGame());
    const batter = currentBatter(base);
    const control = fieldingTeam(base).pitcher.control;
    const tieRoll = batter.onBase - control; // roll + control === onBase
    assert.ok(tieRoll >= 1 && tieRoll <= 20, 'fixture should allow an exact tie');

    const tie = act(base, { type: 'ROLL_PITCH' }, [tieRoll]);
    assert.equal(tie.lastPitchTotal, batter.onBase);
    assert.equal(tie.usedPitcherChart, false, 'a tie goes to the batter');

    const beat = act(base, { type: 'ROLL_PITCH' }, [tieRoll + 1]);
    assert.equal(beat.usedPitcherChart, true);
});

test('a strikeout on the pitcher chart records one out and moves to the next batter', () => {
    const base = startedGame();
    const first = currentBatter(base);
    const soRoll = rollFor(fieldingTeam(base).pitcher.chart, 'SO');
    const after = pitchAndSwing(base, 20, soRoll);
    assert.equal(after.lastOutcome, 'SO');
    assert.equal(after.outs, 1);
    assert.notEqual(currentBatter(after).cardId, first.cardId);
    assert.deepEqual(after.bases, { first: null, second: null, third: null });
});

test('queued dice must be fully consumed and never over-drawn', () => {
    const base = skipToPitch(startedGame());
    assert.throws(() => act(base, { type: 'ROLL_PITCH' }, []), /roll queue exhausted/);
    assert.throws(() => act(base, { type: 'ROLL_PITCH' }, [10, 10]), /never consumed/);
});
