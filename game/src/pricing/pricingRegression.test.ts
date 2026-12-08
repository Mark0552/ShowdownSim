// @vitest-environment node
/**
 * Tests for the card pricing regression, run against the real catalog in
 * simulation/*.json.
 */

import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RawHitter, RawPitcher } from '../sim/simEngine';
import {
    fitStarterPricing, fitBullpenPricing, fitPriceResiduals,
    bullpenFeatureRow, bullpenFeatureNames,
    hitterFeatureRow, hitterFeatureNames, maxFielding,
} from './pricingRegression';

const DATA_DIR = resolve(__dirname, '../../../simulation');
const HITTERS: RawHitter[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'hitters.json'), 'utf8'));
const PITCHERS: RawPitcher[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'pitchers.json'), 'utf8'));

const cardName = (c: { Name: string; 'Yr.': string; Ed: string; '#': number; Team: string }) =>
    `${c.Name} ${c['Yr.']} ${c.Ed} ${c['#']} ${c.Team}`;

describe('pitcher pricing groups', () => {
    // The one catalog row whose role carries a suffix.
    const suffixed = PITCHERS.find(p => p.Position === 'Closer+0')!;

    test('every pitcher is priced by exactly one of the two models', () => {
        const starters = fitStarterPricing(PITCHERS).rows.map(r => r.name);
        const bullpen = fitBullpenPricing(PITCHERS).rows.map(r => r.name);
        expect(starters.length + bullpen.length).toBe(PITCHERS.length);
        expect(new Set([...starters, ...bullpen]).size).toBe(PITCHERS.length);
    });

    test('a role written as "Closer+0" is priced as a Closer', () => {
        expect(suffixed).toBeDefined();
        const bullpen = fitBullpenPricing(PITCHERS).rows.map(r => r.name);
        expect(bullpen).toContain(cardName(suffixed));
        const closerColumn = bullpenFeatureNames().indexOf('role: Closer');
        expect(bullpenFeatureRow(suffixed)[closerColumn]).toBe(1);
    });

    test('fitPriceResiduals covers the whole catalog', () => {
        const residuals = fitPriceResiduals({ hitters: HITTERS, pitchers: PITCHERS });
        expect(residuals.hitters.size).toBe(HITTERS.length);
        expect(residuals.pitchers.size).toBe(PITCHERS.length);
        expect(residuals.pitchers.has(cardName(suffixed))).toBe(true);
    });
});

describe('maxFielding', () => {
    test('reads the rating after the plus sign, not the digit in the position name', () => {
        expect(maxFielding('2B+4')).toBe(4);
        expect(maxFielding('3B+0')).toBe(0);
        expect(maxFielding('1B+1')).toBe(1);
        expect(maxFielding('SS+5')).toBe(5);
        expect(maxFielding('LF-RF+2')).toBe(2);
    });

    test('takes the best rating of a multi-position card', () => {
        expect(maxFielding('C+9, 1B+0')).toBe(9);
        expect(maxFielding('3B+3, IF+1')).toBe(3);
        expect(maxFielding('LF-RF+1, 1B+0')).toBe(1);
    });

    test('is zero for a DH or a missing position', () => {
        expect(maxFielding('DH')).toBe(0);
        expect(maxFielding('')).toBe(0);
        expect(maxFielding(null)).toBe(0);
    });

    test('gives real second basemen their own ratings in the feature row', () => {
        const column = hitterFeatureNames().indexOf('Fielding (max)');
        const secondBasemen = HITTERS.filter(h => /^2B\+\d+$/.test(h.Position));
        expect(secondBasemen.length).toBeGreaterThan(50);
        for (const h of secondBasemen) {
            expect(hitterFeatureRow(h)[column]).toBe(Number(h.Position.slice(3)));
        }
        expect(new Set(secondBasemen.map(h => hitterFeatureRow(h)[column])).size).toBeGreaterThan(3);
    });
});
