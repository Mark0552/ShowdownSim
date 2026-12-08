/**
 * Scoring: runs, RBIs, the line score, how plays are scored in the box score
 * and how a resolved play hands over to the next batter, half-inning or the
 * end of the game.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, fieldingTeam } from './helpers.js';
import { plainGame, withRunners, playOutcome, batterAt, batterLine, pitcherLine, patchPlayer } from './atbat-fixtures.js';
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

// ---------------------------------------------------------------------------
// Sacrifice flies
// ---------------------------------------------------------------------------

/** Fly ball with the given runners on; returns the extra-base offer and who is who. */
function flyBall(runners, patch = {}) {
    let start = withRunners(plainGame(), runners);
    for (const [idx, change] of Object.entries(patch)) {
        start = patchPlayer(start, 'awayTeam', batterAt(start, Number(idx)).cardId, change);
    }
    const batter = batterAt(start, 0);
    const offer = playOutcome(start, 'FB');
    assert.equal(offer.phase, 'extra_base_offer');
    return { offer, batter, start };
}

test('a sacrifice fly is a plate appearance but not an at-bat', () => {
    const { offer, batter, start } = flyBall({ third: 5 });
    const runner = batterAt(start, 5);
    let state = act(offer, { type: 'SEND_RUNNERS', runnerIds: [runner.cardId] });
    state = act(state, { type: 'EXTRA_BASE_THROW', runnerId: runner.cardId }, [1]);
    assert.equal(state.score.away, 1);
    const line = batterLine(state, 'awayTeam', batter.cardId);
    assert.deepEqual(
        { pa: line.pa, ab: line.ab, sf: line.sf, rbi: line.rbi },
        { pa: 1, ab: 0, sf: 1, rbi: 1 },
    );
});

test('a fly ball stays an at-bat when the runner holds or is thrown out at home', () => {
    const { offer, batter, start } = flyBall({ third: 5 }, { 5: { speed: 8 } });
    const runner = batterAt(start, 5);

    const abAndSf = (state) => {
        const line = batterLine(state, 'awayTeam', batter.cardId);
        return { ab: line.ab, sf: line.sf || 0 };
    };

    const held = act(offer, { type: 'HOLD_RUNNERS' });
    assert.deepEqual(abAndSf(held), { ab: 1, sf: 0 });

    let out = act(offer, { type: 'SEND_RUNNERS', runnerIds: [runner.cardId] });
    out = act(out, { type: 'EXTRA_BASE_THROW', runnerId: runner.cardId }, [20]);
    assert.equal(out.pendingExtraBaseResult.safe, false);
    assert.equal(out.score.away, 0);
    assert.deepEqual(abAndSf(out), { ab: 1, sf: 0 });
});

test('it is still a sacrifice fly when the trailing runner is thrown out at 3rd', () => {
    const { offer, batter, start } = flyBall({ second: 5, third: 6 }, { 5: { speed: 8 } });
    const trail = batterAt(start, 5);
    const lead = batterAt(start, 6);
    let state = act(offer, { type: 'SEND_RUNNERS', runnerIds: [lead.cardId, trail.cardId] });
    state = act(state, { type: 'EXTRA_BASE_THROW', runnerId: trail.cardId }, [20]);
    assert.equal(state.pendingExtraBaseResult.safe, false);
    assert.equal(state.score.away, 1, "the lead runner's run counts");
    const line = batterLine(state, 'awayTeam', batter.cardId);
    assert.deepEqual({ ab: line.ab, sf: line.sf, rbi: line.rbi }, { ab: 0, sf: 1, rbi: 1 });
});

test('an intentional walk with the bases loaded in the bottom of the 9th ends the game', () => {
    const state = bottomOfNinth({ first: 5, second: 6, third: 7 });
    assert.equal(state.phase, 'defense_sub');
    const after = act(state, { type: 'INTENTIONAL_WALK' });
    assert.equal(after.isOver, true);
    assert.equal(after.score.home, 1);
    assert.equal(after.gameLog.at(-1), 'Walk-off intentional walk! Home team wins!');
});

test("a walk-off still credits the pitcher with the outs he got in the final inning", () => {
    // A reliever enters in the bottom of the 9th, strikes out two, then
    // gives up the game-ending home run.
    let state = bottomOfNinth();
    const reliever = fieldingTeam(state).bullpen.find(p => p.role === 'Reliever');
    if (state.phase === 'pre_atbat') state = act(state, { type: 'SKIP_SUB' });
    state = act(state, { type: 'PITCHING_CHANGE', bullpenCardId: reliever.cardId });
    state = playOutcome(state, 'SO');
    state = playOutcome(state, 'SO');
    state = playOutcome(state, 'HR');

    assert.equal(state.isOver, true);
    assert.equal(state.gameLog.at(-1), 'Walk-off! Home team wins!');
    const line = pitcherLine(state, 'awayTeam', reliever.cardId);
    assert.deepEqual({ ip: line.ip, r: line.r, bf: line.bf }, { ip: 2, r: 1, bf: 3 });
    assert.equal(state.awayTeam.outsRecordedByCurrentPitcher, 0);
});

test('a game that ends on the third out credits the final inning once', () => {
    // Top of the 9th, home team ahead: three outs end the game.
    const base = plainGame();
    let state = {
        ...base, inning: 9, score: { home: 1, away: 0 },
        homeTeam: { ...base.homeTeam, runsPerInning: [1, 0, 0, 0, 0, 0, 0, 0] },
        awayTeam: { ...base.awayTeam, runsPerInning: Array(9).fill(0) },
    };
    const pitcher = fieldingTeam(state).pitcher;
    for (let i = 0; i < 3; i++) state = playOutcome(state, 'SO');
    assert.equal(state.isOver, true);
    assert.equal(state.winnerId, state.homeTeam.userId);
    assert.equal(pitcherLine(state, 'homeTeam', pitcher.cardId).ip, 3);
});

test('a walk-off hit ends the game without offering extra bases', () => {
    const state = bottomOfNinth({ second: 5, third: 6 });
    const after = playOutcome(state, 'S');
    assert.equal(after.isOver, true);
    assert.equal(after.phase, 'game_over');
    assert.equal(after.score.home, 1);
    assert.equal(after.extraBaseEligible, null);
});
