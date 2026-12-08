/**
 * Web Worker that runs the MLB Showdown simulation off the main thread.
 *
 * Messages:
 *   → from main: { type: 'run'; config: SimConfig; hitters: RawHitter[]; pitchers: RawPitcher[] }
 *   → from main: { type: 'cancel' }
 *   ← from worker: { type: 'progress'; phase: 'icons-on' | 'icons-off'; done: number; total: number; elapsedMs: number }
 *   ← from worker: { type: 'done'; data: SimExportData; seed: string; elapsedMs: number }
 *   ← from worker: { type: 'error'; message: string }
 */

/// <reference lib="webworker" />

import seedrandom from 'seedrandom';
import {
    precomputeRanges, initializePitcher, createHitterStats,
    simulateAtBat, updateHitterStats, updatePitcherStats,
    type IconsMode, type SimConfig, type RawHitter, type RawPitcher,
    type PreparedHitter, type PreparedPitcher, type PitcherState,
} from './simEngine';
import { calculateFinalStats, calculatePitcherFinalStats, type HitterFinal, type PitcherFinal } from './simStats';
import type { SimExportData } from './simHtmlExport';

interface RunMsg {
    type: 'run';
    config: SimConfig;
    hitters: RawHitter[];
    pitchers: RawPitcher[];
}
interface CancelMsg { type: 'cancel' }
type InMsg = RunMsg | CancelMsg;

type PhaseName = 'icons-on' | 'icons-off';

let cancelled = false;

self.onmessage = (e: MessageEvent<InMsg>) => {
    const msg = e.data;
    if (msg.type === 'cancel') { cancelled = true; return; }
    if (msg.type === 'run') {
        cancelled = false;
        try {
            runSimulation(msg);
        } catch (err: any) {
            (self as any).postMessage({ type: 'error', message: err?.message || String(err) });
        }
    }
};

/** A d20 drawing from its own seeded stream. */
function seededDie(seed: string): () => number {
    const rng = seedrandom(seed);
    return () => Math.floor(rng() * 20) + 1;
}

function runPhase(
    hitters: PreparedHitter[], pitchers: PreparedPitcher[],
    config: SimConfig, seed: string, mode: IconsMode,
    phase: PhaseName, startTime: number,
): { hitters: HitterFinal[]; pitchers: PitcherFinal[] } | null {
    const rollDie = seededDie(seed);
    // V rerolls draw from their own stream so they cannot push the icons-on
    // run out of step with the icons-off run that shares its seed.
    const rollReroll = seededDie(`${seed}/reroll`);
    const pitcherData: PitcherState[] = pitchers.map(initializePitcher);
    const hitterResults: HitterFinal[] = [];
    const total = hitters.length;

    let lastPost = 0;
    for (let i = 0; i < total; i++) {
        if (cancelled) return null;
        const hitter = hitters[i];
        const stats = createHitterStats(hitter);

        for (const pitcher of pitcherData) {
            for (let ab = 0; ab < config.AT_BATS_PER_MATCHUP; ab++) {
                const outcome = simulateAtBat(hitter, pitcher, stats, rollDie, mode, rollReroll);
                updateHitterStats(stats, outcome);
                updatePitcherStats(pitcher, outcome, config.WEIGHTS);
            }
        }
        hitterResults.push(calculateFinalStats(stats, config.WEIGHTS));

        const now = Date.now();
        if (now - lastPost > 100 || i === total - 1) {
            (self as any).postMessage({
                type: 'progress',
                phase,
                done: i + 1,
                total,
                elapsedMs: now - startTime,
            });
            lastPost = now;
        }
    }

    const pitcherFinals = calculatePitcherFinalStats(pitcherData, config.WEIGHTS);
    return { hitters: hitterResults, pitchers: pitcherFinals };
}

function runSimulation(msg: RunMsg) {
    const startTime = Date.now();

    const hitters = msg.hitters as PreparedHitter[];
    const pitchers = msg.pitchers as PreparedPitcher[];

    precomputeRanges(hitters, ['SO', 'GB', 'FB', 'W', 'S', 'SPlus', 'DB', 'TR', 'HR']);
    precomputeRanges(pitchers, ['PU', 'SO', 'GB', 'FB', 'W', 'S', 'DB', 'HR']);

    // One seed for both modes, so they draw the same dice and differ only by
    // what the icons do. It goes back to the page so the run can be repeated.
    const seed = msg.config.SEED || String(Date.now());

    const onResults = runPhase(hitters, pitchers, msg.config, seed, 'on', 'icons-on', startTime);
    if (!onResults) return;

    const offResults = runPhase(hitters, pitchers, msg.config, seed, 'off', 'icons-off', startTime);
    if (!offResults) return;

    const data: SimExportData = {
        hittersOn: onResults.hitters,
        pitchersOn: onResults.pitchers,
        hittersOff: offResults.hitters,
        pitchersOff: offResults.pitchers,
    };
    (self as any).postMessage({ type: 'done', data, seed, elapsedMs: Date.now() - startTime });
}

export {};
