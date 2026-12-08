import { describe, it, expect } from 'vitest';
import type { GameState, PlayerSlot, TeamState } from './gameEngine';
import { computeRunnerMovements } from './movements';

// ---------------------------------------------------------------------------
// Fixtures: away bats in the top half with hitters a1..a9, home with h1..h9.
// ---------------------------------------------------------------------------

function hitter(id: string): PlayerSlot {
    return {
        cardId: id, name: `Hitter ${id}`, onBase: 10, speed: 15, chart: {}, icons: [],
        imagePath: `/img/${id}.jpg`, type: 'hitter',
    };
}

function team(prefix: string, over: Partial<TeamState> = {}): TeamState {
    return {
        userId: `${prefix}-user`,
        lineup: Array.from({ length: 9 }, (_, i) => hitter(`${prefix}${i + 1}`)),
        pitcher: { ...hitter(`${prefix}P`), type: 'pitcher' },
        bullpen: [], bench: [],
        currentBatterIndex: 0, runsPerInning: [0], hits: 0, usedPlayers: [], iconUsage: {},
        inningsPitched: 0, pitcherEntryInning: 1,
        totalInfieldFielding: 8, totalOutfieldFielding: 6, catcherArm: 3,
        batterStats: {}, pitcherStats: {},
        ...over,
    };
}

function makeState(over: Partial<GameState> = {}): GameState {
    return {
        inning: 1, halfInning: 'top', outs: 0,
        bases: { first: null, second: null, third: null },
        score: { home: 0, away: 0 },
        homeTeam: team('h'), awayTeam: team('a'),
        phase: 'swing',
        lastPitchRoll: 0, lastPitchTotal: 0, lastSwingRoll: 0,
        lastOutcome: null, usedPitcherChart: false,
        gameLog: [], isOver: false, winnerId: null,
        fatiguePenalty: 0, controlModifier: 0, lastPitchControlMod: 0,
        pendingDpResult: null, extraBaseEligible: null, pendingExtraBaseResult: null,
        iconPrompt: null, subPhaseStep: null,
        halfInningClean: true, icon20UsedThisInning: false, rpActiveInning: null,
        gbOptions: null, pendingSteal: null, pendingStealResult: null,
        outsBeforeSwing: 0, spRoll: null, lastRoll: null, lastRollType: null,
        ...over,
    };
}

/** Away team with batter number `n` (1-9) up. */
const awayAtBat = (n: number) => team('a', { currentBatterIndex: n - 1 });

/** Compact, order-preserving view of a movement list. */
const summarize = (oldState: GameState, newState: GameState) =>
    computeRunnerMovements(oldState, newState).map(m =>
        `${m.cardId}:${m.fromBase}>${m.toBase}${m.toBase === 'out' ? `@${m.outTarget}` : ''}`);

const emptyBases = { first: null, second: null, third: null };

// ---------------------------------------------------------------------------

describe('computeRunnerMovements — which batter', () => {
    it('fades the batter who struck out for the third out, not the hitter before him', () => {
        const before = makeState({ outs: 2, phase: 'swing', awayTeam: awayAtBat(5) });
        const after = makeState({
            halfInning: 'bottom', outs: 0, phase: 'pre_atbat', lastOutcome: 'SO', awayTeam: awayAtBat(6),
        });
        expect(summarize(before, after)).toEqual(['a5:home>out@home']);
    });

    it('animates the #9 hitter, not the leadoff man, when the order wraps', () => {
        const before = makeState({ phase: 'swing', awayTeam: awayAtBat(9) });
        const out = makeState({ outs: 1, phase: 'pre_atbat', lastOutcome: 'FB', awayTeam: awayAtBat(1) });
        expect(summarize(before, out)).toEqual(['a9:home>out@first']);

        const homer = makeState({
            phase: 'pre_atbat', lastOutcome: 'HR', score: { home: 0, away: 1 }, awayTeam: awayAtBat(1),
        });
        expect(computeRunnerMovements(before, homer)).toEqual([
            { cardId: 'a9', imagePath: '/img/a9.jpg', fromBase: 'home', toBase: 'scored', segments: 4 },
        ]);
    });

    it('sends a solo home run around the bases for the batter who hit it', () => {
        const before = makeState({ phase: 'swing', awayTeam: awayAtBat(4) });
        const after = makeState({
            phase: 'pre_atbat', lastOutcome: 'HR', score: { home: 0, away: 1 }, awayTeam: awayAtBat(5),
        });
        expect(summarize(before, after)).toEqual(['a4:home>scored']);
    });

    it('puts the batter out on a fly ball even though the offer phase has not advanced him yet', () => {
        const before = makeState({ phase: 'swing', bases: { ...emptyBases, third: 'a1' }, awayTeam: awayAtBat(3) });
        const flyOut = makeState({
            outs: 1, phase: 'extra_base_offer', lastOutcome: 'FB',
            bases: { ...emptyBases, third: 'a1' }, awayTeam: awayAtBat(3),
        });
        expect(summarize(before, flyOut)).toEqual(['a3:home>out@first']);

        // Holding the runner then only advances the order: nothing to animate.
        const held = makeState({
            outs: 1, phase: 'pre_atbat', lastOutcome: 'FB',
            bases: { ...emptyBases, third: 'a1' }, awayTeam: awayAtBat(4),
        });
        expect(summarize(flyOut, held)).toEqual([]);
    });

    it('animates a K-icon strikeout from the icon prompt', () => {
        const before = makeState({ phase: 'result_icons', lastOutcome: 'S', awayTeam: awayAtBat(2) });
        const after = makeState({ outs: 1, phase: 'pre_atbat', lastOutcome: 'SO', awayTeam: awayAtBat(3) });
        expect(summarize(before, after)).toEqual(['a2:home>out@home']);
    });
});

describe('computeRunnerMovements — outs that are not the batter\'s', () => {
    it('animates only the runner on a caught stealing', () => {
        // a1 reached, a2 was retired, a3 is up when a1 is caught stealing:
        // neither a3 nor the previous hitter a2 has anything to do with it.
        const before = makeState({ outs: 1, phase: 'steal_resolve', bases: { ...emptyBases, first: 'a1' }, awayTeam: awayAtBat(3) });
        const after = makeState({
            outs: 2, phase: 'pre_atbat', awayTeam: awayAtBat(3),
            pendingStealResult: { runnerId: 'a1', runnerName: 'Hitter a1', roll: 15, defenseTotal: 18, runnerSpeed: 15, safe: false, goldGloveUsed: false },
        });
        expect(summarize(before, after)).toEqual(['a1:first>out@second']);
    });

    it('animates only the runner thrown out taking an extra base', () => {
        const before = makeState({
            outs: 1, phase: 'extra_base', lastOutcome: 'S',
            bases: { first: 'a3', second: null, third: 'a2' }, awayTeam: awayAtBat(3),
        });
        const after = makeState({
            outs: 2, phase: 'pre_atbat', lastOutcome: 'S',
            bases: { first: 'a3', second: null, third: null }, awayTeam: awayAtBat(4),
        });
        expect(summarize(before, after)).toEqual(['a2:third>out@scored']);
    });
});

describe('computeRunnerMovements — substitutions and stranded runners', () => {
    it('does not animate a pinch-run swap', () => {
        const before = makeState({ phase: 'pre_atbat', bases: { ...emptyBases, first: 'a1' }, awayTeam: awayAtBat(2) });
        const swapped = team('a', { currentBatterIndex: 1 });
        swapped.lineup[0] = hitter('bench1');
        const after = makeState({ phase: 'pre_atbat', bases: { ...emptyBases, first: 'bench1' }, awayTeam: swapped });
        expect(summarize(before, after)).toEqual([]);
    });

    it('lets stranded runners simply leave the field at the third out', () => {
        const before = makeState({
            outs: 2, phase: 'swing', bases: { first: 'a3', second: 'a2', third: 'a1' }, awayTeam: awayAtBat(4),
        });
        const after = makeState({
            halfInning: 'bottom', outs: 0, phase: 'pre_atbat', lastOutcome: 'SO', awayTeam: awayAtBat(5),
        });
        expect(summarize(before, after)).toEqual(['a4:home>out@home']);
    });

    it('still shows the runner who was caught for the third out, and only him', () => {
        const before = makeState({
            outs: 2, phase: 'steal_resolve', bases: { first: 'a2', second: null, third: 'a1' }, awayTeam: awayAtBat(3),
        });
        const after = makeState({
            halfInning: 'bottom', outs: 0, phase: 'pre_atbat', awayTeam: awayAtBat(4),
            pendingStealResult: { runnerId: 'a2', runnerName: 'Hitter a2', roll: 15, defenseTotal: 18, runnerSpeed: 15, safe: false, goldGloveUsed: false },
        });
        expect(summarize(before, after)).toEqual(['a2:first>out@second']);
    });

    it('shows both outs of an inning-ending double play but not the stranded runner', () => {
        const before = makeState({
            outs: 1, phase: 'gb_decision', lastOutcome: 'GB',
            bases: { first: 'a2', second: null, third: 'a1' }, awayTeam: awayAtBat(3),
        });
        const after = makeState({
            halfInning: 'bottom', outs: 0, phase: 'pre_atbat', lastOutcome: 'GB', awayTeam: awayAtBat(4),
            pendingDpResult: { roll: 12, defenseTotal: 20, offenseSpeed: 15, isDP: true, goldGloveUsed: false, choice: 'dp' },
        });
        expect(summarize(before, after)).toEqual(['a2:first>out@second', 'a3:home>out@first']);
    });

    it('scores the lead runner and puts out the trailing one when a throw to third ends the inning', () => {
        // Extra-base rule: thrown out at third, the runner going home still scores.
        const before = makeState({
            outs: 2, phase: 'extra_base', lastOutcome: 'S',
            bases: { first: 'a3', second: 'a2', third: 'a1' }, awayTeam: awayAtBat(3),
        });
        const after = makeState({
            halfInning: 'bottom', outs: 0, phase: 'pre_atbat', lastOutcome: 'S',
            score: { home: 0, away: 1 }, awayTeam: awayAtBat(4),
            pendingExtraBaseResult: { runnerId: 'a2', runnerName: 'Hitter a2', roll: 16, defenseTotal: 22, runnerSpeed: 15, safe: false, goldGloveUsed: false },
        });
        expect(summarize(before, after)).toEqual(['a1:third>scored', 'a2:second>out@third']);
    });
});

describe('computeRunnerMovements — ordinary plays', () => {
    it('moves the runner up and the batter to first on a single', () => {
        const before = makeState({ phase: 'swing', bases: { ...emptyBases, second: 'a1' }, awayTeam: awayAtBat(2) });
        const after = makeState({
            phase: 'pre_atbat', lastOutcome: 'S',
            bases: { first: 'a2', second: null, third: 'a1' }, awayTeam: awayAtBat(3),
        });
        expect(summarize(before, after)).toEqual(['a1:second>third', 'a2:home>first']);
    });

    it('attributes the run to the lead runner when a double play is avoided with the bases loaded', () => {
        const before = makeState({
            phase: 'gb_decision', lastOutcome: 'GB',
            bases: { first: 'a3', second: 'a2', third: 'a1' }, awayTeam: awayAtBat(4),
        });
        const after = makeState({
            outs: 1, phase: 'pre_atbat', lastOutcome: 'GB', score: { home: 0, away: 1 },
            bases: { first: 'a4', second: null, third: 'a2' }, awayTeam: awayAtBat(5),
            pendingDpResult: { roll: 3, defenseTotal: 11, offenseSpeed: 15, isDP: false, goldGloveUsed: false, choice: 'dp' },
        });
        expect(summarize(before, after)).toEqual([
            'a1:third>scored', 'a2:second>third', 'a3:first>out@second', 'a4:home>first',
        ]);
    });

    it('clears the bases behind a grand slam', () => {
        const before = makeState({ phase: 'swing', bases: { first: 'a3', second: 'a2', third: 'a1' }, awayTeam: awayAtBat(4) });
        const after = makeState({
            phase: 'pre_atbat', lastOutcome: 'HR', score: { home: 0, away: 4 }, awayTeam: awayAtBat(5),
        });
        expect(summarize(before, after)).toEqual(['a1:third>scored', 'a2:second>scored', 'a3:first>scored', 'a4:home>scored']);
    });

    it('returns nothing when either state is missing or nothing moved', () => {
        expect(computeRunnerMovements(null, makeState())).toEqual([]);
        expect(computeRunnerMovements(makeState(), null)).toEqual([]);
        expect(summarize(makeState({ phase: 'pitch' }), makeState({ phase: 'swing' }))).toEqual([]);
    });
});
