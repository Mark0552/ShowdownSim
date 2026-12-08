/**
 * Component tests for the Simulation page. The card fetch and the Web Worker
 * are replaced with in-test stand-ins; the results the fake worker "returns"
 * come from the real engine run on a slice of the real catalog.
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import seedrandom from 'seedrandom';
import SimulationPage from './SimulationPage';
import {
    DEFAULT_CONFIG, precomputeRanges, initializePitcher, createHitterStats,
    simulateAtBat, updateHitterStats, updatePitcherStats,
    type RawHitter, type RawPitcher, type PreparedHitter, type PreparedPitcher, type IconsMode,
} from '../sim/simEngine';
import { calculateFinalStats, calculatePitcherFinalStats } from '../sim/simStats';
import type { SimExportData } from '../sim/simHtmlExport';

const DATA_DIR = resolve(__dirname, '../../../simulation');
const ALL_HITTERS: RawHitter[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'hitters.json'), 'utf8'));
const ALL_PITCHERS: RawPitcher[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'pitchers.json'), 'utf8'));
const HITTERS = ALL_HITTERS.slice(0, 16);
const PITCHERS = [
    ...ALL_PITCHERS.filter(p => p.Position === 'Starter').slice(0, 3),
    ...ALL_PITCHERS.filter(p => p.Position === 'Reliever').slice(0, 3),
];

function simulate(mode: IconsMode) {
    const hitters = HITTERS.map(h => ({ ...h })) as PreparedHitter[];
    const pitchers = PITCHERS.map(p => ({ ...p })) as PreparedPitcher[];
    precomputeRanges(hitters, ['SO', 'GB', 'FB', 'W', 'S', 'SPlus', 'DB', 'TR', 'HR']);
    precomputeRanges(pitchers, ['PU', 'SO', 'GB', 'FB', 'W', 'S', 'DB', 'HR']);
    const rng = seedrandom('page-test');
    const rollDie = () => Math.floor(rng() * 20) + 1;
    const pitcherStates = pitchers.map(initializePitcher);
    const hitterFinals = hitters.map(hitter => {
        const stats = createHitterStats(hitter);
        for (const pitcher of pitcherStates) {
            for (let ab = 0; ab < 30; ab++) {
                const outcome = simulateAtBat(hitter, pitcher, stats, rollDie, mode);
                updateHitterStats(stats, outcome);
                updatePitcherStats(pitcher, outcome, DEFAULT_CONFIG.WEIGHTS);
            }
        }
        return calculateFinalStats(stats, DEFAULT_CONFIG.WEIGHTS);
    });
    return { hitters: hitterFinals, pitchers: calculatePitcherFinalStats(pitcherStates) };
}

const on = simulate('on');
const off = simulate('off');
const RESULTS: SimExportData = {
    hittersOn: on.hitters, pitchersOn: on.pitchers,
    hittersOff: off.hitters, pitchersOff: off.pitchers,
};

/** Stand-in for the simulation worker: records what the page posts and lets the test answer. */
class FakeWorker {
    static instances: FakeWorker[] = [];
    onmessage: ((e: MessageEvent) => void) | null = null;
    onerror: ((e: ErrorEvent) => void) | null = null;
    posted: any[] = [];
    terminated = false;
    constructor() { FakeWorker.instances.push(this); }
    postMessage(msg: unknown) { this.posted.push(msg); }
    terminate() { this.terminated = true; }
    reply(data: unknown) { this.onmessage?.({ data } as MessageEvent); }
}

function okJson(body: unknown) {
    return { ok: true, status: 200, json: async () => body };
}

/** Serve the two card files; anything else is a test bug. */
function cardFetch(url: string) {
    if (url.endsWith('hitters.json')) return okJson(HITTERS);
    if (url.endsWith('pitchers.json')) return okJson(PITCHERS);
    throw new Error(`unexpected fetch: ${url}`);
}

/** Load the page, press Run and let the fake worker finish with RESULTS. */
async function runToResults(seed = 'abc123') {
    render(<SimulationPage onBack={() => {}} />);
    const runButton = await screen.findByRole('button', { name: 'Run Simulation' });
    await waitFor(() => expect(runButton).toHaveProperty('disabled', false));
    fireEvent.click(runButton);
    const worker = FakeWorker.instances[FakeWorker.instances.length - 1];
    worker.reply({ type: 'done', data: RESULTS, seed, elapsedMs: 1234 });
    await screen.findByText(/Simulation complete/);
    return worker;
}

beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => cardFetch(url)));
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('SimulationPage', () => {
    test('sends the cards to the worker and shows its results', async () => {
        const worker = await runToResults();
        expect(worker.posted).toHaveLength(1);
        expect(worker.posted[0].type).toBe('run');
        expect(worker.posted[0].hitters).toHaveLength(HITTERS.length);
        expect(worker.posted[0].pitchers).toHaveLength(PITCHERS.length);
        screen.getByRole('button', { name: `All Hitters (${HITTERS.length})` });
        expect(document.querySelectorAll('.sim-table tbody tr')).toHaveLength(HITTERS.length);
    });

    test('names each card by player, then the year / edition / number / team that tell same-name cards apart', async () => {
        await runToResults();
        const cells = [...document.querySelectorAll('td.sim-name-cell')];
        const full = (h: RawHitter) => `${h.Name} ${h['Yr.']} ${h.Ed} ${h['#']} ${h.Team}`;
        // Read as one line (the desktop layout) each cell is still the full card name.
        expect(new Set(cells.map(td => td.textContent))).toEqual(new Set(HITTERS.map(full)));
        // The phone layout puts the details on a second line: each part is its own element.
        for (const td of cells) {
            const h = HITTERS.find(x => full(x) === td.textContent)!;
            expect(td.querySelector('.sim-card-player')!.textContent).toBe(h.Name);
            expect(td.querySelector('.sim-card-details')!.textContent!.trim()).toBe(`${h['Yr.']} ${h.Ed} ${h['#']} ${h.Team}`);
        }
    });

    test('opens a card popup from a name cell and closes it from its own button', async () => {
        await runToResults();
        const nameCell = document.querySelector('td.sim-name-cell')!;
        fireEvent.mouseEnter(nameCell);
        await waitFor(() => expect(document.querySelector('.card-tooltip')).not.toBeNull());
        // The popup needs its own way out: on a phone no mouseleave follows the tap.
        const popup = document.querySelector('.card-tooltip') as HTMLElement;
        fireEvent.click(within(popup).getByRole('button', { name: 'Close' }));
        expect(document.querySelector('.card-tooltip')).toBeNull();
    });

    test('opens the card popup at once on a tap of the name cell', async () => {
        await runToResults();
        // No hover delay: a touch screen gets the popup on the tap itself.
        fireEvent.click(document.querySelector('td.sim-name-cell')!);
        expect(document.querySelector('.card-tooltip')).not.toBeNull();
    });

    test('closes the card popup when the backdrop is tapped', async () => {
        await runToResults();
        fireEvent.mouseEnter(document.querySelector('td.sim-name-cell')!);
        await waitFor(() => expect(document.querySelector('.ct-backdrop')).not.toBeNull());
        fireEvent.click(document.querySelector('.ct-backdrop')!);
        expect(document.querySelector('.card-tooltip')).toBeNull();
    });

    test('keeps the card popup open when the pointer moves from the cell onto the backdrop', async () => {
        await runToResults();
        const nameCell = document.querySelector('td.sim-name-cell')!;
        fireEvent.mouseEnter(nameCell);
        await waitFor(() => expect(document.querySelector('.ct-backdrop')).not.toBeNull());
        // On a narrow screen the backdrop covers the cell the moment it appears.
        fireEvent.mouseLeave(nameCell, { relatedTarget: document.querySelector('.ct-backdrop') });
        expect(document.querySelector('.card-tooltip')).not.toBeNull();
        // Leaving for anything else still closes it, as hover does on desktop.
        fireEvent.mouseLeave(nameCell, { relatedTarget: document.querySelector('.sim-table thead') });
        expect(document.querySelector('.card-tooltip')).toBeNull();
    });

    test('Cancel terminates the worker and returns to the idle state', async () => {
        render(<SimulationPage onBack={() => {}} />);
        const runButton = await screen.findByRole('button', { name: 'Run Simulation' });
        await waitFor(() => expect(runButton).toHaveProperty('disabled', false));
        fireEvent.click(runButton);
        const worker = FakeWorker.instances[FakeWorker.instances.length - 1];
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(worker.terminated).toBe(true);
        // Terminating is the whole protocol: the worker is never sent a cancel message.
        expect(worker.posted.map(m => m.type)).toEqual(['run']);
        screen.getByRole('button', { name: 'Run Simulation' });
    });

    test('lists the All Hitters tab in the order of the Val it displays', async () => {
        await runToResults();
        const ratings = [...document.querySelectorAll('.sim-table tbody tr td:first-child')].map(td => Number(td.textContent));
        expect(ratings).toHaveLength(HITTERS.length);
        expect(ratings).toEqual([...ratings].sort((a, b) => b - a));
    });

    test('marks Val as the sorted column before any header is clicked, and flips it on the first click', async () => {
        await runToResults();
        const val = () => document.querySelector('.sim-table thead th')!;
        expect(val().textContent).toBe('Val ▼');
        fireEvent.click(val());
        expect(val().textContent).toBe('Val ▲');
        const ratings = [...document.querySelectorAll('.sim-table tbody tr td:first-child')].map(td => Number(td.textContent));
        expect(ratings).toEqual([...ratings].sort((a, b) => a - b));
    });

    test('tells assistive tech which column is sorted and explains the columns without hover', async () => {
        await runToResults();
        const sorted = [...document.querySelectorAll('.sim-table thead th[aria-sort]')];
        expect(sorted.map(th => [th.textContent, th.getAttribute('aria-sort')])).toEqual([['Val ▼', 'descending']]);
        // The header tooltips (title) never show on a touch screen; the guide lists them.
        const guide = document.querySelector('details.sim-legend')!;
        expect(guide.querySelector('summary')!.textContent).toBe('Column guide');
        const terms = [...guide.querySelectorAll('dt')].map(dt => dt.textContent);
        expect(terms).toContain('Val');
        expect(terms).toContain('OPS±');
    });

    test('sends a typed seed to the worker and shows the seed the run used', async () => {
        render(<SimulationPage onBack={() => {}} />);
        const runButton = await screen.findByRole('button', { name: 'Run Simulation' });
        await waitFor(() => expect(runButton).toHaveProperty('disabled', false));
        fireEvent.change(screen.getByLabelText(/Seed/), { target: { value: ' my-seed ' } });
        fireEvent.click(runButton);
        const worker = FakeWorker.instances[FakeWorker.instances.length - 1];
        expect(worker.posted[0].config.SEED).toBe('my-seed');
        worker.reply({ type: 'done', data: RESULTS, seed: 'my-seed', elapsedMs: 10 });
        await screen.findByText(/seed “my-seed”/);
    });

    test('leaves the seed to the worker when the field is blank', async () => {
        const worker = await runToResults('picked-by-worker');
        expect(worker.posted[0].config.SEED).toBeNull();
        screen.getByText(/seed “picked-by-worker”/);
    });

    test('reports a failed card download with its status and recovers on Retry', async () => {
        const fetchMock = vi.fn(async (url: string) => cardFetch(url));
        fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 404, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as any);
        vi.stubGlobal('fetch', fetchMock);

        render(<SimulationPage onBack={() => {}} />);
        const error = await screen.findByText(/Failed to load card data/);
        expect(error.textContent).toContain('HTTP 404');
        expect(error.textContent).not.toContain('Unexpected token');
        expect(screen.getByRole('button', { name: 'Run Simulation' })).toHaveProperty('disabled', true);

        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Run Simulation' })).toHaveProperty('disabled', false));
        expect(screen.queryByText(/Failed to load card data/)).toBeNull();
    });
});
