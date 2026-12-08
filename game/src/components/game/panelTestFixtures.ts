/**
 * Minimal GameState / TeamState / PlayerSlot builders for component tests.
 * Only the fields a test cares about need to be passed; everything else
 * gets a harmless default.
 */

import type { GameState, PlayerSlot, TeamState } from '../../engine/gameEngine';

export const LINEUP_SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'CF', 'LF-RF-2', 'DH'] as const;

export function makeHitter(cardId: string, over: Partial<PlayerSlot> = {}): PlayerSlot {
    return {
        cardId, name: cardId, onBase: 10, speed: 12, chart: {}, icons: [],
        imagePath: '', type: 'hitter', positions: [],
        ...over,
    };
}

export function makePitcher(cardId: string, over: Partial<PlayerSlot> = {}): PlayerSlot {
    return {
        cardId, name: cardId, onBase: 0, speed: 0, chart: {}, icons: [],
        imagePath: '', type: 'pitcher', control: 4, ip: 6, role: 'Starter',
        assignedPosition: 'Starter-1',
        ...over,
    };
}

/** A team with nine hitters named `${prefix}1`..`${prefix}9`, one per lineup slot. */
export function makeTeam(prefix: string, over: Partial<TeamState> = {}): TeamState {
    return {
        userId: `${prefix}-user`,
        lineup: LINEUP_SLOTS.map((slot, i) => makeHitter(`${prefix}${i + 1}`, { assignedPosition: slot })),
        pitcher: makePitcher(`${prefix}-sp`),
        bullpen: [],
        bench: [],
        currentBatterIndex: 0,
        runsPerInning: [],
        hits: 0,
        usedPlayers: [],
        iconUsage: {},
        inningsPitched: 0,
        pitcherEntryInning: 1,
        totalInfieldFielding: 0,
        totalOutfieldFielding: 0,
        catcherArm: 0,
        batterStats: {},
        pitcherStats: {},
        ...over,
    };
}

export function makeState(over: Partial<GameState> = {}): GameState {
    return {
        inning: 1,
        halfInning: 'top',
        outs: 0,
        bases: { first: null, second: null, third: null },
        score: { home: 0, away: 0 },
        homeTeam: makeTeam('h'),
        awayTeam: makeTeam('a'),
        phase: 'pre_atbat',
        lastPitchRoll: 0,
        lastPitchTotal: 0,
        lastSwingRoll: 0,
        lastOutcome: null,
        usedPitcherChart: false,
        gameLog: [],
        isOver: false,
        winnerId: null,
        fatiguePenalty: 0,
        controlModifier: 0,
        lastPitchControlMod: 0,
        pendingDpResult: null,
        extraBaseEligible: null,
        pendingExtraBaseResult: null,
        iconPrompt: null,
        subPhaseStep: 'offense_first',
        halfInningClean: true,
        icon20UsedThisInning: false,
        rpActiveInning: null,
        gbOptions: null,
        pendingSteal: null,
        pendingStealResult: null,
        outsBeforeSwing: 0,
        spRoll: null,
        lastRoll: null,
        lastRollType: null,
        ...over,
    };
}
