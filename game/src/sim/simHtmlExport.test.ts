// @vitest-environment node
/**
 * Tests for the standalone HTML report: it must render the same tabs and
 * columns the Simulation page shows, from the same shared definitions.
 */

import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import seedrandom from 'seedrandom';
import {
    DEFAULT_CONFIG, precomputeRanges, initializePitcher, createHitterStats,
    simulateAtBat, updateHitterStats, updatePitcherStats,
    type RawHitter, type RawPitcher, type PreparedHitter, type PreparedPitcher, type IconsMode,
} from './simEngine';
import {
    calculateFinalStats, calculatePitcherFinalStats, groupHittersByPosition,
    HITTER_COLUMNS, PITCHER_COLUMNS, HITTER_POSITIONS,
} from './simStats';
import { buildHtmlReport, type SimExportData } from './simHtmlExport';

const DATA_DIR = resolve(__dirname, '../../../simulation');
const ALL_HITTERS: RawHitter[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'hitters.json'), 'utf8'));
const ALL_PITCHERS: RawPitcher[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'pitchers.json'), 'utf8'));

// A small slice of the real catalog keeps the run fast.
const RAW = {
    hitters: ALL_HITTERS.slice(0, 24),
    pitchers: [
        ...ALL_PITCHERS.filter(p => p.Position === 'Starter').slice(0, 4),
        ...ALL_PITCHERS.filter(p => p.Position === 'Reliever').slice(0, 3),
        ...ALL_PITCHERS.filter(p => p.Position === 'Closer').slice(0, 2),
    ],
};

function simulate(mode: IconsMode) {
    const hitters = RAW.hitters.map(h => ({ ...h })) as PreparedHitter[];
    const pitchers = RAW.pitchers.map(p => ({ ...p })) as PreparedPitcher[];
    precomputeRanges(hitters, ['SO', 'GB', 'FB', 'W', 'S', 'SPlus', 'DB', 'TR', 'HR']);
    precomputeRanges(pitchers, ['PU', 'SO', 'GB', 'FB', 'W', 'S', 'DB', 'HR']);
    const rng = seedrandom('export-test');
    const rollDie = () => Math.floor(rng() * 20) + 1;
    const pitcherStates = pitchers.map(initializePitcher);
    const hitterFinals = hitters.map(hitter => {
        const stats = createHitterStats(hitter);
        for (const pitcher of pitcherStates) {
            for (let ab = 0; ab < 40; ab++) {
                const outcome = simulateAtBat(hitter, pitcher, stats, rollDie, mode);
                updateHitterStats(stats, outcome);
                updatePitcherStats(pitcher, outcome, DEFAULT_CONFIG.WEIGHTS);
            }
        }
        return calculateFinalStats(stats, DEFAULT_CONFIG.WEIGHTS);
    });
    return { hitters: hitterFinals, pitchers: calculatePitcherFinalStats(pitcherStates, DEFAULT_CONFIG.WEIGHTS) };
}

const on = simulate('on');
const off = simulate('off');
const DATA: SimExportData = {
    hittersOn: on.hitters, pitchersOn: on.pitchers,
    hittersOff: off.hitters, pitchersOff: off.pitchers,
};

/** Text of every header cell of the n-th table in the report. */
function headerLabels(html: string, tableIndex: number): string[] {
    const table = html.split('<table class="sim-table">')[tableIndex + 1];
    const head = table.slice(0, table.indexOf('</thead>'));
    return [...head.matchAll(/<th [^>]*>([^<]*)<span/g)].map(m => m[1]);
}

describe('buildHtmlReport', () => {
    const html = buildHtmlReport(DATA, { ...DEFAULT_CONFIG, AT_BATS_PER_MATCHUP: 40 }, RAW);

    test('renders the shared column lists, in order', () => {
        const escape = (s: string) => s.replace(/&/g, '&amp;');
        // Tables come out as: icons-on hitter tabs, icons-on pitcher tabs, then icons-off.
        expect(headerLabels(html, 0)).toEqual(HITTER_COLUMNS.map(c => escape(c.label)));
        expect(headerLabels(html, HITTER_POSITIONS.length)).toEqual(PITCHER_COLUMNS.map(c => escape(c.label)));
    });

    test('labels each tab with the size of its group', () => {
        const groups = groupHittersByPosition(DATA.hittersOn);
        for (const pos of HITTER_POSITIONS) {
            expect(html).toContain(`data-pos="${pos}">${pos} (${groups[pos].length})</button>`);
        }
        expect(html).toContain('Starters (4)');
        expect(html).toContain('Relievers+Closers (5)');
    });

    test('shows the All Hitters tab in the order of its own value ratings', () => {
        const firstTable = html.split('<table class="sim-table">')[1];
        const body = firstTable.slice(firstTable.indexOf('<tbody>'), firstTable.indexOf('</tbody>'));
        const ratings = body.split('<tr>').slice(1).map(row => Number(row.match(/data-sort="([^"]+)"/)![1]));
        expect(ratings).toHaveLength(RAW.hitters.length);
        expect(ratings).toEqual([...ratings].sort((a, b) => b - a));
    });

    test('prints the seed when the config carries one', () => {
        expect(html).not.toContain('Seed:');
        const seeded = buildHtmlReport(DATA, { ...DEFAULT_CONFIG, AT_BATS_PER_MATCHUP: 40, SEED: 'export-test' }, RAW);
        expect(seeded).toContain('Seed: "export-test"');
    });

    test('carries the card dictionary for the hover popup', () => {
        const first = RAW.hitters[0];
        const key = `${first.Name} ${first['Yr.']} ${first.Ed} ${first['#']} ${first.Team}`;
        expect(html).toContain(`data-card-key="${key.replace(/&/g, '&amp;')}"`);
        expect(html).toContain('window.__CARDS__ = {');
    });
});
