/**
 * computeRunnerMovements: the list the client animates after each action.
 * Every case plays a real action and checks who is shown moving, and that
 * nobody is shown moving who did not.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, skipToPitch, battingTeam, currentBatter } from './helpers.js';
import { plainGame, withRunners, playOutcome, swingOutcome, patchBatter, patchPlayer, batterAt } from './atbat-fixtures.js';
import { stealScene, atPreAtBat, late } from './support-fixtures.js';
import { playGame, STEAL_STRICT } from './atbat-fuzz.js';
import { computeRunnerMovements } from '../engine/movements.js';

/** Movements reduced to what a test compares: who, from where, to where. */
const brief = (movements) => movements.map(m => {
    const out = { cardId: m.cardId, from: m.fromBase, to: m.toBase };
    if (m.toBase === 'out') out.at = m.outTarget;
    return out;
});

/** Apply an action and return the next state with the movements it produced. */
function play(prev, action, rolls = []) {
    const next = act(prev, action, rolls);
    return { next, moved: brief(computeRunnerMovements(prev, next)), raw: computeRunnerMovements(prev, next) };
}

/** The swing that ends the current at-bat with a chosen outcome. */
function swing(state, outcome) {
    const atSwing = act(skipToPitch(state), { type: 'ROLL_PITCH' }, [10]);
    const next = swingOutcome(atSwing, outcome);
    return { next, moved: brief(computeRunnerMovements(atSwing, next)), raw: computeRunnerMovements(atSwing, next) };
}

const withBatter = (state, idx) => ({ ...state, awayTeam: { ...state.awayTeam, currentBatterIndex: idx } });

// ---------------------------------------------------------------------------
// The batter of the play
// ---------------------------------------------------------------------------

test('a strikeout for the third out shows the batter who struck out', () => {
    const scene = withBatter({ ...plainGame(), outs: 2 }, 3);
    const batter = currentBatter(scene);
    const { next, moved } = swing(scene, 'SO');
    assert.equal(next.halfInning, 'bottom');
    assert.deepEqual(moved, [{ cardId: batter.cardId, from: 'home', to: 'out', at: 'home' }]);
});

test('a home run by the #9 hitter shows him circling the bases', () => {
    const scene = withBatter(plainGame(), 8);
    const batter = currentBatter(scene);
    const { next, moved, raw } = swing(scene, 'HR');
    assert.equal(next.awayTeam.currentBatterIndex, 0, 'the order wrapped');
    assert.deepEqual(moved, [{ cardId: batter.cardId, from: 'home', to: 'scored' }]);
    assert.equal(raw[0].segments, 4);
    assert.equal(raw[0].imagePath, batter.imagePath);
});

test('a fly ball with a tag-up pending shows the batter who hit it being put out', () => {
    const scene = withBatter(withRunners(plainGame(), { third: 1 }), 4);
    const batter = currentBatter(scene);
    const { next, moved } = swing(scene, 'FB');
    assert.equal(next.phase, 'extra_base_offer', 'the order has not moved on yet');
    assert.deepEqual(moved, [{ cardId: batter.cardId, from: 'home', to: 'out', at: 'first' }]);
});

test('an out in the middle of an inning shows the batter, not the man before him', () => {
    const scene = withBatter(plainGame(), 5);
    const batter = currentBatter(scene);
    const { moved } = swing(scene, 'PU');
    assert.deepEqual(moved, [{ cardId: batter.cardId, from: 'home', to: 'out', at: 'first' }]);
});

// ---------------------------------------------------------------------------
// Actions that are not a plate appearance
// ---------------------------------------------------------------------------

test('a pinch runner is a substitution, not a play: nothing moves', () => {
    const scene = atPreAtBat(late(withRunners(plainGame(), { first: 6 })));
    const sub = battingTeam(scene).bench[0];
    const { next, moved } = play(scene, { type: 'PINCH_RUN', base: 'first', benchCardId: sub.cardId });
    assert.equal(next.bases.first, sub.cardId);
    assert.deepEqual(moved, []);
});

test('a stolen base moves the runner and nobody else', () => {
    const scene = stealScene({ first: 4 }, { speeds: { first: 30 } });
    const runner = scene.bases.first;
    const atThrow = act(scene, { type: 'STEAL', runnerId: runner });
    const { moved } = play(atThrow, { type: 'STEAL_G_DECISION', targetRunnerId: runner }, [1]);
    assert.deepEqual(moved, [{ cardId: runner, from: 'first', to: 'second' }]);
});

test('a caught stealing shows the runner out at the next base and no batter', () => {
    const scene = stealScene({ first: 4 }, { speeds: { first: 1 } });
    const runner = scene.bases.first;
    const atThrow = act(scene, { type: 'STEAL', runnerId: runner });
    const { next, moved } = play(atThrow, { type: 'STEAL_G_DECISION', targetRunnerId: runner }, [20]);
    assert.equal(next.outs, 1);
    assert.deepEqual(moved, [{ cardId: runner, from: 'first', to: 'out', at: 'second' }]);
});

test('a caught stealing for the third out shows only the runner thrown out', () => {
    const scene = stealScene({ first: 4, third: 2 }, { outs: 2, speeds: { first: 1 } });
    const runner = scene.bases.first;
    const atThrow = act(scene, { type: 'STEAL', runnerId: runner });
    const { next, moved } = play(atThrow, { type: 'STEAL_G_DECISION', targetRunnerId: runner }, [20]);
    assert.equal(next.halfInning, 'bottom');
    assert.deepEqual(moved, [{ cardId: runner, from: 'first', to: 'out', at: 'second' }],
        'the runner left on 3rd is stranded, and the batter never batted');
});

test('a runner thrown out at home on a tag-up is the only one shown', () => {
    let scene = withRunners(plainGame(), { third: 1 });
    const runner = scene.bases.third;
    scene = patchPlayer(scene, 'awayTeam', runner, { speed: 1 });
    scene = playOutcome(scene, 'FB');
    scene = act(scene, { type: 'SEND_RUNNERS', runnerIds: [runner] });
    const { next, moved } = play(scene, { type: 'EXTRA_BASE_THROW', runnerId: runner }, [20]);
    assert.equal(next.outs, 2);
    assert.deepEqual(moved, [{ cardId: runner, from: 'third', to: 'out', at: 'scored' }],
        'the batter was already put out on the catch');
});

test('holding the runners after a hit moves nobody', () => {
    const scene = playOutcome(withRunners(plainGame(), { second: 5 }), 'S');
    assert.equal(scene.phase, 'extra_base_offer');
    const { moved } = play(scene, { type: 'HOLD_RUNNERS' });
    assert.deepEqual(moved, []);
});

// ---------------------------------------------------------------------------
// Runners left on base when the inning ends
// ---------------------------------------------------------------------------

test('runners stranded by a third-out strikeout are not shown being put out', () => {
    const scene = { ...withRunners(plainGame(), { first: 4, third: 2 }), outs: 2 };
    const batter = currentBatter(scene);
    const { next, moved } = swing(scene, 'SO');
    assert.equal(next.halfInning, 'bottom');
    assert.deepEqual(moved, [{ cardId: batter.cardId, from: 'home', to: 'out', at: 'home' }]);
});

test('an inning-ending double play shows the two outs and leaves the stranded runner alone', () => {
    let scene = { ...withRunners(plainGame(), { first: 4, third: 2 }), outs: 1 };
    scene = patchBatter(scene, { speed: 1 });
    const batter = currentBatter(scene);
    const forced = scene.bases.first;
    const gb = playOutcome(scene, 'GB');
    assert.equal(gb.phase, 'gb_decision');
    const { next, moved } = play(gb, { type: 'GB_DECISION', choice: 'dp' }, [20]);
    assert.equal(next.halfInning, 'bottom');
    assert.equal(next.score.away, 0, 'no run on an inning-ending double play');
    assert.deepEqual(moved, [
        { cardId: forced, from: 'first', to: 'out', at: 'second' },
        { cardId: batter.cardId, from: 'home', to: 'out', at: 'first' },
    ]);
});

test('a game-ending double play shows the two outs and not the runner left on 3rd', () => {
    // Bottom of the 9th, home a run behind: the third out ends the game, so
    // the half-inning never flips and the bases are not cleared.
    let scene = { ...plainGame(), inning: 9, halfInning: 'bottom', outs: 1, score: { home: 0, away: 1 } };
    scene = withRunners(scene, { first: 4, third: 2 });
    scene = patchBatter(scene, { speed: 1 });
    const batter = currentBatter(scene);
    const forced = scene.bases.first;
    const gb = playOutcome(scene, 'GB');
    assert.equal(gb.phase, 'gb_decision');
    const { next, moved } = play(gb, { type: 'GB_DECISION', choice: 'dp' }, [20]);
    assert.equal(next.isOver, true);
    assert.equal(next.score.home, 0, 'no run on a game-ending double play');
    assert.deepEqual(moved, [
        { cardId: forced, from: 'first', to: 'out', at: 'second' },
        { cardId: batter.cardId, from: 'home', to: 'out', at: 'first' },
    ]);
});

test('an inning-ending throw-out on the bases leaves the batter on 1st alone', () => {
    let scene = { ...withRunners(plainGame(), { second: 5 }), outs: 2 };
    const runner = scene.bases.second;
    scene = patchPlayer(scene, 'awayTeam', runner, { speed: 1 });
    scene = playOutcome(scene, 'S');
    assert.equal(scene.phase, 'extra_base_offer');
    scene = act(scene, { type: 'SEND_RUNNERS', runnerIds: [runner] });
    const { next, moved } = play(scene, { type: 'EXTRA_BASE_THROW', runnerId: runner }, [20]);
    assert.equal(next.halfInning, 'bottom');
    assert.deepEqual(moved, [{ cardId: runner, from: 'third', to: 'out', at: 'scored' }]);
});

// ---------------------------------------------------------------------------
// Ordinary plays
// ---------------------------------------------------------------------------

test('a walk with the bases loaded forces everyone up one base', () => {
    const scene = withRunners(plainGame(), { first: 4, second: 3, third: 2 });
    const [r1, r2, r3] = [scene.bases.first, scene.bases.second, scene.bases.third];
    const batter = currentBatter(scene);
    const { moved } = swing(scene, 'W');
    assert.deepEqual(moved, [
        { cardId: r3, from: 'third', to: 'scored' },
        { cardId: r2, from: 'second', to: 'third' },
        { cardId: r1, from: 'first', to: 'second' },
        { cardId: batter.cardId, from: 'home', to: 'first' },
    ]);
});

test('bases loaded, double play not turned: the runner from 3rd is the one who scores', () => {
    let scene = withRunners(plainGame(), { first: 4, second: 3, third: 2 });
    scene = patchBatter(scene, { speed: 30 });
    const [r1, r2, r3] = [scene.bases.first, scene.bases.second, scene.bases.third];
    const batter = currentBatter(scene);
    const gb = playOutcome(scene, 'GB');
    const { next, moved } = play(gb, { type: 'GB_DECISION', choice: 'dp' }, [1]);
    assert.equal(next.score.away, 1);
    assert.deepEqual(moved, [
        { cardId: r3, from: 'third', to: 'scored' },
        { cardId: r2, from: 'second', to: 'third' },
        { cardId: r1, from: 'first', to: 'out', at: 'second' },
        { cardId: batter.cardId, from: 'home', to: 'first' },
    ]);
});

test('a triple scores the runners lead first and puts the batter on 3rd', () => {
    const scene = withRunners(plainGame(), { first: 4, second: 3 });
    const [r1, r2] = [scene.bases.first, scene.bases.second];
    const batter = batterAt(scene, 0);
    const { moved, raw } = swing(scene, 'TR');
    assert.deepEqual(moved, [
        { cardId: r2, from: 'second', to: 'scored' },
        { cardId: r1, from: 'first', to: 'scored' },
        { cardId: batter.cardId, from: 'home', to: 'third' },
    ]);
    assert.deepEqual(raw.map(m => m.segments), [2, 3, 3]);
});

test('nothing moves when nothing happened on the bases', () => {
    const scene = plainGame();
    assert.deepEqual(computeRunnerMovements(scene, act(scene, { type: 'SKIP_SUB' })), []);
    assert.deepEqual(computeRunnerMovements(null, scene), []);
    assert.deepEqual(computeRunnerMovements(scene, null), []);
});

// ---------------------------------------------------------------------------
// Whole games
// ---------------------------------------------------------------------------

test('in random games the movements account for every run, every out and every base taken', () => {
    const GAMES = 60;
    let shown = 0;
    for (let seed = 1; seed <= GAMES; seed++) {
        playGame(seed, {
            ...STEAL_STRICT,
            onAction: (prev, action, next) => {
                const movements = computeRunnerMovements(prev, next);
                shown += movements.length;
                const where = `seed ${seed}, ${JSON.stringify(action)} in ${prev.phase} (${prev.halfInning} ${prev.inning}, ${prev.outs} out)`;
                const batKey = prev.halfInning === 'top' ? 'away' : 'home';
                const inningOver = prev.halfInning !== next.halfInning || next.outs >= 3;

                const ids = movements.map(m => m.cardId);
                assert.equal(new Set(ids).size, ids.length, `a card moves twice: ${where}`);

                const scored = movements.filter(m => m.toBase === 'scored').length;
                assert.equal(scored, next.score[batKey] - prev.score[batKey], `runs shown: ${where}`);

                const outs = movements.filter(m => m.toBase === 'out').length;
                assert.equal(outs, (inningOver ? 3 : next.outs) - prev.outs, `outs shown: ${where}`);

                const onBaseBefore = new Set([prev.bases.first, prev.bases.second, prev.bases.third]);
                for (const m of movements) {
                    if (m.fromBase === 'home') assert.ok(!onBaseBefore.has(m.cardId), `a runner is shown batting: ${where}`);
                    else assert.equal(prev.bases[m.fromBase], m.cardId, `wrong starting base: ${where}`);
                    if (!inningOver && ['first', 'second', 'third'].includes(m.toBase)) {
                        assert.equal(next.bases[m.toBase], m.cardId, `wrong destination: ${where}`);
                    }
                }
                // Everyone who is on a new base got there by a movement.
                if (!inningOver) {
                    for (const base of ['first', 'second', 'third']) {
                        const id = next.bases[base];
                        if (id && prev.bases[base] !== id) assert.ok(ids.includes(id), `${id} appeared on ${base}: ${where}`);
                    }
                }
            },
        });
    }
    assert.ok(shown > GAMES * 50, 'the games barely moved anyone');
});
