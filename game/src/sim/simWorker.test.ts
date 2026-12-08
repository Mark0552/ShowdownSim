/**
 * Tests for the simulation Web Worker, driven through its message protocol.
 * jsdom's window stands in for the worker's global scope: the module installs
 * its handler on `self.onmessage`, and replies are captured from
 * `self.postMessage`.
 */

import { describe, test, expect, vi, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_CONFIG, type RawHitter, type RawPitcher, type SimConfig } from './simEngine';
import type { SimExportData } from './simHtmlExport';

const DATA_DIR = resolve(__dirname, '../../../simulation');
const HITTERS: RawHitter[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'hitters.json'), 'utf8'));
const PITCHERS: RawPitcher[] = JSON.parse(readFileSync(resolve(DATA_DIR, 'pitchers.json'), 'utf8'));

interface DoneMessage { type: 'done'; data: SimExportData; seed: string; elapsedMs: number }

beforeAll(async () => {
    await import('./simWorker');
});

/** Post one 'run' message to the worker and return everything it posted back. */
function run(config: Partial<SimConfig>, hitters: RawHitter[], pitchers: RawPitcher[]) {
    const messages: any[] = [];
    const post = vi.spyOn(self as any, 'postMessage').mockImplementation((msg: unknown) => { messages.push(msg); });
    try {
        (self as any).onmessage({
            data: {
                type: 'run',
                config: { ...DEFAULT_CONFIG, ...config },
                // The worker attaches parsed ranges to the cards it is given.
                hitters: hitters.map(h => ({ ...h })),
                pitchers: pitchers.map(p => ({ ...p })),
            },
        });
    } finally {
        post.mockRestore();
    }
    const done = messages.find(m => m.type === 'done') as DoneMessage | undefined;
    if (!done) throw new Error(`worker did not finish: ${JSON.stringify(messages[messages.length - 1])}`);
    return { messages, done };
}

describe('simWorker', () => {
    test('reports progress for both modes and finishes with all four result sets', () => {
        const { messages, done } = run({ AT_BATS_PER_MATCHUP: 5, SEED: 'worker' }, HITTERS.slice(0, 10), PITCHERS.slice(0, 6));
        const phases = new Set(messages.filter(m => m.type === 'progress').map(m => m.phase));
        expect([...phases].sort()).toEqual(['icons-off', 'icons-on']);
        expect(done.data.hittersOn).toHaveLength(10);
        expect(done.data.hittersOff).toHaveLength(10);
        expect(done.data.pitchersOn).toHaveLength(6);
        expect(done.data.pitchersOff).toHaveLength(6);
        expect(done.data.hittersOn.every(h => h.atBats === 5 * 6)).toBe(true);
    });

    test('reports the seed it was given', () => {
        const { done } = run({ AT_BATS_PER_MATCHUP: 2, SEED: 'given' }, HITTERS.slice(0, 5), PITCHERS.slice(0, 5));
        expect(done.seed).toBe('given');
    });

    test('reports the seed it picked, and that seed reproduces the run', () => {
        const hitters = HITTERS.slice(0, 12);
        const pitchers = PITCHERS.slice(0, 8);
        const first = run({ AT_BATS_PER_MATCHUP: 20, SEED: null }, hitters, pitchers).done;
        expect(first.seed).toMatch(/\S/);
        const again = run({ AT_BATS_PER_MATCHUP: 20, SEED: first.seed }, hitters, pitchers).done;
        expect(again.data).toEqual(first.data);
    });

    test('a 20-icon pitcher keeps its once-an-inning limit from one hitter to the next', () => {
        const ortiz = PITCHERS.filter(p => p.Name === 'Russ Ortiz' && p.Icons === '20');
        expect(ortiz).toHaveLength(1);
        // One at-bat per matchup: every batter the pitcher sees is a new hitter.
        const { done } = run({ AT_BATS_PER_MATCHUP: 1, SEED: 'limits' }, HITTERS.slice(0, 120), ortiz);
        const row = done.data.pitchersOn[0];
        expect(row.battersFaced).toBe(120);
        expect(row.twentyUsed).toBeGreaterThan(0);
        expect(row.twentyUsed).toBeLessThanOrEqual(Math.floor(row.outs / 3) + 1);
    });
});
