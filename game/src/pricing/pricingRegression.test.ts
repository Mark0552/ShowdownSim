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
