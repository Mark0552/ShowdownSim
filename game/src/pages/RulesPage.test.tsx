/**
 * Component tests for the Rules page. The text is checked only where it has
 * to agree with what the server engine does or with the card data.
 */

import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import RulesPage from './RulesPage';
import type { RawHitter, RawPitcher } from '../sim/simEngine';

const DATA_DIR = resolve(__dirname, '../../../simulation');
const HITTERS: RawHitter[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'hitters.json'), 'utf8'));
const PITCHERS: RawPitcher[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'pitchers.json'), 'utf8'));

function openAdvanced() {
    render(<RulesPage onBack={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Advanced Rules' }));
}

/** The cells of the table row, within `scope`, whose first cell reads `code`. */
function tableRow(scope: string, code: string): string[] {
    const rows = [...document.querySelectorAll(`${scope} .rules-table tbody tr`)];
    const row = rows.find(r => r.querySelector('td')?.textContent === code);
    if (!row) throw new Error(`no ${scope} row for ${code}`);
    return [...row.querySelectorAll('td')].map(td => td.textContent ?? '');
}

/** "Label   value" pairs of an example-card block, e.g. { Points: '640', SO: '1' }. */
function exampleCard(index: number): Record<string, string> {
    const text = document.querySelectorAll('#card-anatomy pre.rules-formula')[index].textContent ?? '';
    const fields: Record<string, string> = {};
    for (const line of text.split('\n')) {
        const m = line.match(/^\s*(On-Base|S\+|[A-Za-z]+)\s{2,}(\S+(?: \S+)*?)(?:\s{2,}.*)?$/);
        if (m) fields[m[1]] = m[2];
    }
    return fields;
}

describe('RulesPage', () => {
    test('renders all three tabs', () => {
        render(<RulesPage onBack={() => {}} />);
        expect(document.querySelector('#welcome')).not.toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Advanced Rules' }));
        expect(document.querySelector('#baserunning')).not.toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Expert Rules' }));
        expect(document.querySelector('#expert-status')).not.toBeNull();
    });

    test('describes a fly ball as a tag-up attempt, not an automatic run', () => {
        openAdvanced();
        const fly = tableRow('#chart', 'FB')[2];
        expect(fly).toMatch(/tag up/);
        expect(fly).toMatch(/Nobody scores automatically/);
        expect(fly).not.toMatch(/Sac-fly scores/);
    });

    test('lists every case in which the engine offers an extra base', () => {
        openAdvanced();
        const section = document.querySelector('#baserunning')!.textContent ?? '';
        // server/engine/phases/extrabase.js: single / single+ (2nd→home, 1st→3rd),
        // double (1st→home), fly ball (tag from 3rd and from 2nd).
        expect(section).toMatch(/Single or Single\+:.*2nd → 3rd may try for home.*1st → 2nd may try for 3rd/s);
        expect(section).toMatch(/Double:.*1st → 3rd may try for home/s);
        expect(section).toMatch(/Fly ball \(tag-up\):.*runner on 3rd may tag.*runner on 2nd may tag/s);
    });

    test('gives the defense no way to let sent runners go without a throw', () => {
        // The extra_base phase accepts only EXTRA_BASE_THROW (server/index.js
        // VALID_ACTIONS); the defense must throw at one of the runners sent.
        openAdvanced();
        const section = document.querySelector('#baserunning')!.textContent ?? '';
        expect(section).toMatch(/The defense then throws at\s+one of them; every other runner who was sent advances safely/);
        expect(section).not.toMatch(/lets them all advance/);
    });

    test('advances every runner on a single and has no hit-by-pitch', () => {
        openAdvanced();
        const section = document.querySelector('#baserunning')!.textContent ?? '';
        expect(section).toMatch(/On a hit every runner advances/);
        expect(section).not.toMatch(/hit by pitch/i);
    });

    test('describes SB as a choice and G as covering steal throws too', () => {
        openAdvanced();
        const sb = tableRow('#icons', 'SB')[2];
        expect(sb).toMatch(/offense chooses when/);
        expect(sb).not.toMatch(/after reaching/);
        const g = tableRow('#icons', 'G');
        expect(g[2]).toMatch(/ground-ball roll.*extra-base throw.*steal throw/);
        // No pitcher card carries G, and the engine only reads it from fielders.
        expect(PITCHERS.some(p => (p.Icons ?? '').split(/\s+/).includes('G'))).toBe(false);
        expect(g[1]).toBe('Hitter');
    });

    test('shows real cards as the reading-a-card examples', () => {
        render(<RulesPage onBack={() => {}} />);
        const dash = (v: string | null | undefined) => v ?? '—';

        const pujols = HITTERS.find(h => h.Name === 'Albert Pujols' && h['Yr.'] === "'05" && h['#'] === 311)!;
        const hitter = exampleCard(0);
        expect(hitter.Name).toBe('Albert Pujols');
        expect(hitter.Position).toBe(pujols.Position);
        expect(hitter.Points).toBe(String(pujols.Points));
        expect(hitter['On-Base']).toBe(String(pujols.onBase));
        expect(hitter.Speed).toBe(String(pujols.Speed));
        expect(hitter.Icons).toBe((pujols.Icons ?? '').split(' ').join(', '));
        expect([hitter.SO, hitter.GB, hitter.FB, hitter.W, hitter.S, hitter['S+'], hitter.DB, hitter.TR, hitter.HR])
            .toEqual([pujols.SO, pujols.GB, pujols.FB, pujols.W, pujols.S, pujols.SPlus, pujols.DB, pujols.TR, pujols.HR].map(dash));

        const halladay = PITCHERS.find(p => p.Name === 'Roy Halladay' && p['Yr.'] === "'04" && p['#'] === 341)!;
        const pitcher = exampleCard(1);
        expect(pitcher.Name).toBe('Roy Halladay');
        expect(pitcher.Position).toBe(halladay.Position);
        expect(pitcher.Points).toBe(String(halladay.Points));
        expect(pitcher.Control).toBe(String(halladay.Control));
        expect(pitcher.IP).toBe(String(halladay.IP));
        expect(pitcher.Icons).toBe((halladay.Icons ?? '').split(' ').join(', '));
        expect([pitcher.PU, pitcher.SO, pitcher.GB, pitcher.FB, pitcher.W, pitcher.S, pitcher.DB, pitcher.HR])
            .toEqual([halladay.PU, halladay.SO, halladay.GB, halladay.FB, halladay.W, halladay.S, halladay.DB, halladay.HR].map(dash));
    });

    test('marks the contents link of the section jumped to as the current one', () => {
        // jsdom has no scrollIntoView.
        const original = Element.prototype.scrollIntoView;
        const scrollIntoView = vi.fn();
        Element.prototype.scrollIntoView = scrollIntoView;
        try {
            openAdvanced();
            const link = screen.getByRole('button', { name: 'Icons Reference' });
            fireEvent.click(link);
            expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
            expect(link.getAttribute('aria-current')).toBe('location');
            expect(link.classList.contains('active')).toBe(true);
            expect(document.querySelectorAll('.rules-toc-link.active')).toHaveLength(1);
        } finally {
            Element.prototype.scrollIntoView = original;
        }
    });
});
