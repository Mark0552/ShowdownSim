/**
 * Pre-pitch icons: SB (offense, pre-at-bat), RP and 20 (defense).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, refusalOf, skipToPitch, fieldingTeam, battingTeam } from './helpers.js';
import { plainGame, withRunners, batterAt, giveIcon, playOutcome, swingOutcome } from './atbat-fixtures.js';

const pitcherOf = (state) => fieldingTeam(state).pitcher;

/** Offense's pre-at-bat menu with the given runners on base. */
function preAtBat(runners, prepare) {
    let state = withRunners(plainGame(), runners);
    if (prepare) state = prepare(state);
    return { ...state, phase: 'pre_atbat', subPhaseStep: 'offense_first' };
}

/** Defense's pre-pitch menu in the given inning, optionally with runners on. */
function defenseSub({ inning = 7, runners = {}, pitcherIcons = [] } = {}) {
    let state = { ...withRunners(plainGame(), runners), inning };
    for (const icon of pitcherIcons) state = giveIcon(state, pitcherOf(state).cardId, icon);
    assert.equal(state.phase, 'defense_sub');
    return state;
}

// ---------------------------------------------------------------------------
// 20 icon
// ---------------------------------------------------------------------------

test('USE_ICON 20 is not a way to add control: the 20 icon goes through ROLL_PITCH', () => {
    let state = skipToPitch(defenseSub({ pitcherIcons: ['20'] }));
    const cardId = pitcherOf(state).cardId;
    for (let i = 0; i < 4; i++) {
        const after = act(state, { type: 'USE_ICON', cardId, icon: '20' });
        assert.equal(after, state);
    }
    assert.equal(state.controlModifier, 0);
});

test('the 20 icon adds 3 to one pitch and is gone for the next', () => {
    const start = skipToPitch(defenseSub({ pitcherIcons: ['20'] }));
    const control = pitcherOf(start).control;
    const first = act(start, { type: 'ROLL_PITCH', useIcon20: true }, [10]);
    assert.equal(first.lastPitchTotal, 10 + control + 3 - first.fatiguePenalty);
    assert.equal(first.lastPitchControlMod, 3);
    assert.equal(first.controlModifier, 0, 'the one-pitch bonus is never carried in controlModifier');
    assert.equal(first.icon20UsedThisInning, true);

    // Same half-inning, next batter: the icon cannot be used again, and an
    // ordinary pitch carries no bonus.
    const next = skipToPitch(swingOutcome(first, 'SO'));
    assert.equal(act(next, { type: 'ROLL_PITCH', useIcon20: true }), next);
    const second = act(next, { type: 'ROLL_PITCH' }, [10]);
    assert.equal(second.lastPitchTotal, 10 + control - second.fatiguePenalty);
    assert.equal(second.lastPitchControlMod, 0);
});

test('a pitch that asks for a 20 icon it cannot have is refused, not thrown without it', () => {
    // The sender chose this pitch counting on +3; rolling it anyway would
    // spend his pitch on a different bet.
    const spent = skipToPitch({ ...defenseSub({ pitcherIcons: ['20'] }), icon20UsedThisInning: true });
    const without = skipToPitch(defenseSub());
    for (const state of [spent, without]) {
        const pitch = { type: 'ROLL_PITCH', useIcon20: true };
        assert.equal(act(state, pitch), state, 'no die is rolled');
        assert.match(refusalOf(state, pitch), /20 icon/);
        assert.equal(act(state, { type: 'ROLL_PITCH' }, [10]).phase, 'swing');
    }
    // Straight from the defense's menu as well.
    const menu = defenseSub();
    assert.equal(act(menu, { type: 'ROLL_PITCH', useIcon20: true }), menu);
});

test('an RP bonus lasts the inning even after a 20 icon was used earlier in it', () => {
    // 7th inning: the starter spends his 20 icon on the first batter.
    let state = skipToPitch(defenseSub({ pitcherIcons: ['20'] }));
    state = act(state, { type: 'ROLL_PITCH', useIcon20: true }, [10]);
    state = swingOutcome(state, 'SO');

    // A closer with the RP icon relieves him mid-inning and activates it.
    const closer = fieldingTeam(state).bullpen.find(p => p.role === 'Closer');
    state = giveIcon(state, closer.cardId, 'RP');
    state = act(state, { type: 'SKIP_SUB' });                 // offense passes
    state = act(state, { type: 'PITCHING_CHANGE', bullpenCardId: closer.cardId });
    assert.equal(pitcherOf(state).cardId, closer.cardId);
    state = act(state, { type: 'SKIP_SUB' });                 // offense passes again
    state = act(state, { type: 'USE_ICON', cardId: closer.cardId, icon: 'RP' });
    assert.equal(state.phase, 'pitch');

    const first = act(state, { type: 'ROLL_PITCH' }, [10]);
    assert.equal(first.lastPitchTotal, 10 + closer.control + 3);
    assert.equal(first.controlModifier, 3);

    const second = act(skipToPitch(swingOutcome(first, 'SO')), { type: 'ROLL_PITCH' }, [10]);
    assert.equal(second.lastPitchTotal, 10 + closer.control + 3, 'RP still applies to the next batter');
    assert.equal(second.controlModifier, 3);
});

test('the 20 icon and an active RP bonus add up for that one pitch only', () => {
    let state = skipToPitch(defenseSub({ pitcherIcons: ['20', 'RP'] }));
    const cardId = pitcherOf(state).cardId;
    const control = pitcherOf(state).control;
    state = act(state, { type: 'USE_ICON', cardId, icon: 'RP' });
    const both = act(state, { type: 'ROLL_PITCH', useIcon20: true }, [10]);
    assert.equal(both.lastPitchTotal, 10 + control + 6 - both.fatiguePenalty);
    assert.equal(both.controlModifier, 3);
});

// ---------------------------------------------------------------------------
// RP icon
// ---------------------------------------------------------------------------

test('RP is ignored when the pitcher does not have the icon', () => {
    const state = defenseSub();
    const after = act(state, { type: 'USE_ICON', cardId: pitcherOf(state).cardId, icon: 'RP' });
    assert.equal(after, state);
});

test('RP must name the current pitcher and cannot be stacked with other card ids', () => {
    const state = skipToPitch(defenseSub({ pitcherIcons: ['RP'] }));
    for (const cardId of ['bogus-1', 'bogus-2', fieldingTeam(state).lineup[0].cardId, undefined]) {
        assert.equal(act(state, { type: 'USE_ICON', cardId, icon: 'RP' }), state);
    }
    const used = act(state, { type: 'USE_ICON', cardId: pitcherOf(state).cardId, icon: 'RP' });
    assert.equal(used.controlModifier, 3);
    assert.equal(used.rpActivePitcherId, pitcherOf(state).cardId);
    const again = act(used, { type: 'USE_ICON', cardId: pitcherOf(state).cardId, icon: 'RP' });
    assert.equal(again, used, 'RP is once per pitcher per game');
});

test('RP is not available before the 7th inning', () => {
    const state = defenseSub({ inning: 6, pitcherIcons: ['RP'] });
    assert.equal(act(state, { type: 'USE_ICON', cardId: pitcherOf(state).cardId, icon: 'RP' }), state);
});

test("the offense cannot trigger the defense's RP icon on its own turn", () => {
    const base = defenseSub({ pitcherIcons: ['RP'] });
    const state = { ...base, phase: 'pre_atbat', subPhaseStep: 'offense_first' };
    assert.equal(act(state, { type: 'USE_ICON', cardId: pitcherOf(state).cardId, icon: 'RP' }), state);
});

test('RP from the pre-pitch menu still gives the offense its bunt decision', () => {
    const state = defenseSub({ runners: { first: 5 }, pitcherIcons: ['RP'] });
    const cardId = pitcherOf(state).cardId;
    const viaSkip = act(state, { type: 'SKIP_SUB' });
    assert.equal(viaSkip.phase, 'bunt_decision');

    const viaRp = act(state, { type: 'USE_ICON', cardId, icon: 'RP' });
    assert.equal(viaRp.phase, 'bunt_decision');
    assert.equal(viaRp.controlModifier, 3);

    // The bonus is still there for the pitch once the offense declines to bunt.
    const pitch = act(act(viaRp, { type: 'SKIP_BUNT' }), { type: 'ROLL_PITCH' }, [10]);
    assert.equal(pitch.lastPitchTotal, 10 + pitcherOf(state).control + 3 - pitch.fatiguePenalty);
});

test('RP goes straight to the pitch when no bunt is possible, and stays there if already pitching', () => {
    const state = defenseSub({ pitcherIcons: ['RP'] });
    const cardId = pitcherOf(state).cardId;
    assert.equal(act(state, { type: 'USE_ICON', cardId, icon: 'RP' }).phase, 'pitch');

    const pitching = skipToPitch(defenseSub({ runners: { first: 5 }, pitcherIcons: ['RP'] }));
    assert.equal(act(pitching, { type: 'USE_ICON', cardId, icon: 'RP' }).phase, 'pitch');
});

// ---------------------------------------------------------------------------
// SB icon
// ---------------------------------------------------------------------------

test('SB is ignored for a runner who does not have the icon', () => {
    const state = preAtBat({ first: 5 });
    const runner = batterAt(state, 5);
    assert.equal(act(state, { type: 'USE_ICON', cardId: runner.cardId, icon: 'SB' }), state);
});

test('SB moves the named runner up one base and spends his icon', () => {
    const state = preAtBat({ first: 5 }, (s) => giveIcon(s, batterAt(s, 5).cardId, 'SB'));
    const runner = batterAt(state, 5);
    const after = act(state, { type: 'USE_ICON', cardId: runner.cardId, icon: 'SB' });
    assert.deepEqual(after.bases, { first: null, second: runner.cardId, third: null });
    assert.equal(battingTeam(after).iconUsage[runner.cardId].SB, 1);
    assert.equal(battingTeam(after).batterStats[runner.cardId].sb, 1);
});

test('SB is ignored when the named card is not a runner who can advance', () => {
    // Runner 6 holds the icon but is not on base; runner 5 is on base without it.
    const notOnBase = preAtBat({ first: 5 }, (s) => giveIcon(s, batterAt(s, 6).cardId, 'SB'));
    assert.equal(act(notOnBase, { type: 'USE_ICON', cardId: batterAt(notOnBase, 6).cardId, icon: 'SB' }), notOnBase);

    // The base ahead is occupied.
    const blocked = preAtBat({ first: 5, second: 6 }, (s) => giveIcon(s, batterAt(s, 5).cardId, 'SB'));
    assert.equal(act(blocked, { type: 'USE_ICON', cardId: batterAt(blocked, 5).cardId, icon: 'SB' }), blocked);

    // An unknown card id never falls back to some other SB runner.
    const other = preAtBat({ first: 5 }, (s) => giveIcon(s, batterAt(s, 5).cardId, 'SB'));
    assert.equal(act(other, { type: 'USE_ICON', cardId: 'bogus', icon: 'SB' }), other);
});

test('a spent SB icon cannot be used again', () => {
    const state = preAtBat({ first: 5 }, (s) => giveIcon(s, batterAt(s, 5).cardId, 'SB'));
    const runner = batterAt(state, 5);
    const once = act(state, { type: 'USE_ICON', cardId: runner.cardId, icon: 'SB' });
    const later = { ...once, phase: 'pre_atbat', subPhaseStep: 'offense_first', stealUsedThisPreAtBat: false, runnersAlreadyStole: [] };
    assert.equal(act(later, { type: 'USE_ICON', cardId: runner.cardId, icon: 'SB' }), later);
});

test("the defense cannot burn the offense's SB icon on its own turn", () => {
    const pre = preAtBat({ first: 5 }, (s) => giveIcon(s, batterAt(s, 5).cardId, 'SB'));
    const runner = batterAt(pre, 5);
    for (const phase of ['defense_sub', 'pitch']) {
        const state = { ...pre, phase };
        assert.equal(act(state, { type: 'USE_ICON', cardId: runner.cardId, icon: 'SB' }), state, phase);
    }
});

test('SB respects the steal caps: one steal per pre-at-bat, one per trip to the bases', () => {
    const pre = preAtBat({ first: 5 }, (s) => giveIcon(s, batterAt(s, 5).cardId, 'SB'));
    const runner = batterAt(pre, 5);
    const usedThisAtBat = { ...pre, stealUsedThisPreAtBat: true };
    assert.equal(act(usedThisAtBat, { type: 'USE_ICON', cardId: runner.cardId, icon: 'SB' }), usedThisAtBat);
    const alreadyStole = { ...pre, runnersAlreadyStole: [runner.cardId] };
    assert.equal(act(alreadyStole, { type: 'USE_ICON', cardId: runner.cardId, icon: 'SB' }), alreadyStole);
});

test("an SB-icon steal counts as the runner's one steal for this trip to the bases", () => {
    const pre = preAtBat({ first: 5 }, (s) => giveIcon(s, batterAt(s, 5).cardId, 'SB'));
    const runner = batterAt(pre, 5);
    const stole = act(pre, { type: 'USE_ICON', cardId: runner.cardId, icon: 'SB' });
    assert.equal(stole.stealUsedThisPreAtBat, true);
    assert.deepEqual(stole.runnersAlreadyStole, [runner.cardId]);

    // Next batter: he is on 2nd with 3rd open, but may not steal again.
    const next = playOutcome(stole, 'SO');
    assert.equal(next.bases.second, runner.cardId);
    assert.deepEqual(next.runnersAlreadyStole, [runner.cardId]);
    assert.equal(next.phase, 'defense_sub', 'no steal is offered, so the offense has nothing to do');
    const forced = { ...next, phase: 'pre_atbat', subPhaseStep: 'offense_first' };
    assert.equal(act(forced, { type: 'STEAL', runnerId: runner.cardId }), forced);
});

test('after an SB-icon steal the offense keeps its remaining pre-at-bat options', () => {
    const early = preAtBat({ first: 5 }, (s) => giveIcon(s, batterAt(s, 5).cardId, 'SB'));
    const runner = batterAt(early, 5);
    // 1st inning: the bench cannot enter yet, so nothing is left to decide.
    assert.equal(act(early, { type: 'USE_ICON', cardId: runner.cardId, icon: 'SB' }).phase, 'defense_sub');
    // 7th inning: a pinch hitter is still available.
    const late = { ...early, inning: 7 };
    assert.equal(act(late, { type: 'USE_ICON', cardId: runner.cardId, icon: 'SB' }).phase, 'pre_atbat');
});
