/**
 * Component tests for the Pricing page, rendered against the real catalog
 * with the card fetch replaced by an in-test stand-in.
 */

import { StrictMode } from 'react';
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import PricingPage from './PricingPage';
import type { RawHitter, RawPitcher } from '../sim/simEngine';

const DATA_DIR = resolve(__dirname, '../../../simulation');
const HITTERS: RawHitter[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'hitters.json'), 'utf8'));
const PITCHERS: RawPitcher[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'pitchers.json'), 'utf8'));

function okJson(body: unknown) {
    return { ok: true, status: 200, json: async () => body };
}

/** Serve the two card files; anything else is a test bug. */
function cardFetch(url: string) {
    if (url.endsWith('hitters.json')) return okJson(HITTERS);
    if (url.endsWith('pitchers.json')) return okJson(PITCHERS);
    throw new Error(`unexpected fetch: ${url}`);
}

beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => cardFetch(url)));
});

afterEach(() => {
    vi.unstubAllGlobals();
});

// Each test fits the three pricing models over the whole catalog, about a
// second alone and several on a loaded machine: well past vitest's default
// 5 s when the full suite runs in parallel on a busy box.
describe('PricingPage', { timeout: 30_000 }, () => {
    test('fits all three models once the catalog loads', async () => {
        render(<PricingPage onBack={() => {}} />);
        await screen.findByRole('button', { name: `Hitters (${HITTERS.length})` });
        const starters = PITCHERS.filter(p => p.Position === 'Starter').length;
        screen.getByRole('button', { name: `Starters (${starters})` });
        screen.getByRole('button', { name: `Bullpen (${PITCHERS.length - starters})` });
    });

    test('opens a card popup from a name cell and closes it from its own button', async () => {
        render(<PricingPage onBack={() => {}} />);
        await screen.findByRole('button', { name: `Hitters (${HITTERS.length})` });
        fireEvent.mouseEnter(document.querySelector('td.name-cell')!);
        await waitFor(() => expect(document.querySelector('.card-tooltip')).not.toBeNull());
        // The popup needs its own way out: on a phone no mouseleave follows the tap.
        const popup = document.querySelector('.card-tooltip') as HTMLElement;
        fireEvent.click(within(popup).getByRole('button', { name: 'Close' }));
        expect(document.querySelector('.card-tooltip')).toBeNull();
    });

    test('marks the sorted column for assistive tech and moves the mark with the sort', async () => {
        render(<PricingPage onBack={() => {}} />);
        await screen.findByRole('button', { name: `Hitters (${HITTERS.length})` });
        const sorted = () => [...document.querySelectorAll('.pricing-table th[aria-sort]')]
            .map(th => [th.textContent, th.getAttribute('aria-sort')]);
        expect(sorted()).toEqual([['Residual ▲', 'ascending']]);
        fireEvent.click(screen.getByText('Actual'));
        expect(sorted()).toEqual([['Actual ▼', 'descending']]);
    });

    test('names each card by player, then the year / edition / number / team that tell same-name cards apart', async () => {
        render(<PricingPage onBack={() => {}} />);
        await screen.findByRole('button', { name: `Hitters (${HITTERS.length})` });
        fireEvent.change(screen.getByPlaceholderText(/Filter by name/), { target: { value: 'alex rodriguez' } });
        const cells = [...document.querySelectorAll('td.name-cell')];
        const arods = HITTERS.filter(h => h.Name === 'Alex Rodriguez');
        expect(cells).toHaveLength(arods.length);
        // The phone layout puts the details on a second line: each part is its own element.
        expect(new Set(cells.map(td => td.querySelector('.pricing-card-player')!.textContent))).toEqual(new Set(['Alex Rodriguez']));
        const details = cells.map(td => td.querySelector('.pricing-card-details')!.textContent!.trim());
        expect(new Set(details).size).toBe(arods.length);
        expect(details).toContain(`'04 UL 104 Yankees`);
        // Read as one line (the desktop layout) the cell is the full card name.
        expect(cells.map(td => td.textContent)).toContain(`Alex Rodriguez '04 UL 104 Yankees`);
    });

    test('opens the card popup at once on a tap of the name cell', async () => {
        render(<PricingPage onBack={() => {}} />);
        await screen.findByRole('button', { name: `Hitters (${HITTERS.length})` });
        // No hover delay: a touch screen gets the popup on the tap itself.
        fireEvent.click(document.querySelector('td.name-cell')!);
        expect(document.querySelector('.card-tooltip')).not.toBeNull();
    });

    test('keeps the card popup open when the pointer moves from the cell onto the backdrop', async () => {
        render(<PricingPage onBack={() => {}} />);
        await screen.findByRole('button', { name: `Hitters (${HITTERS.length})` });
        const nameCell = document.querySelector('td.name-cell')!;
        fireEvent.mouseEnter(nameCell);
        await waitFor(() => expect(document.querySelector('.ct-backdrop')).not.toBeNull());
        // On a narrow screen the backdrop covers the cell the moment it appears.
        fireEvent.mouseLeave(nameCell, { relatedTarget: document.querySelector('.ct-backdrop') });
        expect(document.querySelector('.card-tooltip')).not.toBeNull();
        // Leaving for anything else still closes it, as hover does on desktop.
        fireEvent.mouseLeave(nameCell, { relatedTarget: document.querySelector('.pricing-table thead') });
        expect(document.querySelector('.card-tooltip')).toBeNull();
    });

    test('reports a failed card download with its status and recovers on Retry', async () => {
        const fetchMock = vi.fn(async (url: string) => cardFetch(url));
        fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 503, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as any);
        vi.stubGlobal('fetch', fetchMock);

        render(<PricingPage onBack={() => {}} />);
        const error = await screen.findByText(/Failed to load card data/);
        expect(error.textContent).toContain('HTTP 503');
        expect(error.textContent).not.toContain('Unexpected token');

        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        await screen.findByRole('button', { name: `Hitters (${HITTERS.length})` });
        expect(screen.queryByText(/Failed to load card data/)).toBeNull();
    });

    test('a second click on a column header reverses the sort, also under StrictMode', async () => {
        // StrictMode runs state updaters twice in development, as main.tsx does for the app.
        render(<StrictMode><PricingPage onBack={() => {}} /></StrictMode>);
        await screen.findByRole('button', { name: `Hitters (${HITTERS.length})` });
        const header = () => screen.getByRole('columnheader', { name: /^Actual/ });
        const firstActual = () => Number(document.querySelector('.pricing-table tbody tr td:nth-child(6)')!.textContent);
        const points = HITTERS.map(h => h.Points);

        fireEvent.click(header());
        expect(header().textContent).toBe('Actual ▼');
        expect(firstActual()).toBe(Math.max(...points));

        fireEvent.click(header());
        expect(header().textContent).toBe('Actual ▲');
        expect(firstActual()).toBe(Math.min(...points));
    });
});
