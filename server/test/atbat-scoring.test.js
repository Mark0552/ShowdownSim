/**
 * Scoring: runs, RBIs, the line score, how plays are scored in the box score
 * and how a resolved play hands over to the next batter, half-inning or the
 * end of the game.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, fieldingTeam } from './helpers.js';
import { plainGame, withRunners, playOutcome, batterAt, batterLine, pitcherLine } from './atbat-fixtures.js';
import { scoreRuns, finishPlay } from '../engine/phases/baserunning.js';

/** Bottom of the 9th, tie game, home team batting. */
function bottomOfNinth(runners = {}) {
    const base = plainGame();
    const state = {
        ...base, inning: 9, halfInning: 'bottom',
        homeTeam: { ...base.homeTeam, runsPerInning: Array(8).fill(0) },
        awayTeam: { ...base.awayTeam, runsPerInning: Array(9).fill(0) },
    };
    return withRunners(state, runners);
}

// ---------------------------------------------------------------------------
// scoreRuns / finishPlay
// ---------------------------------------------------------------------------

test('scoreRuns credits the run everywhere it is counted', () => {
    const state = withRunners(plainGame(), { third: 5 });
    const runner = batterAt(state, 5);
    const batter = batterAt(state, 0);
    const pitcher = fieldingTeam(state).pitcher;

    const after = scoreRuns(state, [runner.cardId], { batterId: batter.cardId });
    assert.deepEqual(after.score, { home: 0, away: 1 });
    assert.deepEqual(after.awayTeam.runsPerInning, [1]);
    assert.equal(batterLine(after, 'awayTeam', runner.cardId).r, 1);
    assert.equal(batterLine(after, 'awayTeam', batter.cardId).rbi, 1);
    assert.equal(pitcherLine(after, 'homeTeam', pitcher.cardId).r, 1);
    assert.equal(after.wlTracker.awayWP, after.awayTeam.pitcher.cardId, 'the go-ahead run sets the pitchers of record');
    assert.equal(after.wlTracker.homeLP, pitcher.cardId);
});

test('scoreRuns can score a run without an RBI', () => {
    const state = withRunners(plainGame(), { third: 5 });
    const batter = batterAt(state, 0);
    const after = scoreRuns(state, [batterAt(state, 5).cardId], { batterId: batter.cardId, rbi: false });
    assert.equal(after.score.away, 1);
    assert.equal(batterLine(after, 'awayTeam', batter.cardId).rbi || 0, 0);
});

test('with nobody scoring, scoreRuns still opens the line-score cell for the inning', () => {
    const state = bottomOfNinth();
    assert.equal(state.homeTeam.runsPerInning.length, 8);
    const after = scoreRuns(state, []);
    assert.deepEqual(after.homeTeam.runsPerInning, [0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(after.score, state.score);
});

test('finishPlay moves to the next batter, the next half-inning, or ends the game', () => {
    const state = plainGame();
    const next = finishPlay(state);
    assert.equal(next.awayTeam.currentBatterIndex, 1);
    assert.equal(next.halfInning, 'top');

    const flipped = finishPlay({ ...state, outs: 3 });
    assert.equal(flipped.halfInning, 'bottom');
    assert.equal(flipped.outs, 0);

    const walkOff = finishPlay({ ...bottomOfNinth(), score: { home: 1, away: 0 } });
    assert.equal(walkOff.isOver, true);
    assert.equal(walkOff.phase, 'game_over');
    assert.equal(walkOff.winnerId, walkOff.homeTeam.userId);
    assert.equal(walkOff.gameLog.at(-1), 'Walk-off! Home team wins!');
});

// ---------------------------------------------------------------------------
// Whole plays
// ---------------------------------------------------------------------------

test('a bases-loaded walk forces in a run with an RBI', () => {
    const start = withRunners(plainGame(), { first: 5, second: 6, third: 7 });
    const batter = batterAt(start, 0);
    const lead = batterAt(start, 7);
    const after = playOutcome(start, 'W');
    assert.equal(after.score.away, 1);
    assert.equal(batterLine(after, 'awayTeam', lead.cardId).r, 1);
    assert.equal(batterLine(after, 'awayTeam', batter.cardId).rbi, 1);
    assert.equal(batterLine(after, 'awayTeam', batter.cardId).bb, 1);
    assert.equal(batterLine(after, 'awayTeam', batter.cardId).ab, 0);
});

test('a grand slam scores four, all charged and credited', () => {
    const start = withRunners(plainGame(), { first: 5, second: 6, third: 7 });
    const batter = batterAt(start, 0);
    const pitcher = fieldingTeam(start).pitcher;
    const after = playOutcome(start, 'HR');
    assert.equal(after.score.away, 4);
    assert.equal(batterLine(after, 'awayTeam', batter.cardId).rbi, 4);
    assert.equal(batterLine(after, 'awayTeam', batter.cardId).r, 1);
    assert.equal(pitcherLine(after, 'homeTeam', pitcher.cardId).r, 4);
    assert.deepEqual(after.bases, { first: null, second: null, third: null });
    assert.ok(after.gameLog.includes('4-run homer!'));
});

test('an intentional walk with the bases loaded in the bottom of the 9th ends the game', () => {
    const state = bottomOfNinth({ first: 5, second: 6, third: 7 });
    assert.equal(state.phase, 'defense_sub');
    const after = act(state, { type: 'INTENTIONAL_WALK' });
    assert.equal(after.isOver, true);
    assert.equal(after.score.home, 1);
    assert.equal(after.gameLog.at(-1), 'Walk-off intentional walk! Home team wins!');
});

test('a walk-off hit ends the game without offering extra bases', () => {
    const state = bottomOfNinth({ second: 5, third: 6 });
    const after = playOutcome(state, 'S');
    assert.equal(after.isOver, true);
    assert.equal(after.phase, 'game_over');
    assert.equal(after.score.home, 1);
    assert.equal(after.extraBaseEligible, null);
});
