// @vitest-environment node
/**
 * Tests for the report-side stat helpers: tab grouping and the group-relative
 * columns (deviation, value rating, combined score).
 */

import { describe, test, expect } from 'vitest';
import { linearRegression } from 'simple-statistics';
import {
    groupHittersByPosition, groupPitchersByRole,
    type HitterFinal, type PitcherFinal,
} from './simStats';

function hitterRow(name: string, Position: string, points: number, ops: number, woba: number): HitterFinal {
    return { name, Position, points, ops, woba } as HitterFinal;
}

function pitcherRow(name: string, Position: string, points: number, whip: number, mWHIP: number): PitcherFinal {
    return { name, Position, points, whip, mWHIP } as PitcherFinal;
}

/** Residuals of `key` regressed on points, computed independently of the code under test. */
function residuals<T extends { name: string; points: number }>(rows: T[], key: keyof T): Map<string, number> {
    const model = linearRegression(rows.map(r => [r.points, r[key] as number]));
    return new Map(rows.map(r => [r.name, (r[key] as number) - (model.m * r.points + model.b)]));
}

// Middle infielders are deliberately weaker per point than the corner bats, so
// a 2B's deviation among all hitters differs clearly from its deviation among 2Bs.
const HITTERS: HitterFinal[] = [
    hitterRow('Second A', '2B+3', 300, 0.700, 0.310),
    hitterRow('Second B', '2B+4', 420, 0.790, 0.345),
    hitterRow('Second C', '2B+2', 150, 0.640, 0.285),
    hitterRow('Middle D', '2B+2, SS+2', 260, 0.655, 0.290),
    hitterRow('Short E', 'SS+4', 380, 0.730, 0.320),
    hitterRow('Short F', 'SS+3', 200, 0.650, 0.288),
    hitterRow('First G', '1B+0', 300, 0.860, 0.372),
    hitterRow('First H', '1B+1', 480, 0.985, 0.418),
    hitterRow('Corner I', 'LF-RF+1, 1B+0', 350, 0.905, 0.388),
    hitterRow('Third J', '3B+3, IF+1', 330, 0.800, 0.350),
    hitterRow('Field K', 'OF+1', 240, 0.790, 0.342),
    hitterRow('Center L', 'CF+2', 410, 0.870, 0.375),
    hitterRow('Catcher M', 'C+8', 220, 0.690, 0.300),
    hitterRow('Catcher N', 'C+4', 360, 0.810, 0.352),
    hitterRow('Bat O', 'DH', 280, 0.880, 0.380),
    hitterRow('Bat P', 'DH', 440, 0.960, 0.410),
];

describe('groupHittersByPosition', () => {
    const groups = groupHittersByPosition(HITTERS);
    const names = (pos: string) => groups[pos].map(r => r.name).sort();

    test('puts each hitter in All Hitters and in every position on the card', () => {
        expect(groups['All Hitters']).toHaveLength(HITTERS.length);
        expect(names('2B')).toEqual(['Middle D', 'Second A', 'Second B', 'Second C', 'Third J']);
        expect(names('SS')).toEqual(['Middle D', 'Short E', 'Short F', 'Third J']);
        expect(names('1B')).toEqual(['Corner I', 'First G', 'First H', 'Third J']);
        // "3B+3, IF+1" lists third base twice over; it still appears once.
        expect(names('3B')).toEqual(['Third J']);
        expect(names('LF-RF')).toEqual(['Corner I', 'Field K']);
        expect(names('CF')).toEqual(['Center L', 'Field K']);
        expect(names('C')).toEqual(['Catcher M', 'Catcher N']);
        expect(names('DH')).toEqual(['Bat O', 'Bat P']);
    });

    test('every tab shows deviations relative to its own group', () => {
        for (const pos of ['All Hitters', '2B', 'SS', '1B']) {
            const members = HITTERS.filter(h => names(pos).includes(h.name));
            const expectedOps = residuals(members, 'ops');
            const expectedWoba = residuals(members, 'woba');
            for (const row of groups[pos]) {
                expect(row.opsDeviation).toBeCloseTo(expectedOps.get(row.name)!, 10);
                expect(row.wobaDeviation).toBeCloseTo(expectedWoba.get(row.name)!, 10);
            }
        }
    });

    test('a hitter keeps separate numbers in each tab', () => {
        const inAll = groups['All Hitters'].find(r => r.name === 'Second B')!;
        const inSecond = groups['2B'].find(r => r.name === 'Second B')!;
        const amongAll = residuals(HITTERS, 'ops').get('Second B')!;
        const amongSecond = residuals(HITTERS.filter(h => names('2B').includes(h.name)), 'ops').get('Second B')!;
        // The fixture has to tell the two groups apart for this to mean anything.
        expect(Math.abs(amongAll - amongSecond)).toBeGreaterThan(0.02);
        expect(inAll).not.toBe(inSecond);
        expect(inAll.opsDeviation).toBeCloseTo(amongAll, 10);
        expect(inSecond.opsDeviation).toBeCloseTo(amongSecond, 10);
    });

    test('every tab is ordered by the value rating it displays', () => {
        for (const pos of Object.keys(groups)) {
            const ratings = groups[pos].map(r => r.valueRating!);
            expect(ratings).toEqual([...ratings].sort((a, b) => b - a));
        }
    });

    test('leaves the input rows untouched', () => {
        for (const h of HITTERS) {
            expect(h.opsDeviation).toBeUndefined();
            expect(h.valueRating).toBeUndefined();
            expect(h.combinedScore).toBeUndefined();
        }
    });

    test('combined score uses the group deviation and the price residual', () => {
        const prices = new Map(HITTERS.map((h, i) => [h.name, (i % 5 - 2) * 20]));
        const priced = groupHittersByPosition(HITTERS, prices);
        const second = priced['2B'];
        for (const row of second) expect(row.priceResidual).toBe(prices.get(row.name));
        // A difference of z-scores taken within the group sums to zero over it.
        const total = second.reduce((sum, r) => sum + r.combinedScore!, 0);
        expect(total).toBeCloseTo(0, 10);
        // Raising one card's price residual can only lower its own score.
        const dearer = new Map(prices).set('Second A', prices.get('Second A')! + 100);
        const before = second.find(r => r.name === 'Second A')!.combinedScore!;
        const after = groupHittersByPosition(HITTERS, dearer)['2B'].find(r => r.name === 'Second A')!.combinedScore!;
        expect(after).toBeLessThan(before);
        expect(HITTERS.every(h => h.priceResidual === undefined)).toBe(true);
    });
});

describe('groupPitchersByRole', () => {
    const PITCHERS: PitcherFinal[] = [
        pitcherRow('Ace', 'Starter', 600, 0.95, 0.80),
        pitcherRow('Mid', 'Starter', 350, 1.30, 1.15),
        pitcherRow('Back', 'Starter', 150, 1.42, 1.25),
        pitcherRow('Setup', 'Reliever', 120, 1.25, 1.10),
        pitcherRow('Long', 'Reliever', 80, 1.50, 1.38),
        pitcherRow('Stopper', 'Closer', 200, 1.02, 0.90),
    ];

    test('splits starters from the bullpen and rates each group on its own', () => {
        const groups = groupPitchersByRole(PITCHERS);
        expect(groups['Starters'].map(r => r.name).sort()).toEqual(['Ace', 'Back', 'Mid']);
        expect(groups['Relievers+Closers'].map(r => r.name).sort()).toEqual(['Long', 'Setup', 'Stopper']);
        const expected = residuals(PITCHERS.filter(p => p.Position !== 'Starter'), 'whip');
        for (const row of groups['Relievers+Closers']) {
            expect(row.whipDeviation).toBeCloseTo(expected.get(row.name)!, 10);
        }
        expect(PITCHERS.every(p => p.whipDeviation === undefined)).toBe(true);
    });

    test('keeps a closer whose role carries a "+0" suffix', () => {
        const groups = groupPitchersByRole([...PITCHERS, pitcherRow('Suffixed', 'Closer+0', 80, 1.60, 1.45)]);
        expect(groups['Relievers+Closers'].map(r => r.name)).toContain('Suffixed');
        expect(groups['Starters']).toHaveLength(3);
    });
});
