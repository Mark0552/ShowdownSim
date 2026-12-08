/**
 * Steals: who ends up where on a double steal, the batting order when a
 * caught stealing ends the inning, the roll contract and the Gold Glove.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, battingTeam, fieldingTeam, currentBatter } from './helpers.js';
import { giveIcon, patchPlayer, playOutcome, batterAt, sideKeys } from './atbat-fixtures.js';
import { stealScene, catcherOf } from './support-fixtures.js';

/** Lead runner on 2nd goes, trailing runner on 1st goes too: defense to throw. */
function doubleSteal(scene) {
    const lead = scene.bases.second;
    let state = act(scene, { type: 'STEAL', runnerId: lead });
    assert.equal(state.phase, 'steal_trailing_decision');
    state = act(state, { type: 'STEAL_TRAILING_DECISION', attempt: true });
    assert.equal(state.phase, 'steal_resolve');
    return state;
}

// ---------------------------------------------------------------------------
// Double steals
// ---------------------------------------------------------------------------

test('double steal, throw to 2nd, trailing runner safe: both runners advance', () => {
    const scene = stealScene({ second: 3, first: 4 }, { speeds: { first: 30, second: 30 } });
    const lead = scene.bases.second;
    const trailing = scene.bases.first;
    const after = act(doubleSteal(scene), { type: 'STEAL_G_DECISION', targetRunnerId: trailing }, [1]);

    assert.deepEqual(after.bases, { first: null, second: trailing, third: lead });
    assert.equal(after.outs, 0);
    assert.equal(after.awayTeam.batterStats[lead].sb, 1);
    assert.equal(after.awayTeam.batterStats[trailing].sb, 1);
});

test('double steal, throw to 2nd, trailing runner out: the lead runner still takes 3rd', () => {
    const scene = stealScene({ second: 3, first: 4 }, { speeds: { first: 1, second: 30 } });
    const lead = scene.bases.second;
    const trailing = scene.bases.first;
    const after = act(doubleSteal(scene), { type: 'STEAL_G_DECISION', targetRunnerId: trailing }, [20]);

    assert.deepEqual(after.bases, { first: null, second: null, third: lead });
    assert.equal(after.outs, 1);
    assert.equal(after.awayTeam.batterStats[trailing].cs, 1);
    assert.equal(after.awayTeam.batterStats[lead].sb, 1);
});

test('double steal, throw to 3rd, lead runner out: the trailing runner takes 2nd', () => {
    const scene = stealScene({ second: 3, first: 4 }, { speeds: { first: 30, second: 1 } });
    const lead = scene.bases.second;
    const trailing = scene.bases.first;
    const after = act(doubleSteal(scene), { type: 'STEAL_G_DECISION', targetRunnerId: lead }, [20]);

    assert.deepEqual(after.bases, { first: null, second: trailing, third: null });
    assert.equal(after.outs, 1);
    assert.equal(after.awayTeam.batterStats[lead].cs, 1);
    assert.equal(after.awayTeam.batterStats[trailing].sb, 1);
});

test('trailing runner uses his SB icon while the lead runner steals and is safe', () => {
    let scene = stealScene({ second: 3, first: 4 }, { speeds: { second: 30 } });
    const lead = scene.bases.second;
    const trailing = scene.bases.first;
    scene = giveIcon(scene, trailing, 'SB');

    let state = act(scene, { type: 'STEAL', runnerId: lead });
    state = act(state, { type: 'STEAL_TRAILING_DECISION', attempt: true });
    assert.equal(state.phase, 'steal_sb');
    state = act(state, { type: 'STEAL_SB_DECISION', useSB: true });
    assert.equal(state.phase, 'steal_resolve');
    const after = act(state, { type: 'STEAL_G_DECISION', targetRunnerId: lead }, [1]);

    assert.deepEqual(after.bases, { first: null, second: trailing, third: lead });
    assert.equal(after.outs, 0);
});

test('trailing runner uses his SB icon and the lead runner is thrown out: one out, one runner left', () => {
    let scene = stealScene({ second: 3, first: 4 }, { speeds: { second: 1 } });
    const lead = scene.bases.second;
    const trailing = scene.bases.first;
    scene = giveIcon(scene, trailing, 'SB');

    let state = act(scene, { type: 'STEAL', runnerId: lead });
    state = act(state, { type: 'STEAL_TRAILING_DECISION', attempt: true });
    state = act(state, { type: 'STEAL_SB_DECISION', useSB: true });
    const after = act(state, { type: 'STEAL_G_DECISION', targetRunnerId: lead }, [20]);

    assert.deepEqual(after.bases, { first: null, second: trailing, third: null });
    assert.equal(after.outs, 1);
    assert.equal(after.awayTeam.iconUsage[trailing].SB, 1);
});

test('both runners use SB icons: no throw, both advance', () => {
    let scene = stealScene({ second: 3, first: 4 });
    const lead = scene.bases.second;
    const trailing = scene.bases.first;
    scene = giveIcon(giveIcon(scene, lead, 'SB'), trailing, 'SB');

    let state = act(scene, { type: 'STEAL', runnerId: lead });
    state = act(state, { type: 'STEAL_SB_DECISION', useSB: true });
    state = act(state, { type: 'STEAL_TRAILING_DECISION', attempt: true });
    const after = act(state, { type: 'STEAL_SB_DECISION', useSB: true });

    assert.deepEqual(after.bases, { first: null, second: trailing, third: lead });
    assert.equal(after.pendingStealResult, null, 'no throw, no result to show');
    assert.equal(after.pendingSteal, null);
});

test('the trailing runner may stay put', () => {
    const scene = stealScene({ second: 3, first: 4 }, { speeds: { second: 30 } });
    const lead = scene.bases.second;
    const trailing = scene.bases.first;
    let state = act(scene, { type: 'STEAL', runnerId: lead });
    state = act(state, { type: 'STEAL_TRAILING_DECISION', attempt: false });
    const after = act(state, { type: 'STEAL_G_DECISION', targetRunnerId: lead }, [1]);
    assert.deepEqual(after.bases, { first: trailing, second: null, third: lead });
});

test('a runner whose next base is occupied cannot steal', () => {
    const scene = stealScene({ second: 3, first: 4 });
    assert.equal(act(scene, { type: 'STEAL', runnerId: scene.bases.first }), scene);
    const loaded = stealScene({ third: 2, second: 3 });
    assert.equal(act(loaded, { type: 'STEAL', runnerId: loaded.bases.second }), loaded);
});

// ---------------------------------------------------------------------------
// Caught stealing for the third out
// ---------------------------------------------------------------------------

test('caught stealing for the third out: the batter at the plate leads off next time', () => {
    let scene = stealScene({ first: 1 }, { outs: 2, speeds: { first: 1 } });
    scene = { ...scene, awayTeam: { ...scene.awayTeam, currentBatterIndex: 5 } };
    const atPlate = currentBatter(scene);

    const state = act(scene, { type: 'STEAL', runnerId: scene.bases.first });
    const after = act(state, { type: 'STEAL_G_DECISION', targetRunnerId: scene.bases.first }, [20]);

    assert.equal(after.halfInning, 'bottom');
    assert.equal(after.outs, 0);
    assert.equal(after.awayTeam.currentBatterIndex, 5, 'he never finished his plate appearance');
    assert.equal(after.awayTeam.lineup[after.awayTeam.currentBatterIndex].cardId, atPlate.cardId);
    assert.equal(after.pendingStealResult.safe, false, 'the client still has the play that ended the inning');
});

test('caught stealing for the third out credits the pitcher with the out', () => {
    const scene = stealScene({ first: 1 }, { outs: 2, speeds: { first: 1 } });
    const pitcher = fieldingTeam(scene).pitcher;
    const state = act(scene, { type: 'STEAL', runnerId: scene.bases.first });
    const after = act(state, { type: 'STEAL_G_DECISION', targetRunnerId: scene.bases.first }, [20]);
    assert.equal(after.homeTeam.pitcherStats[pitcher.cardId].ip, 1);
});

// ---------------------------------------------------------------------------
// Steal caps (unchanged behaviour, kept under test)
// ---------------------------------------------------------------------------

test('one steal attempt per pre-at-bat and one per runner per trip', () => {
    const scene = stealScene({ first: 4 }, { speeds: { first: 30 } });
    const runner = scene.bases.first;
    let state = act(scene, { type: 'STEAL', runnerId: runner });
    state = act(state, { type: 'STEAL_G_DECISION', targetRunnerId: runner }, [1]);
    assert.equal(state.bases.second, runner);
    assert.equal(state.stealUsedThisPreAtBat, true);
    assert.ok(state.runnersAlreadyStole.includes(runner));
    assert.equal(battingTeam(state).batterStats[runner].sb, 1);
    // Nothing left for the offense to do: the defense is up.
    assert.equal(state.phase, 'defense_sub');
});
