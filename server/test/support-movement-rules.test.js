/**
 * computeRunnerMovements on hand-built pairs of states.
 *
 * support-movements.test.js plays real actions; this suite pins the rules
 * themselves, on pairs that carry nothing but what the rules read. The
 * client keeps its own copy of the function for a state that arrives without
 * a movement list (game/src/engine/movements.ts, tested on the same pairs),
 * so both must draw the same conclusion from the same two states.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeRunnerMovements } from '../engine/movements.js';

// Away bats in the top half with hitters a1..a9; home fields with h1..h9.
const hitter = (id) => ({ cardId: id, name: `Hitter ${id}`, imagePath: `/img/${id}.jpg`, type: 'hitter' });

function team(prefix, over = {}) {
    return {
        userId: `${prefix}-user`,
        lineup: Array.from({ length: 9 }, (_, i) => hitter(`${prefix}${i + 1}`)),
        pitcher: { ...hitter(`${prefix}P`), type: 'pitcher' },
        bullpen: [], bench: [], archivedPlayers: {},
        currentBatterIndex: 0,
        // Deliberately empty: the rules do not read the stat lines.
        batterStats: {}, pitcherStats: {},
        ...over,
    };
}

const emptyBases = { first: null, second: null, third: null };

function makeState(over = {}) {
    return {
        inning: 1, halfInning: 'top', outs: 0,
        bases: emptyBases,
        score: { home: 0, away: 0 },
        homeTeam: team('h'), awayTeam: team('a'),
        phase: 'swing', lastOutcome: null,
        pendingDpResult: null, pendingExtraBaseResult: null, pendingStealResult: null,
        ...over,
    };
}

/** Away team with batter number `n` (1-9) up. */
const awayAtBat = (n) => team('a', { currentBatterIndex: n - 1 });

/** Compact, order-preserving view of a movement list. */
const summarize = (before, after) => computeRunnerMovements(before, after).map(m =>
    `${m.cardId}:${m.fromBase}>${m.toBase}${m.toBase === 'out' ? `@${m.outTarget}` : ''}`);

const thrown = (runnerId, safe) => ({ runnerId, runnerName: `Hitter ${runnerId}`, roll: 15, defenseTotal: 18, runnerSpeed: 15, safe, goldGloveUsed: false });
const dpResult = (isDP, choice = 'dp') => ({ roll: 12, defenseTotal: 20, offenseSpeed: 15, isDP, goldGloveUsed: false, choice });

// ---------------------------------------------------------------------------
// (a) The batter is the old state's batter, and only an at-bat phase moves him
// ---------------------------------------------------------------------------

test('a third-out strikeout fades the batter who struck out, not the next hitter', () => {
    const before = makeState({ outs: 2, phase: 'swing', awayTeam: awayAtBat(5) });
    const after = makeState({ halfInning: 'bottom', outs: 0, phase: 'pre_atbat', lastOutcome: 'SO', awayTeam: awayAtBat(6) });
    assert.deepEqual(summarize(before, after), ['a5:home>out@home']);
});

test('when the order wraps, the #9 hitter is the one shown', () => {
    const before = makeState({ phase: 'swing', awayTeam: awayAtBat(9) });
    const out = makeState({ outs: 1, phase: 'pre_atbat', lastOutcome: 'FB', awayTeam: awayAtBat(1) });
    assert.deepEqual(summarize(before, out), ['a9:home>out@first']);

    const homer = makeState({ phase: 'pre_atbat', lastOutcome: 'HR', score: { home: 0, away: 1 }, awayTeam: awayAtBat(1) });
    assert.deepEqual(computeRunnerMovements(before, homer), [
        { cardId: 'a9', imagePath: '/img/a9.jpg', fromBase: 'home', toBase: 'scored', segments: 4 },
    ]);
});

test('a fly ball puts the batter out although the offer phase has not moved the order on', () => {
    const before = makeState({ phase: 'swing', bases: { ...emptyBases, third: 'a1' }, awayTeam: awayAtBat(3) });
    const flyOut = makeState({
        outs: 1, phase: 'extra_base_offer', lastOutcome: 'FB',
        bases: { ...emptyBases, third: 'a1' }, awayTeam: awayAtBat(3),
    });
    assert.deepEqual(summarize(before, flyOut), ['a3:home>out@first']);

    // Holding the runner then only moves the order on: nothing to animate.
    const held = makeState({
        outs: 1, phase: 'pre_atbat', lastOutcome: 'FB',
        bases: { ...emptyBases, third: 'a1' }, awayTeam: awayAtBat(4),
    });
    assert.deepEqual(summarize(flyOut, held), []);
});

for (const phase of ['swing', 'result_icons', 'gb_decision', 'bunt_decision']) {
    test(`an out recorded from the ${phase} phase is the batter's`, () => {
        const before = makeState({ phase, lastOutcome: 'GB', awayTeam: awayAtBat(2) });
        const after = makeState({ outs: 1, phase: 'pre_atbat', lastOutcome: 'GB', awayTeam: awayAtBat(3) });
        assert.deepEqual(summarize(before, after), ['a2:home>out@first']);
    });
}

test('a K-icon strikeout from the icon prompt fades the batter at the plate', () => {
    const before = makeState({ phase: 'result_icons', lastOutcome: 'S', awayTeam: awayAtBat(2) });
    const after = makeState({ outs: 1, phase: 'pre_atbat', lastOutcome: 'SO', awayTeam: awayAtBat(3) });
    assert.deepEqual(summarize(before, after), ['a2:home>out@home']);
});

for (const phase of ['pre_atbat', 'defense_sub', 'pitch', 'steal_sb', 'steal_trailing_decision', 'steal_resolve', 'extra_base_offer', 'extra_base', 'defense_setup']) {
    test(`an out or a run from the ${phase} phase never moves the batter`, () => {
        const before = makeState({ phase, awayTeam: awayAtBat(3) });
        const anOut = makeState({ outs: 1, phase: 'pre_atbat', awayTeam: awayAtBat(3) });
        assert.deepEqual(summarize(before, anOut), []);
        const aRun = makeState({ phase: 'pre_atbat', score: { home: 0, away: 1 }, awayTeam: awayAtBat(3) });
        assert.deepEqual(summarize(before, aRun), []);
    });
}

test('a caught stealing animates the runner and neither the batter nor the hitter before him', () => {
    const before = makeState({ outs: 1, phase: 'steal_resolve', bases: { ...emptyBases, first: 'a1' }, awayTeam: awayAtBat(3) });
    const after = makeState({ outs: 2, phase: 'pre_atbat', awayTeam: awayAtBat(3), pendingStealResult: thrown('a1', false) });
    assert.deepEqual(summarize(before, after), ['a1:first>out@second']);
});

test('a runner thrown out taking an extra base is the only one shown', () => {
    const before = makeState({
        outs: 1, phase: 'extra_base', lastOutcome: 'S',
        bases: { first: 'a3', second: null, third: 'a2' }, awayTeam: awayAtBat(3),
    });
    const after = makeState({
        outs: 2, phase: 'pre_atbat', lastOutcome: 'S',
        bases: { first: 'a3', second: null, third: null }, awayTeam: awayAtBat(4),
    });
    assert.deepEqual(summarize(before, after), ['a2:third>out@scored']);
});

// ---------------------------------------------------------------------------
// (b) A pinch runner is a swap, not a play
// ---------------------------------------------------------------------------

test('same base, different card, no out and no run: nothing moves', () => {
    const before = makeState({ phase: 'pre_atbat', bases: { ...emptyBases, first: 'a1' }, awayTeam: awayAtBat(2) });
    const swapped = team('a', { currentBatterIndex: 1 });
    swapped.lineup[0] = hitter('bench1');
    const after = makeState({ phase: 'pre_atbat', bases: { ...emptyBases, first: 'bench1' }, awayTeam: swapped });
    assert.deepEqual(summarize(before, after), []);
});

test('the swap is recognised from the bases alone, whatever the lineups say', () => {
    // The same lineup object on both sides: nothing but the base changed.
    const away = awayAtBat(2);
    const before = makeState({ phase: 'pre_atbat', bases: { ...emptyBases, second: 'a1' }, awayTeam: away });
    const after = makeState({ phase: 'pre_atbat', bases: { ...emptyBases, second: 'a7' }, awayTeam: away });
    assert.deepEqual(summarize(before, after), []);
});

test('a different card on the same base after an out or a run is a play', () => {
    // Fielder's choice: the runner from 1st is forced out, the batter takes 1st.
    const before = makeState({ phase: 'gb_decision', lastOutcome: 'GB', bases: { ...emptyBases, first: 'a1' }, awayTeam: awayAtBat(2) });
    const forced = makeState({
        outs: 1, phase: 'pre_atbat', lastOutcome: 'GB',
        bases: { ...emptyBases, first: 'a2' }, awayTeam: awayAtBat(3), pendingDpResult: dpResult(false),
    });
    assert.deepEqual(summarize(before, forced), ['a1:first>out@second', 'a2:home>first']);

    // Triple with a runner on 3rd: he scores and the batter takes his base.
    const onThird = makeState({ phase: 'swing', bases: { ...emptyBases, third: 'a1' }, awayTeam: awayAtBat(2) });
    const tripled = makeState({
        phase: 'pre_atbat', lastOutcome: 'TR', score: { home: 0, away: 1 },
        bases: { ...emptyBases, third: 'a2' }, awayTeam: awayAtBat(3),
    });
    assert.deepEqual(summarize(onThird, tripled), ['a1:third>scored', 'a2:home>third']);
});

// ---------------------------------------------------------------------------
// (c) Runners who vanish when the half-inning flips
// ---------------------------------------------------------------------------

test('runners left on base at the third out simply leave the field', () => {
    const before = makeState({ outs: 2, phase: 'swing', bases: { first: 'a3', second: 'a2', third: 'a1' }, awayTeam: awayAtBat(4) });
    const after = makeState({ halfInning: 'bottom', outs: 0, phase: 'pre_atbat', lastOutcome: 'SO', awayTeam: awayAtBat(5) });
    assert.deepEqual(summarize(before, after), ['a4:home>out@home']);
});

test('the runner caught stealing for the third out is shown, and only him', () => {
    const before = makeState({ outs: 2, phase: 'steal_resolve', bases: { first: 'a2', second: null, third: 'a1' }, awayTeam: awayAtBat(3) });
    const after = makeState({
        halfInning: 'bottom', outs: 0, phase: 'pre_atbat', awayTeam: awayAtBat(3),
        pendingStealResult: thrown('a2', false),
    });
    assert.deepEqual(summarize(before, after), ['a2:first>out@second']);
});

test('a steal result that says safe puts nobody out when the half flips', () => {
    const before = makeState({ outs: 2, phase: 'steal_resolve', bases: { first: 'a2', second: null, third: 'a1' }, awayTeam: awayAtBat(3) });
    const after = makeState({
        halfInning: 'bottom', outs: 0, phase: 'pre_atbat', awayTeam: awayAtBat(3),
        pendingStealResult: thrown('a2', true),
    });
    assert.deepEqual(summarize(before, after), []);
});

test('an inning-ending double play shows both outs and leaves the runner on 3rd alone', () => {
    const before = makeState({
        outs: 1, phase: 'gb_decision', lastOutcome: 'GB',
        bases: { first: 'a2', second: null, third: 'a1' }, awayTeam: awayAtBat(3),
    });
    const after = makeState({
        halfInning: 'bottom', outs: 0, phase: 'pre_atbat', lastOutcome: 'GB', awayTeam: awayAtBat(4),
        pendingDpResult: dpResult(true),
    });
    assert.deepEqual(summarize(before, after), ['a2:first>out@second', 'a3:home>out@first']);
});

test('a double-play result only counts for the action that left gb_decision', () => {
    // A strikeout ends the inning with a runner on 1st. A double-play result
    // on the new state describes some other play, not this one.
    const before = makeState({ outs: 2, phase: 'swing', bases: { ...emptyBases, first: 'a2' }, awayTeam: awayAtBat(3) });
    const after = makeState({
        halfInning: 'bottom', outs: 0, phase: 'pre_atbat', lastOutcome: 'SO', awayTeam: awayAtBat(4),
        pendingDpResult: dpResult(true),
    });
    assert.deepEqual(summarize(before, after), ['a3:home>out@home']);
});

test('a ground-ball choice other than the double play strands the runner on 1st at the flip', () => {
    const before = makeState({ outs: 2, phase: 'gb_decision', lastOutcome: 'GB', bases: { first: 'a2', second: null, third: 'a1' }, awayTeam: awayAtBat(3) });
    const after = makeState({
        halfInning: 'bottom', outs: 0, phase: 'pre_atbat', lastOutcome: 'GB', awayTeam: awayAtBat(4),
        pendingDpResult: dpResult(false, 'hold'),
    });
    assert.deepEqual(summarize(before, after), ['a3:home>out@first']);
});

test('thrown out at 3rd for the last out: the lead runner scores, the trailing one is out, the batter is stranded', () => {
    const before = makeState({
        outs: 2, phase: 'extra_base', lastOutcome: 'S',
        bases: { first: 'a3', second: 'a2', third: 'a1' }, awayTeam: awayAtBat(3),
    });
    const after = makeState({
        halfInning: 'bottom', outs: 0, phase: 'pre_atbat', lastOutcome: 'S',
        score: { home: 0, away: 1 }, awayTeam: awayAtBat(4),
        pendingExtraBaseResult: thrown('a2', false),
    });
    assert.deepEqual(summarize(before, after), ['a1:third>scored', 'a2:second>out@third']);
});

test('without a flip, a runner who vanishes was put out', () => {
    const before = makeState({ phase: 'steal_resolve', bases: { ...emptyBases, second: 'a1' }, awayTeam: awayAtBat(3) });
    const after = makeState({ outs: 1, phase: 'pre_atbat', awayTeam: awayAtBat(3) });
    assert.deepEqual(summarize(before, after), ['a1:second>out@third']);
});

// ---------------------------------------------------------------------------
// Ordinary plays
// ---------------------------------------------------------------------------

test('a single moves the runner up and puts the batter on 1st', () => {
    const before = makeState({ phase: 'swing', bases: { ...emptyBases, second: 'a1' }, awayTeam: awayAtBat(2) });
    const after = makeState({
        phase: 'pre_atbat', lastOutcome: 'S',
        bases: { first: 'a2', second: null, third: 'a1' }, awayTeam: awayAtBat(3),
    });
    assert.deepEqual(summarize(before, after), ['a1:second>third', 'a2:home>first']);
});

test('bases loaded, double play avoided: the lead runner is the one who scores', () => {
    const before = makeState({
        phase: 'gb_decision', lastOutcome: 'GB',
        bases: { first: 'a3', second: 'a2', third: 'a1' }, awayTeam: awayAtBat(4),
    });
    const after = makeState({
        outs: 1, phase: 'pre_atbat', lastOutcome: 'GB', score: { home: 0, away: 1 },
        bases: { first: 'a4', second: null, third: 'a2' }, awayTeam: awayAtBat(5),
        pendingDpResult: dpResult(false),
    });
    assert.deepEqual(summarize(before, after), ['a1:third>scored', 'a2:second>third', 'a3:first>out@second', 'a4:home>first']);
});

test('a grand slam clears the bases lead runner first, the batter last', () => {
    const before = makeState({ phase: 'swing', bases: { first: 'a3', second: 'a2', third: 'a1' }, awayTeam: awayAtBat(4) });
    const after = makeState({ phase: 'pre_atbat', lastOutcome: 'HR', score: { home: 0, away: 4 }, awayTeam: awayAtBat(5) });
    assert.deepEqual(summarize(before, after), ['a1:third>scored', 'a2:second>scored', 'a3:first>scored', 'a4:home>scored']);
});

test('nothing is returned for a missing state or when nothing moved', () => {
    assert.deepEqual(computeRunnerMovements(null, makeState()), []);
    assert.deepEqual(computeRunnerMovements(makeState(), null), []);
    assert.deepEqual(summarize(makeState({ phase: 'pitch' }), makeState({ phase: 'swing' })), []);
});
