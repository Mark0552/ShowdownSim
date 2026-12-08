// @vitest-environment node
/**
 * Tests for the browser simulator's at-bat engine, run against real cards
 * from simulation/*.json with a seeded d20.
 */

import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import seedrandom from 'seedrandom';
import {
    DEFAULT_CONFIG, precomputeRanges, initializePitcher, createHitterStats,
    simulateAtBat, updateHitterStats, updatePitcherStats,
    type RawHitter, type RawPitcher, type PreparedHitter, type PreparedPitcher,
    type IconsMode, type OutcomeName,
} from './simEngine';
import { calculateFinalStats } from './simStats';

const DATA_DIR = resolve(__dirname, '../../../simulation');
const HITTERS: RawHitter[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'hitters.json'), 'utf8'));
const PITCHERS: RawPitcher[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'pitchers.json'), 'utf8'));

/** One real card by name, year and card number, with chart ranges precomputed on a copy. */
function realHitter(name: string, year: string, num: number): PreparedHitter {
    const raw = HITTERS.find(c => c.Name === name && c['Yr.'] === year && c['#'] === num);
    if (!raw) throw new Error(`hitter not found: ${name} ${year} #${num}`);
    const card = { ...raw } as PreparedHitter;
    precomputeRanges([card], ['SO', 'GB', 'FB', 'W', 'S', 'SPlus', 'DB', 'TR', 'HR']);
    return card;
}
function realPitcher(name: string, year: string, num: number): PreparedPitcher {
    const raw = PITCHERS.find(c => c.Name === name && c['Yr.'] === year && c['#'] === num);
    if (!raw) throw new Error(`pitcher not found: ${name} ${year} #${num}`);
    const card = { ...raw } as PreparedPitcher;
    precomputeRanges([card], ['PU', 'SO', 'GB', 'FB', 'W', 'S', 'DB', 'HR']);
    return card;
}

function seededDie(seed: string): () => number {
    const rng = seedrandom(seed);
    return () => Math.floor(rng() * 20) + 1;
}

/** A d20 that returns exactly these values, and fails the test if asked for more. */
function scriptedDie(...rolls: number[]): () => number {
    const queue = [...rolls];
    return () => {
        if (queue.length === 0) throw new Error('scripted die exhausted');
        return queue.shift()!;
    };
}

/** Simulate one hitter against one pitcher the way the worker's runPhase does. */
function runMatchup(
    hitter: PreparedHitter, pitcher: PreparedPitcher,
    opts: { atBats: number; seed: string; mode?: IconsMode },
) {
    const rollDie = seededDie(opts.seed);
    const rollReroll = seededDie(`${opts.seed}/reroll`);
    const stats = createHitterStats(hitter);
    const pitcherState = initializePitcher(pitcher);
    const outcomes: OutcomeName[] = [];
    for (let i = 0; i < opts.atBats; i++) {
        const outcome = simulateAtBat(hitter, pitcherState, stats, rollDie, opts.mode ?? 'on', rollReroll);
        updateHitterStats(stats, outcome);
        updatePitcherStats(pitcherState, outcome, DEFAULT_CONFIG.WEIGHTS);
        outcomes.push(outcome);
    }
    return { stats, pitcher: pitcherState, outcomes };
}

describe('simulateAtBat', () => {
    const pujols = realHitter('Albert Pujols', "'05", 311);
    const halladay = realPitcher('Roy Halladay', "'04", 341);

    test('same seed reproduces the same outcomes, a different seed does not', () => {
        const a = runMatchup(pujols, halladay, { atBats: 2000, seed: 'test-seed' });
        const b = runMatchup(pujols, halladay, { atBats: 2000, seed: 'test-seed' });
        const c = runMatchup(pujols, halladay, { atBats: 2000, seed: 'other-seed' });
        expect(a.outcomes).toEqual(b.outcomes);
        expect(a.outcomes).not.toEqual(c.outcomes);
    });

    test('hitter and pitcher tallies agree for a matchup', () => {
        const { stats, pitcher: p } = runMatchup(pujols, halladay, { atBats: 5000, seed: 'tally' });
        const pitcherHits = p.singles + p.singlepluses + p.doubles + p.triples + p.homeruns;
        const hitterOuts = stats.strikeouts + stats.groundballs + stats.flyballs + stats.popups;
        expect(stats.atBats).toBe(5000);
        expect(p.battersFaced).toBe(5000);
        expect(stats.hits).toBe(pitcherHits);
        expect(stats.walks).toBe(p.walks);
        expect(stats.strikeouts).toBe(p.strikeouts);
        expect(hitterOuts).toBe(p.outs);
        expect(stats.hits + stats.walks + hitterOuts).toBe(5000);
    });

    test('icons off never spends an icon', () => {
        const { stats, pitcher: p } = runMatchup(pujols, halladay, { atBats: 2000, seed: 'no-icons', mode: 'off' });
        expect(stats.Vused + stats.Sused + stats.HRused).toBe(0);
        expect(p.kused + p.twentyUsed + p.RPused).toBe(0);
    });
});

describe('K icon against the HR icon', () => {
    // Pujols: OB 13, HR + S icons, DB on 17-18, HR on 19+. Pedro: Control 5, K only.
    const pujols = realHitter('Albert Pujols', "'05", 311);
    const pedro = realPitcher('Pedro Martinez', "'04", 50);

    test('K cannot cancel a home run the HR icon made out of a double', () => {
        const stats = createHitterStats(pujols);
        const pitcher = initializePitcher(pedro);
        // Pitch 1 + 5 stays at or under OB 13, so the swing 17 reads the hitter's chart: a double.
        const outcome = simulateAtBat(pujols, pitcher, stats, scriptedDie(1, 17), 'on');
        expect(outcome).toBe('homeRun');
        expect(stats.HRused).toBe(1);
        expect(pitcher.kused).toBe(0);
    });

    test('K turns a rolled home run into a strikeout and the HR icon stays unspent', () => {
        const stats = createHitterStats(pujols);
        const pitcher = initializePitcher(pedro);
        const outcome = simulateAtBat(pujols, pitcher, stats, scriptedDie(1, 19), 'on');
        expect(outcome).toBe('strikeout');
        expect(pitcher.kused).toBe(1);
        expect(pitcher.iconImpact.K.hrsBlocked).toBe(1);
        expect(stats.HRused).toBe(0);
    });
});

describe('V icon', () => {
    // Cepeda: OB 12, V only. SO 1-2, GB 3-4, FB 5-6, W 7-10, S 11-17, DB 18, HR 19+.
    // Sabathia: Control 3, no icons.
    const cepeda = realHitter('Orlando Cepeda', "'04", 122);
    const sabathia = realPitcher('C. C. Sabathia', "'04", 109);

    /** One at-bat on the given dice: pitch die, swing die, then any reroll dice. */
    function atBat(...rolls: number[]) {
        const stats = createHitterStats(cepeda);
        const outcome = simulateAtBat(cepeda, initializePitcher(sabathia), stats, scriptedDie(...rolls), 'on');
        return { outcome, stats };
    }

    test('a reroll swings a new die and can turn the out into a hit', () => {
        // Pitch 1 + 3 keeps the hitter's chart; 1 is a strikeout, the reroll 12 a single.
        const { outcome, stats } = atBat(1, 1, 12);
        expect(outcome).toBe('single');
        expect(stats.Vused).toBe(1);
        expect(stats.iconImpact.V.outsAvoided).toBe(1);
        expect(stats.iconImpact.V.gained).toEqual({ single: 1 });
    });

    test('a second out can be rerolled again with the second use', () => {
        const { outcome, stats } = atBat(1, 1, 3, 18);
        expect(outcome).toBe('double');
        expect(stats.Vused).toBe(2);
        expect(stats.iconImpact.V.outsAvoided).toBe(1);
    });

    test('two failed rerolls spend both uses and avoid nothing', () => {
        const { outcome, stats } = atBat(1, 1, 3, 5);
        expect(outcome).toBe('flyball');
        expect(stats.Vused).toBe(2);
        expect(stats.iconImpact.V.outsAvoided).toBe(0);
    });

    test('an out on the pitcher chart is not rerolled', () => {
        // Pitch 20 + 3 beats OB 12; 3 is a strikeout on Sabathia's chart.
        const { outcome, stats } = atBat(20, 3);
        expect(outcome).toBe('strikeout');
        expect(stats.Vused).toBe(0);
    });

    test('icons on beats icons off by exactly the outs V avoided', () => {
        const on = runMatchup(cepeda, sabathia, { atBats: 20000, seed: 'v-icon', mode: 'on' });
        const off = runMatchup(cepeda, sabathia, { atBats: 20000, seed: 'v-icon', mode: 'off' });
        const avoided = on.stats.iconImpact.V.outsAvoided;
        expect(avoided).toBeGreaterThan(0);
        expect(on.stats.Vused).toBeGreaterThan(avoided);
        // V is the only icon in this matchup and both runs share their pitch
        // and swing rolls, so every difference is a reroll that reached base.
        expect(off.pitcher.outs - on.pitcher.outs).toBe(avoided);
        expect((on.stats.hits + on.stats.walks) - (off.stats.hits + off.stats.walks)).toBe(avoided);

        const onFinal = calculateFinalStats(on.stats, DEFAULT_CONFIG.WEIGHTS);
        const offFinal = calculateFinalStats(off.stats, DEFAULT_CONFIG.WEIGHTS);
        expect(onFinal.vIconOutsAvoided).toBe(avoided);
        expect(onFinal.vIconObpImpact).toBeCloseTo(onFinal.onBasePercentage - offFinal.onBasePercentage, 12);
        expect(onFinal.totalIconWobaImpact).toBeCloseTo(onFinal.woba - offFinal.woba, 12);
    });
});
