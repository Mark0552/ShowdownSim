/**
 * Which pitcher is charged with a run: the one who was pitching when the
 * runner reached base, tracked in state.runnerResponsiblePitcher
 * ({ [runnerCardId]: pitcherCardId } for the runners currently on base).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, skipToPitch, fieldingTeam } from './helpers.js';
import {
    plainGame, withRunners, playOutcome, batterAt, patchBatter, patchPlayer, pitcherLine,
} from './atbat-fixtures.js';

/** A game late enough (7th) that the starter may be relieved. */
const lateGame = () => ({ ...plainGame(), inning: 7 });

/** Bring in the first reliever; returns the state and both pitchers. */
function relieve(state) {
    const starter = fieldingTeam(state).pitcher;
    const reliever = fieldingTeam(state).bullpen.find(p => p.role === 'Reliever');
    if (state.phase === 'pre_atbat') state = act(state, { type: 'SKIP_SUB' });
    state = act(state, { type: 'PITCHING_CHANGE', bullpenCardId: reliever.cardId });
    assert.equal(fieldingTeam(state).pitcher.cardId, reliever.cardId);
    return { state, starter, reliever };
}

const runsCharged = (state, pitcher) => pitcherLine(state, 'homeTeam', pitcher.cardId).r || 0;

test('a batter who reaches base is the responsibility of the pitcher who faced him', () => {
    const start = lateGame();
    const starter = fieldingTeam(start).pitcher;
    const walked = batterAt(start, 0);
    const state = playOutcome(start, 'W');
    assert.deepEqual(state.runnerResponsiblePitcher, { [walked.cardId]: starter.cardId });
});

test('an inherited runner who scores is charged to the pitcher who put him on', () => {
    // The starter walks the leadoff man and is relieved; the reliever gives up a triple.
    const walked = batterAt(lateGame(), 0);
    const { state: relieved, starter, reliever } = relieve(playOutcome(lateGame(), 'W'));
    const tripler = batterAt(relieved, 1);
    const after = playOutcome(relieved, 'TR');

    assert.equal(after.score.away, 1);
    assert.equal(runsCharged(after, starter), 1);
    assert.equal(runsCharged(after, reliever), 0);
    assert.deepEqual(after.runnerResponsiblePitcher, { [tripler.cardId]: reliever.cardId },
        'the scorer is dropped and the new runner belongs to the reliever');
    assert.equal(after.awayTeam.batterStats[walked.cardId].r, 1);

    // The reliever's own runner scoring is his run.
    const next = playOutcome(after, 'S');
    assert.equal(runsCharged(next, starter), 1);
    assert.equal(runsCharged(next, reliever), 1);
});

test('a reliever is not fatigued by the runners he inherited', () => {
    // Bases loaded by the starter; the reliever (good for one inning) allows a bases-clearing triple.
    let start = lateGame();
    for (let i = 0; i < 3; i++) start = playOutcome(start, 'W');
    const { state: relieved, starter, reliever } = relieve(start);
    const onePitchInning = patchPlayer(relieved, 'homeTeam', reliever.cardId, { ip: 1 });
    const after = playOutcome(onePitchInning, 'TR');

    assert.equal(after.score.away, 3);
    assert.equal(runsCharged(after, starter), 3);
    assert.equal(runsCharged(after, reliever), 0);
    const pitch = act(skipToPitch(after), { type: 'ROLL_PITCH' }, [10]);
    assert.equal(pitch.fatiguePenalty, 0, 'three inherited runs do not cost him an inning of effective IP');
});

test('on a home run the batter is charged to the current pitcher, the runners to theirs', () => {
    const { state: relieved, starter, reliever } = relieve(playOutcome(playOutcome(lateGame(), 'W'), 'W'));
    const after = playOutcome(relieved, 'HR');
    assert.equal(after.score.away, 3);
    assert.equal(runsCharged(after, starter), 2);
    assert.equal(runsCharged(after, reliever), 1);
    assert.deepEqual(after.runnerResponsiblePitcher, {});
});

test('a run that scores on an extra-base throw is charged to the responsible pitcher', () => {
    // Starter allows a double; reliever allows a single, and the runner is sent home.
    const doubler = batterAt(lateGame(), 0);
    const { state: relieved, starter, reliever } = relieve(playOutcome(lateGame(), 'DB'));
    const singler = batterAt(relieved, 1);
    const offer = playOutcome(relieved, 'S');
    assert.equal(offer.phase, 'extra_base_offer');
    assert.deepEqual(offer.runnerResponsiblePitcher, { [doubler.cardId]: starter.cardId, [singler.cardId]: reliever.cardId });

    let state = act(offer, { type: 'SEND_RUNNERS', runnerIds: [doubler.cardId] });
    state = act(state, { type: 'EXTRA_BASE_THROW', runnerId: doubler.cardId }, [1]);
    assert.equal(state.score.away, 1);
    assert.equal(runsCharged(state, starter), 1);
    assert.equal(runsCharged(state, reliever), 0);
    assert.deepEqual(state.runnerResponsiblePitcher, { [singler.cardId]: reliever.cardId });
});

test('a runner who is put out is dropped, and a batter safe on the play is added', () => {
    // Starter's runner on 1st; reliever gets a ground ball, the lead runner is forced, the batter beats the relay.
    const walked = batterAt(lateGame(), 0);
    const { state: relieved, reliever } = relieve(playOutcome(lateGame(), 'W'));
    const fast = patchBatter(relieved, { speed: 28 });
    const batter = batterAt(fast, 1);
    const gb = playOutcome(fast, 'GB');
    const after = act(gb, { type: 'GB_DECISION', choice: 'dp' }, [1]);
    assert.equal(after.bases.first, batter.cardId);
    assert.deepEqual(after.runnerResponsiblePitcher, { [batter.cardId]: reliever.cardId });
    assert.ok(!(walked.cardId in after.runnerResponsiblePitcher));
});

test('an intentionally walked batter belongs to the pitcher who walked him, and a forced-in run to its own pitcher', () => {
    let start = lateGame();
    for (let i = 0; i < 3; i++) start = playOutcome(start, 'W');
    const { state: relieved, starter, reliever } = relieve(start);
    const batter = batterAt(relieved, 3);
    const defense = relieved.phase === 'pre_atbat' ? act(relieved, { type: 'SKIP_SUB' }) : relieved;
    const after = act(defense, { type: 'INTENTIONAL_WALK' });
    assert.equal(after.score.away, 1);
    assert.equal(runsCharged(after, starter), 1);
    assert.equal(runsCharged(after, reliever), 0);
    assert.equal(after.runnerResponsiblePitcher[batter.cardId], reliever.cardId);
    assert.equal(Object.keys(after.runnerResponsiblePitcher).length, 3);
});

test('a runner with no recorded pitcher is charged to the pitcher on the mound', () => {
    // e.g. a game restored from before the map existed.
    const start = { ...withRunners(lateGame(), { third: 5 }), runnerResponsiblePitcher: undefined };
    const pitcher = fieldingTeam(start).pitcher;
    const after = playOutcome(start, 'S');
    assert.equal(after.score.away, 1);
    assert.equal(runsCharged(after, pitcher), 1);
});

test('the map is emptied when the half-inning ends', () => {
    let state = playOutcome(lateGame(), 'W');
    assert.equal(Object.keys(state.runnerResponsiblePitcher).length, 1);
    for (let i = 0; i < 3; i++) state = playOutcome(state, 'SO');
    assert.equal(state.halfInning, 'bottom');
    assert.deepEqual(state.runnerResponsiblePitcher, {});
});

test('a sacrifice bunt keeps each runner with his pitcher', () => {
    const walked = batterAt(lateGame(), 0);
    const { state: relieved, starter } = relieve(playOutcome(lateGame(), 'W'));
    let state = relieved.phase === 'pre_atbat' ? act(relieved, { type: 'SKIP_SUB' }) : relieved;
    state = act(state, { type: 'SKIP_SUB' });
    assert.equal(state.phase, 'bunt_decision');
    state = act(state, { type: 'SAC_BUNT' }, [20]);
    assert.equal(state.bases.second, walked.cardId);
    assert.deepEqual(state.runnerResponsiblePitcher, { [walked.cardId]: starter.cardId });
});

// ---------------------------------------------------------------------------
// The losing pitcher follows the go-ahead run
// ---------------------------------------------------------------------------

test('the loss goes to the pitcher charged with the go-ahead run, not the one on the mound', () => {
    // Tie game. The starter walks the leadoff man and is relieved; the
    // reliever gives up a triple that scores him.
    const { state: relieved, starter, reliever } = relieve(playOutcome(lateGame(), 'W'));
    const after = playOutcome(relieved, 'TR');

    assert.deepEqual(after.score, { home: 0, away: 1 });
    assert.equal(runsCharged(after, starter), 1);
    assert.equal(runsCharged(after, reliever), 0);
    assert.equal(after.wlTracker.homeLP, starter.cardId, 'the loss goes with the run');
    assert.equal(after.wlTracker.awayWP, after.awayTeam.pitcher.cardId, 'the win stays with the pitcher of record');
});

test('when several runs score, the go-ahead run is the first one past the tie', () => {
    // Home leads 1-0. The starter walks one, the reliever allows a two-run
    // home run: the walked runner ties it, the batter (the reliever's own)
    // puts the visitors ahead.
    const behind = { ...lateGame(), score: { home: 1, away: 0 } };
    const { state: relieved, starter, reliever } = relieve(playOutcome(behind, 'W'));
    const after = playOutcome(relieved, 'HR');

    assert.deepEqual(after.score, { home: 1, away: 2 });
    assert.equal(runsCharged(after, starter), 1);
    assert.equal(runsCharged(after, reliever), 1);
    assert.equal(after.wlTracker.homeLP, reliever.cardId);
});

test("with the bases loaded by the starter, a grand slam's go-ahead run is the starter's", () => {
    let start = lateGame();
    for (let i = 0; i < 3; i++) start = playOutcome(start, 'W');
    const { state: relieved, starter } = relieve(start);
    const after = playOutcome(relieved, 'HR');

    assert.equal(after.score.away, 4);
    assert.equal(after.wlTracker.homeLP, starter.cardId);
});

test('a pinch runner for an inherited runner carries the loss back to the pitcher who put him on', () => {
    // The starter walks the leadoff man and is relieved; the walked man is
    // pinch-run for, and the pinch runner scores the go-ahead run.
    const { state: relieved, starter, reliever } = relieve(playOutcome(lateGame(), 'W'));
    const runner = relieved.bases.first;
    const pinchRunner = relieved.awayTeam.bench[0];
    let state = { ...relieved, phase: 'pre_atbat', subPhaseStep: 'offense_first' };
    state = act(state, { type: 'PINCH_RUN', base: 'first', benchCardId: pinchRunner.cardId });
    assert.equal(state.bases.first, pinchRunner.cardId);
    assert.ok(!(runner in state.runnerResponsiblePitcher));

    const after = playOutcome(state.phase === 'pre_atbat' ? act(state, { type: 'SKIP_SUB' }) : state, 'TR');
    assert.equal(after.score.away, 1);
    assert.equal(runsCharged(after, starter), 1);
    assert.equal(runsCharged(after, reliever), 0);
    assert.equal(after.wlTracker.homeLP, starter.cardId);
});

test('runs that only tie the game leave the pitchers of record alone', () => {
    // Home leads 2-0; the reliever allows a single that scores the
    // starter's runner from third. Still 2-1: nobody took the lead.
    const behind = withRunners({ ...lateGame(), score: { home: 2, away: 0 } }, { third: 5 });
    const { state: relieved } = relieve(behind);
    const after = playOutcome(relieved, 'S');

    assert.deepEqual(after.score, { home: 2, away: 1 });
    assert.deepEqual(after.wlTracker, relieved.wlTracker);
});
