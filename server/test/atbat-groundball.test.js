/**
 * Ground-ball decisions: which choices the defense may make, who is out,
 * who scores and how the play is scored.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, fieldingTeam } from './helpers.js';
import { plainGame, withRunners, playOutcome, batterAt, giveIcon, patchBatter } from './atbat-fixtures.js';

/** A ground ball with the given runners on; returns the gb_decision state. */
function groundBall(runners, { outs = 0, prepare } = {}) {
    let start = { ...withRunners(plainGame(), runners), outs };
    if (prepare) start = prepare(start);
    const state = playOutcome(start, 'GB');
    assert.equal(state.phase, 'gb_decision');
    return state;
}

const fielderAt = (state, slot) => fieldingTeam(state).lineup.find(p => p.assignedPosition === slot);

test('a double play cannot be chosen without a runner on 1st', () => {
    const gb = groundBall({ second: 5 });
    assert.equal(gb.gbOptions.canDP, false);
    assert.equal(act(gb, { type: 'GB_DECISION', choice: 'dp' }), gb);
});

test('holding the runners cannot be chosen with the bases loaded', () => {
    const gb = groundBall({ first: 5, second: 6, third: 7 });
    assert.equal(act(gb, { type: 'GB_DECISION', choice: 'hold' }), gb);
});

test('force-home and let-advance are rejected when only 1st is occupied', () => {
    const gb = groundBall({ first: 5 });
    assert.equal(act(gb, { type: 'GB_DECISION', choice: 'force_home' }), gb);
    assert.equal(act(gb, { type: 'GB_DECISION', choice: 'advance' }), gb);
});

test('an unknown choice is ignored, including Object.prototype names', () => {
    const gb = groundBall({ first: 5 });
    for (const choice of ['bunt', 'constructor', '__proto__', undefined, 7]) {
        assert.equal(act(gb, { type: 'GB_DECISION', choice }), gb);
    }
});

test('each offered choice is still accepted', () => {
    const loaded = groundBall({ first: 5, second: 6, third: 7 });
    assert.equal(act(loaded, { type: 'GB_DECISION', choice: 'force_home' }).outs, 1);
    assert.equal(act(loaded, { type: 'GB_DECISION', choice: 'dp' }, [20]).outs, 2);

    const corners = groundBall({ first: 5, third: 7 });
    assert.notEqual(act(corners, { type: 'GB_DECISION', choice: 'hold' }, [20]), corners);

    const scoring = groundBall({ second: 6 });
    assert.equal(act(scoring, { type: 'GB_DECISION', choice: 'advance' }).outs, 1);
    assert.notEqual(act(scoring, { type: 'GB_DECISION', choice: 'hold' }, [20]), scoring);
});

test('a Gold Glove from an outfielder is rejected on a ground ball', () => {
    const gb = groundBall({ first: 5 }, {
        prepare: (s) => giveIcon(s, fielderAt(s, 'CF').cardId, 'G'),
    });
    const cf = fielderAt(gb, 'CF');
    assert.deepEqual(gb.gbOptions.gPlayers, []);
    assert.equal(act(gb, { type: 'GB_DECISION', choice: 'dp', goldGloveCardId: cf.cardId }), gb);
});

test('a Gold Glove is rejected on a choice that does not roll', () => {
    const gb = groundBall({ first: 5, second: 6, third: 7 }, {
        prepare: (s) => giveIcon(s, fielderAt(s, 'SS').cardId, 'G'),
    });
    const ss = fielderAt(gb, 'SS');
    assert.equal(gb.gbOptions.gPlayers.length, 1);
    assert.equal(act(gb, { type: 'GB_DECISION', choice: 'force_home', goldGloveCardId: ss.cardId }), gb);
});

test("an infielder's Gold Glove adds 10 to the double-play roll and is spent", () => {
    const gb = groundBall({ first: 5 }, {
        prepare: (s) => giveIcon(s, fielderAt(s, 'SS').cardId, 'G'),
    });
    const ss = fielderAt(gb, 'SS');
    const infield = fieldingTeam(gb).totalInfieldFielding;
    const after = act(gb, { type: 'GB_DECISION', choice: 'dp', goldGloveCardId: ss.cardId }, [1]);
    assert.equal(after.pendingDpResult.defenseTotal, 1 + infield + 10);
    assert.equal(after.pendingDpResult.goldGloveUsed, true);
    assert.equal(after.homeTeam.iconUsage[ss.cardId].G, 1);
});

test('a run that scores on a double play is not an RBI', () => {
    const gb = groundBall({ first: 5, third: 7 });
    const batter = batterAt(gb, 0);
    const lead = batterAt(gb, 7);
    const after = act(gb, { type: 'GB_DECISION', choice: 'dp' }, [20]);
    assert.equal(after.outs, 2);
    assert.equal(after.score.away, 1);
    assert.equal(after.awayTeam.batterStats[lead.cardId].r, 1);
    assert.equal(after.awayTeam.batterStats[batter.cardId].gidp, 1);
    assert.equal(after.awayTeam.batterStats[batter.cardId].rbi || 0, 0);
    assert.ok(after.gameLog.includes('Runner scores from 3rd'));
});

test('the batter gets the RBI when he beats the relay and the run scores', () => {
    const gb = groundBall({ first: 5, third: 7 }, { prepare: (s) => patchBatter(s, { speed: 28 }) });
    const batter = batterAt(gb, 0);
    const after = act(gb, { type: 'GB_DECISION', choice: 'dp' }, [1]);
    assert.equal(after.pendingDpResult.isDP, false);
    assert.equal(after.outs, 1);
    assert.equal(after.score.away, 1);
    assert.equal(after.bases.first, batter.cardId);
    assert.equal(after.awayTeam.batterStats[batter.cardId].rbi, 1);
    assert.equal(after.awayTeam.batterStats[batter.cardId].gidp || 0, 0);
});

test('no run is logged or counted when the double play ends the inning', () => {
    const gb = groundBall({ first: 5, third: 7 }, { outs: 1 });
    const before = gb.gameLog.length;
    const after = act(gb, { type: 'GB_DECISION', choice: 'dp' }, [20]);
    assert.equal(after.halfInning, 'bottom');
    assert.deepEqual(after.score, { home: 0, away: 0 });
    const added = after.gameLog.slice(before);
    assert.ok(added.some(line => line.startsWith('Double Play!')));
    assert.ok(!added.some(line => line.includes('scores')), `unexpected scoring line in ${JSON.stringify(added)}`);
});

test('a double play that ends the game leaves the other runners on their bases', () => {
    // Top of the 9th with the home team ahead: the third out is the last of
    // the game, so the final board keeps the bases as the play left them.
    const gb = groundBall({ first: 5, second: 6, third: 7 }, {
        outs: 1,
        prepare: (s) => ({ ...s, inning: 9, score: { home: 3, away: 0 } }),
    });
    const [onSecond, onThird] = [gb.bases.second, gb.bases.third];
    const after = act(gb, { type: 'GB_DECISION', choice: 'dp' }, [20]);
    assert.equal(after.isOver, true);
    assert.equal(after.outs, 3);
    assert.deepEqual(after.score, { home: 3, away: 0 });
    assert.deepEqual(after.bases, { first: null, second: onSecond, third: onThird });
});

test('a routine double play: runner out at 2nd, batter out at 1st', () => {
    const gb = groundBall({ first: 5 });
    const batter = batterAt(gb, 0);
    const after = act(gb, { type: 'GB_DECISION', choice: 'dp' }, [20]);
    assert.equal(after.outs, 2);
    assert.deepEqual(after.bases, { first: null, second: null, third: null });
    assert.equal(after.awayTeam.batterStats[batter.cardId].gidp, 1);
});
