import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import type { GameState, PlayerSlot, TeamState } from '../../engine/gameEngine';
import GameBoard from './GameBoard';

vi.mock('../../lib/sounds', () => ({
    playSound: vi.fn(),
    queueSound: vi.fn(),
    preloadSounds: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH'];

function hitter(id: string, slot: string, over: Partial<PlayerSlot> = {}): PlayerSlot {
    const pos = slot.replace(/-\d+$/, '');
    return {
        cardId: id, name: `Hitter ${id}`, onBase: 10, speed: 15, chart: {}, icons: [],
        imagePath: '', type: 'hitter', assignedPosition: slot, fielding: 2, arm: 0,
        positions: pos === 'DH' ? [] : [{ position: pos === 'LF-RF' ? 'LF' : pos, fielding: 2 }],
        ...over,
    };
}

function pitcher(id: string, over: Partial<PlayerSlot> = {}): PlayerSlot {
    return {
        cardId: id, name: `Pitcher ${id}`, onBase: 0, speed: 0, chart: {}, icons: [],
        imagePath: '', type: 'pitcher', control: 4, ip: 7, role: 'Starter',
        ...over,
    };
}

function team(prefix: string, over: Partial<TeamState> = {}): TeamState {
    return {
        userId: `${prefix}-user`,
        lineup: SLOTS.map((slot, i) => hitter(`${prefix}${i + 1}`, slot)),
        pitcher: pitcher(`${prefix}P`),
        bullpen: [], bench: [],
        currentBatterIndex: 0,
        runsPerInning: [0],
        hits: 0,
        usedPlayers: [], iconUsage: {},
        inningsPitched: 0, pitcherEntryInning: 1,
        totalInfieldFielding: 8, totalOutfieldFielding: 6, catcherArm: 3,
        batterStats: {}, pitcherStats: {},
        ...over,
    };
}

function makeState(over: Partial<GameState> = {}): GameState {
    return {
        inning: 1, halfInning: 'top', outs: 0,
        bases: { first: null, second: null, third: null },
        score: { home: 0, away: 0 },
        homeTeam: team('h'), awayTeam: team('a'),
        phase: 'pitch',
        lastPitchRoll: 0, lastPitchTotal: 0, lastSwingRoll: 0,
        lastOutcome: null, usedPitcherChart: false,
        gameLog: [], isOver: false, winnerId: null,
        fatiguePenalty: 0, controlModifier: 0, lastPitchControlMod: 0,
        pendingDpResult: null, extraBaseEligible: null, pendingExtraBaseResult: null,
        iconPrompt: null, subPhaseStep: null,
        halfInningClean: true, icon20UsedThisInning: false, rpActiveInning: null,
        rollSequence: 0, iconChangeSequence: 0,
        gbOptions: null, pendingSteal: null, pendingStealResult: null,
        outsBeforeSwing: 0, spRoll: null, lastRoll: null, lastRollType: null,
        ...over,
    };
}

const NO_MOVEMENTS: never[] = [];

function boardProps(state: GameState, over: Partial<Parameters<typeof GameBoard>[0]> = {}) {
    return {
        state, myRole: 'home' as const, isMyTurn: true, onAction: vi.fn(),
        homeName: 'Home', awayName: 'Away', pendingMovements: NO_MOVEMENTS,
        ...over,
    };
}

function setViewport(mobile: boolean) {
    window.matchMedia = ((query: string) => ({
        matches: mobile, media: query,
        addEventListener: () => {}, removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
    vi.useFakeTimers();
    setViewport(false);
});

afterEach(() => {
    vi.useRealTimers();
});

// ---------------------------------------------------------------------------

describe('GameBoard loading guard', () => {
    it('survives a partial state being followed by a full play state', () => {
        const partial = { ...makeState(), awayTeam: undefined, homeTeam: undefined } as unknown as GameState;
        const { rerender, container } = render(<GameBoard {...boardProps(partial)} />);
        expect(container.textContent).toContain('Loading game state');

        // The board proper calls dozens of hooks; the guard must not sit in
        // front of them inside the same component.
        expect(() => rerender(<GameBoard {...boardProps(makeState())} />)).not.toThrow();
        expect(container.querySelector('svg.game-board-svg')).not.toBeNull();

        expect(() => rerender(<GameBoard {...boardProps(partial)} />)).not.toThrow();
        expect(container.textContent).toContain('Loading game state');
    });
});
