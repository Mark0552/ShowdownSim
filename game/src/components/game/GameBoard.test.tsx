import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, fireEvent } from '@testing-library/react';
import type { DpResult, GameState, PlayerSlot, TeamState } from '../../engine/gameEngine';
import GameBoard, { describeRoll, resolveRollType, runnerPathPoint } from './GameBoard';
import { playSound } from '../../lib/sounds';
import { BASE_COORDS } from './Diamond';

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
        usedPlayers: [], iconUsage: {},
        pitcherEntryInning: 1,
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

/** The board hands ActionButtons `isMyTurn && !diceAnimating`, so "it is my
 *  turn but I see a waiting message" means the dice freeze is still on. */
const frozenOnMobile = (c: HTMLElement) => c.querySelector('.gb-m-actions-wait') !== null;
const frozenOnDesktop = (c: HTMLElement) => /Pitcher rolling|Batter swinging|Waiting for/.test(c.textContent || '');

describe('dice freeze', () => {
    const afterSpRoll = () => makeState({ phase: 'pitch', spRoll: 13, lastRoll: 13, lastRollType: 'sp', rollSequence: 1 });

    it('mobile: releases after the starting-pitcher roll has spun in the home box', () => {
        setViewport(true);
        const { container } = render(<GameBoard {...boardProps(afterSpRoll())} />);
        expect(frozenOnMobile(container)).toBe(true);
        expect(container.querySelector('.gb-m-side-bot .gb-m-sb-roll .label')?.textContent).toBe('STARTERS');

        act(() => { vi.advanceTimersByTime(1300); });
        expect(frozenOnMobile(container)).toBe(false);
        expect(container.querySelector('.gb-m-act-btn-label')?.textContent).toBe('ROLL PITCH');
        expect(container.querySelector('.gb-m-side-bot .gb-m-sb-roll .roll-big')?.textContent).toBe('13');
    });

    it('mobile: holds the settled value on screen before a roll that ends the at-bat clears the boxes', () => {
        setViewport(true);
        // I bat (away, top of the inning): the pitch lands in the opponent's
        // box, my swing in mine.
        const pitch = makeState({
            phase: 'swing', lastRoll: 12, lastRollType: 'pitch', lastPitchRoll: 12, lastPitchTotal: 16,
            usedPitcherChart: true, rollSequence: 1,
        });
        const { container, rerender } = render(<GameBoard {...boardProps(pitch, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1300); });
        expect(container.querySelector('.gb-m-side-top .gb-m-sb-roll .label')?.textContent).toBe('PITCH');

        // Strikeout: the same update advances the batter.
        const strikeout = makeState({
            phase: 'pitch', outs: 1, lastRoll: 3, lastRollType: 'swing', lastPitchRoll: 12, lastPitchTotal: 16,
            lastSwingRoll: 3, lastOutcome: 'SO', usedPitcherChart: true, rollSequence: 2,
            awayTeam: team('a', { currentBatterIndex: 1 }),
        });
        rerender(<GameBoard {...boardProps(strikeout, { myRole: 'away' })} />);
        const myBox = () => container.querySelector('.gb-m-side-bot .gb-m-sb-roll');

        act(() => { vi.advanceTimersByTime(600); });
        expect(myBox()?.querySelector('.roll-big')?.textContent).toBe('3');
        expect(myBox()?.classList.contains('spinning')).toBe(false);
        act(() => { vi.advanceTimersByTime(699); });
        expect(myBox()?.querySelector('.roll-big')?.textContent).toBe('3');
        expect(container.querySelector('.gb-m-sb-result .outcome')).toBeNull();

        // Completion: the board unfreezes, the at-bat is over, the outcome shows.
        act(() => { vi.advanceTimersByTime(1); });
        expect(myBox()?.classList.contains('empty')).toBe(true);
        expect(container.querySelector('.gb-m-sb-result .outcome')?.textContent).toBe('STRIKEOUT');
    });

    it('mobile: releases on its own when no box draws the roll', () => {
        setViewport(true);
        const state = makeState({ phase: 'pitch', lastRoll: 7, lastRollType: 'coin_flip' as never, rollSequence: 1 });
        const { container } = render(<GameBoard {...boardProps(state)} />);
        expect(container.querySelectorAll('.gb-m-sb-roll.empty')).toHaveLength(2);

        act(() => { vi.advanceTimersByTime(2000); });
        expect(frozenOnMobile(container)).toBe(true);
        act(() => { vi.advanceTimersByTime(1000); });
        expect(frozenOnMobile(container)).toBe(false);
    });

    it('desktop: releases on its own when the spinner unmounts mid-spin', () => {
        const pitch = makeState({ phase: 'swing', lastRoll: 12, lastRollType: 'pitch', lastPitchRoll: 12, lastPitchTotal: 16, rollSequence: 1 });
        const { container, rerender } = render(<GameBoard {...boardProps(pitch, { myRole: 'away' })} />);
        expect(frozenOnDesktop(container)).toBe(true);

        // An intentional walk clears lastRoll, which unmounts the spinner
        // before it can report completion.
        act(() => { vi.advanceTimersByTime(500); });
        const walked = makeState({ phase: 'swing', lastRoll: null, lastRollType: null, rollSequence: 1 });
        rerender(<GameBoard {...boardProps(walked, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1500); });
        expect(frozenOnDesktop(container)).toBe(true);
        act(() => { vi.advanceTimersByTime(1000); });
        expect(frozenOnDesktop(container)).toBe(false);
    });

    it('desktop: a normal roll releases when the spinner finishes, not at the failsafe', () => {
        const pitch = makeState({ phase: 'swing', lastRoll: 12, lastRollType: 'pitch', lastPitchRoll: 12, lastPitchTotal: 16, rollSequence: 1 });
        const { container } = render(<GameBoard {...boardProps(pitch, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1499); });
        expect(frozenOnDesktop(container)).toBe(true);
        act(() => { vi.advanceTimersByTime(1); });
        expect(frozenOnDesktop(container)).toBe(false);
    });
});

describe('pitch readout after an inning-ending swing', () => {
    // I bat (away) in the top of the 1st against a control-5 pitcher. The
    // pitch beats my OB 10, and I strike out for the third out — the same
    // update moves on to the bottom half: an OB-13 home hitter against the
    // away team's control-2 pitcher.
    const pitch = makeState({
        outs: 2, phase: 'swing', lastRoll: 12, lastRollType: 'pitch', lastPitchRoll: 12, lastPitchTotal: 17,
        usedPitcherChart: true, rollSequence: 1,
        homeTeam: team('h', { pitcher: pitcher('hP', { control: 5 }) }),
    });
    const thirdOut = makeState({
        halfInning: 'bottom', outs: 0, phase: 'pitch', lastRoll: 3, lastRollType: 'swing', lastPitchRoll: 12,
        lastPitchTotal: 17, lastSwingRoll: 3, lastOutcome: 'SO', usedPitcherChart: true, rollSequence: 2,
        homeTeam: team('h', {
            pitcher: pitcher('hP', { control: 5 }),
            lineup: SLOTS.map((slot, i) => hitter(`h${i + 1}`, slot, { onBase: 13 })),
        }),
        awayTeam: team('a', { currentBatterIndex: 1, pitcher: pitcher('aP', { control: 2 }) }),
    });
    const RED = '#e94560';

    it('desktop: keeps the pitch equation, OB and colours of the at-bat that was played', () => {
        const { container, rerender } = render(<GameBoard {...boardProps(pitch, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1500); });
        rerender(<GameBoard {...boardProps(thirdOut, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1500); });

        const texts = Array.from(container.querySelectorAll('svg.game-board-svg text')).map(t => t.textContent);
        expect(texts).toContain('12 + 5(C) = 17');
        expect(texts).toContain('> OB 10');
        // Pitcher's advantage against me: red, as it was when the pitch landed.
        expect(texts).toContain('PITCHER ADVANTAGE');
        expect(container.querySelector('rect[width="356"]')?.getAttribute('fill')).toBe(RED);
    });

    it('desktop: still names the RP bonus after the half-inning ends and resets it', () => {
        const rpPitch = { ...pitch, lastPitchTotal: 20, lastPitchControlMod: 3, controlModifier: 3 };
        const rpThirdOut = { ...thirdOut, lastPitchTotal: 20, lastPitchControlMod: 3, controlModifier: 0 };
        const { container, rerender } = render(<GameBoard {...boardProps(rpPitch, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1500); });
        rerender(<GameBoard {...boardProps(rpThirdOut, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1500); });

        const texts = Array.from(container.querySelectorAll('svg.game-board-svg text')).map(t => t.textContent);
        expect(texts).toContain('12 + 5(C) + 3(RP) = 20');
    });

    it('mobile: the advantage indicator does not change sides while the swing is still spinning', () => {
        setViewport(true);
        const { container, rerender } = render(<GameBoard {...boardProps(pitch, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1300); });
        const adv = () => container.querySelector('.gb-m-sb-result .adv');
        expect(adv()?.textContent).toBe('PITCHER ADV');
        expect(adv()?.classList.contains('bad')).toBe(true);

        rerender(<GameBoard {...boardProps(thirdOut, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(700); });
        expect(adv()?.textContent).toBe('PITCHER ADV');
        expect(adv()?.classList.contains('bad')).toBe(true);
    });
});

describe('inning-ending defensive plays on mobile', () => {
    // The server keeps the play's pending result through the half-inning
    // flip (it is cleared by the next pitch), so the board can still show
    // what ended the inning.
    const before = makeState({
        outs: 1, phase: 'gb_decision', lastRoll: 4, lastRollType: 'swing', lastSwingRoll: 4, lastOutcome: 'GB',
        rollSequence: 1, bases: { first: 'a1', second: null, third: null },
        awayTeam: team('a', { currentBatterIndex: 1 }),
    });

    it('shows the double play that ended the half in the fielding team\'s box', () => {
        setViewport(true);
        const { container, rerender } = render(<GameBoard {...boardProps(before)} />);
        act(() => { vi.advanceTimersByTime(1300); });

        const doublePlay = makeState({
            halfInning: 'bottom', outs: 0, phase: 'pitch', lastRoll: 11, lastRollType: 'fielding', lastOutcome: 'GB',
            rollSequence: 2, awayTeam: team('a', { currentBatterIndex: 2 }),
            pendingDpResult: { roll: 11, defenseTotal: 19, offenseSpeed: 15, isDP: true, goldGloveUsed: false, choice: 'dp' },
        });
        rerender(<GameBoard {...boardProps(doublePlay)} />);

        // Home fielded the top half: its roll, in my (bottom) box, with the
        // math on show while the settled value is held.
        act(() => { vi.advanceTimersByTime(700); });
        const myBox = container.querySelector('.gb-m-side-bot .gb-m-sb-roll');
        expect(myBox?.querySelector('.label')?.textContent).toBe('FIELD');
        expect(myBox?.querySelector('.eq')?.textContent).toBe('+ 8(IF)');
        expect(myBox?.querySelector('.vs')?.textContent).toBe('vs SPD 15');

        act(() => { vi.advanceTimersByTime(600); });
        const outcome = container.querySelector('.gb-m-sb-result .outcome');
        expect(outcome?.textContent).toBe('DOUBLE PLAY');
        expect(outcome?.classList.contains('good')).toBe(true);
    });

    it('plays the double play\'s sound once, after the dice, though its result outlives the half', () => {
        setViewport(true);
        const { rerender } = render(<GameBoard {...boardProps(before)} />);
        act(() => { vi.advanceTimersByTime(1300); });
        vi.mocked(playSound).mockClear();
        const outs = () => vi.mocked(playSound).mock.calls.filter(([name]) => name === 'out').length;

        const doublePlay = makeState({
            halfInning: 'bottom', outs: 0, phase: 'defense_setup', lastRoll: 11, lastRollType: 'fielding', lastOutcome: 'GB',
            rollSequence: 2, awayTeam: team('a', { currentBatterIndex: 2 }),
            pendingDpResult: { roll: 11, defenseTotal: 19, offenseSpeed: 15, isDP: true, goldGloveUsed: false, choice: 'dp' },
        });
        rerender(<GameBoard {...boardProps(doublePlay)} />);
        expect(outs()).toBe(0);
        act(() => { vi.advanceTimersByTime(1300); });
        expect(outs()).toBe(1);

        // The new half goes on with the result still in the state.
        rerender(<GameBoard {...boardProps({ ...doublePlay, phase: 'pre_atbat' })} />);
        rerender(<GameBoard {...boardProps({ ...doublePlay, phase: 'pitch' })} />);
        expect(outs()).toBe(1);
    });

    it('shows a caught stealing that ended the half', () => {
        setViewport(true);
        const stealing = makeState({
            outs: 2, phase: 'steal_resolve', rollSequence: 1, bases: { first: 'a1', second: null, third: null },
            awayTeam: team('a', { currentBatterIndex: 1 }),
        });
        const { container, rerender } = render(<GameBoard {...boardProps(stealing, { myRole: 'away' })} />);
        const caught = makeState({
            halfInning: 'bottom', outs: 0, phase: 'pitch', lastRoll: 16, lastRollType: 'steal', rollSequence: 2,
            awayTeam: team('a', { currentBatterIndex: 1 }),
            pendingStealResult: { runnerId: 'a1', runnerName: 'Hitter a1', roll: 16, defenseTotal: 19, runnerSpeed: 15, safe: false, goldGloveUsed: false },
        });
        rerender(<GameBoard {...boardProps(caught, { myRole: 'away' })} />);

        // The away player was running: the catcher's throw is the opponent's roll.
        act(() => { vi.advanceTimersByTime(700); });
        const oppBox = container.querySelector('.gb-m-side-top .gb-m-sb-roll');
        expect(oppBox?.querySelector('.label')?.textContent).toBe('CATCH');
        expect(oppBox?.querySelector('.total-big')?.textContent).toBe('= 19');

        act(() => { vi.advanceTimersByTime(600); });
        const outcome = container.querySelector('.gb-m-sb-result .outcome');
        expect(outcome?.textContent).toBe('CAUGHT STEALING');
        expect(outcome?.classList.contains('bad')).toBe(true);
    });
});

describe('desktop dice panel says what the play came to', () => {
    const svgTexts = (c: HTMLElement) => Array.from(c.querySelectorAll('svg.game-board-svg text')).map(t => t.textContent);

    it('shows a double play\'s math and result once the die settles', () => {
        const before = makeState({
            outs: 0, phase: 'gb_decision', lastRoll: 4, lastRollType: 'swing', lastSwingRoll: 4, lastOutcome: 'GB',
            rollSequence: 1, bases: { first: 'a1', second: null, third: null },
        });
        const { container, rerender } = render(<GameBoard {...boardProps(before)} />);
        act(() => { vi.advanceTimersByTime(1500); });

        const doublePlay = makeState({
            outs: 2, phase: 'pre_atbat', lastRoll: 11, lastRollType: 'fielding', lastOutcome: 'GB', rollSequence: 2,
            awayTeam: team('a', { currentBatterIndex: 1 }),
            pendingDpResult: { roll: 11, defenseTotal: 19, offenseSpeed: 15, isDP: true, goldGloveUsed: false, choice: 'dp' },
        });
        rerender(<GameBoard {...boardProps(doublePlay)} />);
        act(() => { vi.advanceTimersByTime(500); });
        expect(svgTexts(container)).not.toContain('DOUBLE PLAY');

        act(() => { vi.advanceTimersByTime(1000); });
        expect(svgTexts(container)).toEqual(expect.arrayContaining(['11 + 8(IF) = 19', 'vs SPD 15', 'DOUBLE PLAY']));
        // Good for me: I field (home) in the top half.
        expect(container.querySelector('rect[width="356"]')?.getAttribute('fill')).toBe('#4ade80');
    });

    it('tints a ground ball still to be fielded for the fielding side', () => {
        // Bottom half: home bats, I (away) field.
        const pitch = makeState({
            halfInning: 'bottom', phase: 'swing', lastRoll: 19, lastRollType: 'pitch', lastPitchRoll: 19,
            lastPitchTotal: 24, usedPitcherChart: true, rollSequence: 1,
        });
        const groundBall = makeState({
            halfInning: 'bottom', phase: 'gb_decision', lastRoll: 13, lastRollType: 'swing', lastPitchRoll: 19,
            lastPitchTotal: 24, lastSwingRoll: 13, lastOutcome: 'GB', usedPitcherChart: true, rollSequence: 2,
            bases: { first: 'h1', second: null, third: null },
        });
        const { container, rerender } = render(<GameBoard {...boardProps(pitch, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1500); });
        rerender(<GameBoard {...boardProps(groundBall, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1500); });
        const gb = Array.from(container.querySelectorAll('svg.game-board-svg text')).find(t => t.textContent === 'GROUND BALL');
        expect(gb?.getAttribute('fill')).toBe('#4ade80');
    });

    it('puts the swing\'s outcome under its die', () => {
        const pitch = makeState({ phase: 'swing', lastRoll: 2, lastRollType: 'pitch', lastPitchRoll: 2, lastPitchTotal: 6, rollSequence: 1 });
        const homeRun = makeState({
            phase: 'pitch', lastRoll: 20, lastRollType: 'swing', lastPitchRoll: 2, lastPitchTotal: 6, lastSwingRoll: 20,
            lastOutcome: 'HR', rollSequence: 2, score: { home: 0, away: 1 },
            awayTeam: team('a', { currentBatterIndex: 1, runsPerInning: [1] }),
        });
        const { container, rerender } = render(<GameBoard {...boardProps(pitch, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1500); });
        rerender(<GameBoard {...boardProps(homeRun, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1500); });
        const hr = Array.from(container.querySelectorAll('svg.game-board-svg text')).find(t => t.textContent === 'HOME RUN!');
        expect(hr?.getAttribute('fill')).toBe('#4ade80');
        expect(svgTexts(container)).toContain('HITTER ADVANTAGE');
    });
});

describe('scoreboard during a scoring roll', () => {
    const pitch = makeState({
        phase: 'swing', lastRoll: 2, lastRollType: 'pitch', lastPitchRoll: 2, lastPitchTotal: 6, rollSequence: 1,
    });
    const homeRun = makeState({
        phase: 'pitch', lastRoll: 20, lastRollType: 'swing', lastPitchRoll: 2, lastPitchTotal: 6, lastSwingRoll: 20,
        lastOutcome: 'HR', rollSequence: 2, score: { home: 0, away: 1 },
        awayTeam: team('a', { currentBatterIndex: 1, runsPerInning: [1] }),
    });

    it.each([
        ['mobile', true, (c: HTMLElement) => c.querySelector('.gb-m-sb-table tbody tr td:nth-child(2)')],
        // First 14px Arial cell in the board SVG is the away team's 1st inning.
        ['desktop', false, (c: HTMLElement) => c.querySelector('svg.game-board-svg text[font-size="14"][font-family="Arial"]')],
    ] as const)('%s: the inning cell waits for the dice like the run total does', (_name, mobile, awayFirstInning) => {
        setViewport(mobile);
        const { container, rerender } = render(<GameBoard {...boardProps(pitch)} />);
        act(() => { vi.advanceTimersByTime(1500); });
        expect(awayFirstInning(container)?.textContent).toBe('0');

        rerender(<GameBoard {...boardProps(homeRun)} />);
        act(() => { vi.advanceTimersByTime(500); });
        expect(awayFirstInning(container)?.textContent).toBe('0');

        act(() => { vi.advanceTimersByTime(1000); });
        expect(awayFirstInning(container)?.textContent).toBe('1');
    });
});

describe('log overlays during a roll', () => {
    const pitch = makeState({
        phase: 'swing', lastRoll: 2, lastRollType: 'pitch', lastPitchRoll: 2, lastPitchTotal: 6, rollSequence: 1,
        gameLog: ['Pitch: 2 + 4 = 6 vs OB 10 -> Hitter a1\'s chart'],
    });
    const homeRun = makeState({
        phase: 'pitch', lastRoll: 20, lastRollType: 'swing', lastPitchRoll: 2, lastPitchTotal: 6, lastSwingRoll: 20,
        lastOutcome: 'HR', rollSequence: 2, score: { home: 0, away: 1 },
        awayTeam: team('a', { currentBatterIndex: 1, runsPerInning: [1] }),
        gameLog: [...pitch.gameLog, 'Swing: 20 -> HR', 'HOME RUN! Hitter a1'],
    });

    it.each([['GAME LOG', '.game-log-entries'], ['DICE ROLLS', '.overlay-panel']] as const)(
        'mobile: %s does not show the play before the die settles', (button, panel) => {
            setViewport(true);
            const { container, rerender } = render(<GameBoard {...boardProps(pitch)} />);
            act(() => { vi.advanceTimersByTime(1300); });
            fireEvent.click(container.querySelector('.gb-m-sb-menu-btn')!);
            fireEvent.click(Array.from(container.querySelectorAll('.gb-m-menu-btn')).find(b => b.textContent === button)!);
            const shown = () => container.querySelector(panel)?.textContent || '';
            expect(shown()).not.toContain('20');

            rerender(<GameBoard {...boardProps(homeRun)} />);
            act(() => { vi.advanceTimersByTime(600); });
            expect(shown()).not.toContain('20');

            act(() => { vi.advanceTimersByTime(700); });
            expect(shown()).toContain('20');
        },
    );
});

describe('runnerPathPoint', () => {
    const path = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];

    it('holds the first base for a frame stamped before the animation began', () => {
        // The first requestAnimationFrame timestamp can predate the
        // performance.now() taken when the animation started.
        expect(runnerPathPoint(path, -8, 1000)).toEqual({ point: { x: 0, y: 0 }, progress: 0 });
    });

    it('walks the waypoints and stops on the last one', () => {
        expect(runnerPathPoint(path, 500, 1000).point).toEqual({ x: 100, y: 0 });
        expect(runnerPathPoint(path, 1000, 1000)).toEqual({ point: { x: 100, y: 100 }, progress: 1 });
        expect(runnerPathPoint(path, 1400, 1000).point).toEqual({ x: 100, y: 100 });
    });
});

describe('runner animation overlay', () => {
    const overlayCard = (c: HTMLElement) => c.querySelector('rect[width="70"][height="100"]');
    const move = (fromBase: string, toBase: string, segments: number) =>
        [{ cardId: 'a1', imagePath: '', fromBase, toBase, segments }];

    it.each([['desktop', false], ['mobile', true]] as const)(
        '%s: a second movement for the same runner starts from his new base', (_name, mobile) => {
            setViewport(mobile);
            const state = makeState({ bases: { first: null, second: null, third: 'a1' } });
            // Double with a runner on first: he is still running first-to-third...
            const { container, rerender } = render(
                <GameBoard {...boardProps(state, { pendingMovements: move('first', 'third', 2) })} />,
            );
            expect(overlayCard(container)?.getAttribute('x')).toBe(String(BASE_COORDS.first.x));

            // ...when the offense sends him home and the throw resolves.
            rerender(<GameBoard {...boardProps(state, { pendingMovements: move('third', 'scored', 1) })} />);
            expect(overlayCard(container)?.getAttribute('x')).toBe(String(BASE_COORDS.third.x));
            expect(overlayCard(container)?.getAttribute('y')).toBe(String(BASE_COORDS.third.y));
        },
    );
});

describe('pitcher IP readouts', () => {
    it('mobile: the sidebar card and the diamond agree on a series-fatigued reliever', () => {
        setViewport(true);
        // Reliever with card IP 2 who pitched the previous game (-1), in his
        // second inning of work.
        const state = makeState({
            inning: 9,
            homeTeam: team('h', { pitcher: pitcher('hP', { ip: 2, ipPenalty: 1, role: 'Reliever' }), pitcherEntryInning: 8 }),
        });
        const { container } = render(<GameBoard {...boardProps(state)} />);
        const ip = container.querySelector('.gb-m-side-bot .gb-m-sb-pitcher .ip');
        expect(ip?.textContent).toBe('IP 2/1 \u22121');
        expect(ip?.classList.contains('fatigued')).toBe(true);
        expect(container.querySelector('.gb-m-diamond-svg')?.textContent).toContain('IP: 2/1 (-1)');
    });

    it('mobile: a pitcher within his IP shows no penalty', () => {
        setViewport(true);
        const { container } = render(<GameBoard {...boardProps(makeState({ inning: 3 }))} />);
        const ip = container.querySelector('.gb-m-side-bot .gb-m-sb-pitcher .ip');
        expect(ip?.textContent).toBe('IP 3/7');
        expect(ip?.classList.contains('fatigued')).toBe(false);
    });
});

describe('mobile sidebar after an icon decides the play', () => {
    // Home fields the top of the 1st. The batter singles and the home
    // pitcher's K icon is prompted.
    const single = (outs: number) => makeState({
        phase: 'result_icons', outs, lastRoll: 17, lastRollType: 'swing', lastPitchRoll: 4, lastPitchTotal: 8,
        lastSwingRoll: 17, lastOutcome: 'S', rollSequence: 1,
        iconPrompt: { team: 'home', availableIcons: [{ cardId: 'hP', icon: 'K', description: 'K: Override to Strikeout' }] },
    });

    it('routes the first pitch after a K-icon third out to the team now pitching', () => {
        setViewport(true);
        const { container, rerender } = render(<GameBoard {...boardProps(single(2))} />);
        act(() => { vi.advanceTimersByTime(1300); });

        // K for the third out: the half flips with no new roll.
        const flipped = makeState({
            halfInning: 'bottom', phase: 'pitch', outs: 0, lastRoll: 17, lastRollType: 'swing',
            lastSwingRoll: 17, lastOutcome: 'SO', rollSequence: 1, iconChangeSequence: 1,
            awayTeam: team('a', { currentBatterIndex: 1 }),
        });
        rerender(<GameBoard {...boardProps(flipped)} />);
        act(() => { vi.advanceTimersByTime(700); });

        // Away pitches the bottom half: for the home player that is the
        // opponent's box (top), with the away pitcher's math.
        const firstPitch = makeState({
            halfInning: 'bottom', phase: 'swing', lastRoll: 15, lastRollType: 'pitch', lastPitchRoll: 15,
            lastPitchTotal: 21, usedPitcherChart: true, rollSequence: 2, iconChangeSequence: 1,
            awayTeam: team('a', { currentBatterIndex: 1, pitcher: pitcher('aP', { control: 6 }) }),
            homeTeam: team('h', { lineup: SLOTS.map((slot, i) => hitter(`h${i + 1}`, slot, { onBase: 12 })) }),
        });
        rerender(<GameBoard {...boardProps(firstPitch)} />);
        act(() => { vi.advanceTimersByTime(1300); });

        const oppBox = container.querySelector('.gb-m-side-top .gb-m-sb-roll');
        expect(oppBox?.querySelector('.label')?.textContent).toBe('PITCH');
        expect(oppBox?.querySelector('.eq')?.textContent).toBe('+ 6(C)');
        expect(oppBox?.querySelector('.vs')?.textContent).toBe('> OB 12');
        expect(container.querySelector('.gb-m-side-bot .gb-m-sb-roll')?.classList.contains('empty')).toBe(true);
    });

    const outcomeLine = (c: HTMLElement) => c.querySelector('.gb-m-sb-result .outcome');

    it('replaces the outcome line when a K icon turns a hit into a strikeout', () => {
        setViewport(true);
        const { container, rerender } = render(<GameBoard {...boardProps(single(0))} />);
        act(() => { vi.advanceTimersByTime(1300); });
        expect(outcomeLine(container)?.textContent).toBe('SINGLE');
        expect(outcomeLine(container)?.classList.contains('bad')).toBe(true);

        const struckOut = makeState({
            phase: 'pitch', outs: 1, lastRoll: 17, lastRollType: 'swing', lastSwingRoll: 17, lastOutcome: 'SO',
            rollSequence: 1, iconChangeSequence: 1, awayTeam: team('a', { currentBatterIndex: 1 }),
        });
        rerender(<GameBoard {...boardProps(struckOut)} />);
        act(() => { vi.advanceTimersByTime(700); });
        expect(outcomeLine(container)?.textContent).toBe('STRIKEOUT');
        expect(outcomeLine(container)?.classList.contains('good')).toBe(true);
    });

    it('follows an S icon upgrade on the batting side', () => {
        setViewport(true);
        const { container, rerender } = render(<GameBoard {...boardProps(single(0), { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(1300); });
        const doubled = makeState({
            phase: 'pitch', lastRoll: 17, lastRollType: 'swing', lastSwingRoll: 17, lastOutcome: 'DB',
            rollSequence: 1, iconChangeSequence: 1, bases: { first: null, second: 'a1', third: null },
            awayTeam: team('a', { currentBatterIndex: 1 }),
        });
        rerender(<GameBoard {...boardProps(doubled, { myRole: 'away' })} />);
        act(() => { vi.advanceTimersByTime(700); });
        expect(outcomeLine(container)?.textContent).toBe('DOUBLE');
        expect(outcomeLine(container)?.classList.contains('good')).toBe(true);
    });

    it('a roll that lands during the icon hold freezes the board until its own spin settles', () => {
        setViewport(true);
        const { container, rerender } = render(<GameBoard {...boardProps(single(0))} />);
        act(() => { vi.advanceTimersByTime(1300); });
        const struckOut = makeState({
            phase: 'pitch', outs: 1, lastRoll: 17, lastRollType: 'swing', lastSwingRoll: 17, lastOutcome: 'SO',
            rollSequence: 1, iconChangeSequence: 1, awayTeam: team('a', { currentBatterIndex: 1 }),
        });
        rerender(<GameBoard {...boardProps(struckOut)} />);
        act(() => { vi.advanceTimersByTime(200); });

        // The next pitch arrives while the 700ms icon hold is still on.
        const pitched = makeState({
            phase: 'swing', outs: 1, lastRoll: 9, lastRollType: 'pitch', lastPitchRoll: 9, lastPitchTotal: 13,
            usedPitcherChart: true, rollSequence: 2, iconChangeSequence: 1,
            awayTeam: team('a', { currentBatterIndex: 1 }),
        });
        rerender(<GameBoard {...boardProps(pitched)} />);
        expect(frozenOnMobile(container)).toBe(true);

        // The icon hold is over; the die is not.
        act(() => { vi.advanceTimersByTime(600); });
        expect(frozenOnMobile(container)).toBe(true);
        expect(container.querySelector('.gb-m-side-bot .gb-m-sb-roll .label')?.textContent).toBe('PITCH');

        act(() => { vi.advanceTimersByTime(700); });
        expect(frozenOnMobile(container)).toBe(false);
    });

    it('shows the strikeout that ended the half when the K icon makes the third out', () => {
        setViewport(true);
        const { container, rerender } = render(<GameBoard {...boardProps(single(2))} />);
        act(() => { vi.advanceTimersByTime(1300); });
        const flipped = makeState({
            halfInning: 'bottom', phase: 'pitch', outs: 0, lastRoll: 17, lastRollType: 'swing',
            lastSwingRoll: 17, lastOutcome: 'SO', rollSequence: 1, iconChangeSequence: 1,
            awayTeam: team('a', { currentBatterIndex: 1 }),
        });
        rerender(<GameBoard {...boardProps(flipped)} />);
        act(() => { vi.advanceTimersByTime(700); });
        // Tinted for the half that just ended, in which home was fielding.
        expect(outcomeLine(container)?.textContent).toBe('STRIKEOUT');
        expect(outcomeLine(container)?.classList.contains('good')).toBe(true);
    });
});

describe('mobile outcome line after a ground ball', () => {
    // I field (home) in the top of the 1st.
    const outcomeLine = (c: HTMLElement) => c.querySelector('.gb-m-sb-result .outcome');
    const pitch = (bases = { first: null, second: null, third: null } as GameState['bases']) => makeState({
        phase: 'swing', lastRoll: 12, lastRollType: 'pitch', lastPitchRoll: 12, lastPitchTotal: 16,
        usedPitcherChart: true, rollSequence: 1, bases,
    });
    const groundBall = (over: Partial<GameState>) => makeState({
        lastRoll: 6, lastRollType: 'swing', lastPitchRoll: 12, lastPitchTotal: 16, lastSwingRoll: 6,
        lastOutcome: 'GB', usedPitcherChart: true, rollSequence: 2, ...over,
    });

    it('calls a ground ball with nothing to decide a ground out', () => {
        setViewport(true);
        const { container, rerender } = render(<GameBoard {...boardProps(pitch())} />);
        act(() => { vi.advanceTimersByTime(1300); });
        rerender(<GameBoard {...boardProps(groundBall({ phase: 'pitch', outs: 1, awayTeam: team('a', { currentBatterIndex: 1 }) }))} />);
        act(() => { vi.advanceTimersByTime(1300); });
        expect(outcomeLine(container)?.textContent).toBe('GROUND OUT');
        expect(outcomeLine(container)?.classList.contains('good')).toBe(true);
    });

    it.each([
        ['advance', 'GROUND OUT'],
        ['force_home', 'FORCE OUT AT HOME'],
    ] as const)('follows a %s decision, which rolls nothing', (choice, text) => {
        setViewport(true);
        const loaded = { first: 'a7', second: 'a8', third: 'a9' };
        const { container, rerender } = render(<GameBoard {...boardProps(pitch(loaded))} />);
        act(() => { vi.advanceTimersByTime(1300); });
        rerender(<GameBoard {...boardProps(groundBall({ phase: 'gb_decision', bases: loaded }))} />);
        act(() => { vi.advanceTimersByTime(1300); });
        expect(outcomeLine(container)?.textContent).toBe('GROUND BALL');

        const decided = groundBall({
            phase: 'pitch', outs: 1, bases: { first: 'a1', second: 'a7', third: 'a8' },
            awayTeam: team('a', { currentBatterIndex: 1 }),
            pendingDpResult: { roll: 0, defenseTotal: 0, offenseSpeed: 0, isDP: false, goldGloveUsed: false, choice },
        });
        rerender(<GameBoard {...boardProps(decided)} />);
        expect(outcomeLine(container)?.textContent).toBe(text);
        expect(outcomeLine(container)?.classList.contains('good')).toBe(true);
    });
});

describe('mobile outcome line after an intentional walk', () => {
    // Away bats in the top of the 1st; the previous batter doubled.
    const outcomeLine = (c: HTMLElement) => c.querySelector('.gb-m-sb-result .outcome');
    const doubled = makeState({
        phase: 'defense_sub', lastRoll: 18, lastRollType: 'swing', lastPitchRoll: 3, lastPitchTotal: 7,
        lastSwingRoll: 18, lastOutcome: 'DB', rollSequence: 2, bases: { first: null, second: 'a1', third: null },
        awayTeam: team('a', { currentBatterIndex: 1 }),
    });
    const walked = (batter: number) => makeState({
        phase: 'defense_sub', lastRoll: null, lastRollType: null, lastOutcome: 'IBB', rollSequence: 2,
        bases: { first: `a${batter}`, second: 'a1', third: null },
        awayTeam: team('a', { currentBatterIndex: batter }),
    });

    it.each([['away', 'good'], ['home', 'bad']] as const)('replaces the previous play for the %s player', (myRole, tint) => {
        setViewport(true);
        const { container, rerender } = render(<GameBoard {...boardProps(doubled, { myRole })} />);
        act(() => { vi.advanceTimersByTime(1300); });
        expect(outcomeLine(container)?.textContent).toBe('DOUBLE');

        rerender(<GameBoard {...boardProps(walked(2), { myRole })} />);
        expect(outcomeLine(container)?.textContent).toBe('INTENTIONAL WALK');
        expect(outcomeLine(container)?.classList.contains(tint)).toBe(true);
    });
});

describe('card popup on a narrow screen', () => {
    // There the popup brings a full-screen backdrop, which lands under a
    // mouse pointer that is still on the card.
    function hoverFirstStripCard() {
        setViewport(true);
        const { container } = render(<GameBoard {...boardProps(makeState())} />);
        const cell = container.querySelector('.gb-m-strip-cell')!;
        fireEvent.mouseEnter(cell);
        act(() => { vi.advanceTimersByTime(300); });
        expect(document.querySelector('.ct-backdrop')).not.toBeNull();
        return cell;
    }
    const popup = () => document.querySelector('.card-tooltip');

    it('stays open when the pointer moves from the card onto the backdrop', () => {
        const cell = hoverFirstStripCard();
        fireEvent.mouseLeave(cell, { relatedTarget: document.querySelector('.ct-backdrop') });
        expect(popup()).not.toBeNull();

        fireEvent.click(document.querySelector('.ct-backdrop')!);
        expect(popup()).toBeNull();
    });

    it('closes when the pointer leaves the card for anything else', () => {
        const cell = hoverFirstStripCard();
        fireEvent.mouseLeave(cell, { relatedTarget: document.body });
        expect(popup()).toBeNull();
    });
});

describe('describeRoll', () => {
    // Top of the inning: away bats, home fields.
    const dp: DpResult = { roll: 9, defenseTotal: 17, offenseSpeed: 15, isDP: true, goldGloveUsed: false, choice: 'dp' };
    const caught = { runnerId: 'a1', runnerName: 'Hitter a1', roll: 14, defenseTotal: 27, runnerSpeed: 15, safe: false, goldGloveUsed: true };
    const thrownOut = { runnerId: 'a2', runnerName: 'Hitter a2', roll: 12, defenseTotal: 18, runnerSpeed: 20, safe: false, goldGloveUsed: false };

    it('puts the starting-pitcher roll in the home box', () => {
        const state = makeState({ lastRoll: 13, lastRollType: 'sp', spRoll: 13 });
        expect(describeRoll(state, 'top', 'home')).toMatchObject({ side: 'home', label: 'STARTERS', result: null });
        expect(describeRoll(state, 'top', 'away')).toMatchObject({ side: 'home' });
    });

    it('describes a pitch with its control math and the batter it faces', () => {
        const state = makeState({
            lastRoll: 12, lastRollType: 'pitch', lastPitchRoll: 12, lastPitchTotal: 18,
            fatiguePenalty: 1, lastPitchControlMod: 3,
        });
        expect(describeRoll(state, 'top', 'home')).toEqual({
            side: 'home', label: 'PITCH', color: 'red', result: null,
            breakdown: { equation: '+ 4(C) − 1(F) + 3(20)', total: 18, vs: '> OB 10' },
        });
    });

    it('shows that a pitch tying On-Base goes to the batter', () => {
        // The pitch has to beat On-Base; 11 vs OB 11 is the batter's chart.
        const state = makeState({ lastRoll: 7, lastRollType: 'pitch', lastPitchRoll: 7, lastPitchTotal: 11 });
        const onBase11 = { ...state, awayTeam: team('a', { lineup: SLOTS.map((slot, i) => hitter(`a${i + 1}`, slot, { onBase: 11 })) }) };
        expect(describeRoll(onBase11, 'top', 'home')?.breakdown?.vs).toBe('\u2264 OB 11');
    });

    it('names an RP bonus as RP, not as the 20 icon', () => {
        // The pitch's state keeps the RP part of the bonus in controlModifier.
        const rp = makeState({
            lastRoll: 12, lastRollType: 'pitch', lastPitchRoll: 12, lastPitchTotal: 19,
            lastPitchControlMod: 3, controlModifier: 3,
        });
        expect(describeRoll(rp, 'top', 'home')?.breakdown?.equation).toBe('+ 4(C) + 3(RP)');
    });

    it('describes a swing from the batting side, tinted by the outcome', () => {
        const state = makeState({ lastRoll: 19, lastRollType: 'swing', lastSwingRoll: 19, lastOutcome: 'HR' });
        expect(describeRoll(state, 'top', 'away')).toMatchObject({
            side: 'away', label: 'SWING', result: { text: 'HOME RUN!', goodForMe: true },
        });
        expect(describeRoll(state, 'top', 'home')?.result).toEqual({ text: 'HOME RUN!', goodForMe: false });
    });

    it('calls a ground ball a ground ball only while the defense still has a play to make', () => {
        const gb = (phase: GameState['phase']) => makeState({ phase, lastRoll: 6, lastRollType: 'swing', lastOutcome: 'GB' });
        expect(describeRoll(gb('gb_decision'), 'top', 'home')?.result).toEqual({ text: 'GROUND BALL', goodForMe: true });
        expect(describeRoll(gb('result_icons'), 'top', 'home')?.result?.text).toBe('GROUND BALL');
        expect(describeRoll(gb('pre_atbat'), 'top', 'away')?.result).toEqual({ text: 'GROUND OUT', goodForMe: false });
    });

    it('attributes an inning-ending swing to the half it was rolled in', () => {
        // Third-out strikeout: the server has already flipped to the bottom half.
        const state = makeState({ halfInning: 'bottom', lastRoll: 3, lastRollType: 'swing', lastOutcome: 'SO' });
        expect(describeRoll(state, 'top', 'away')).toMatchObject({
            side: 'away', result: { text: 'STRIKEOUT', goodForMe: false },
        });
    });

    it('describes a double-play roll from the ground-ball result', () => {
        const state = makeState({ lastRoll: 9, lastRollType: 'fielding', pendingDpResult: dp });
        expect(describeRoll(state, 'top', 'home')).toEqual({
            side: 'home', label: 'FIELD', color: 'blue',
            result: { text: 'DOUBLE PLAY', goodForMe: true },
            breakdown: { equation: '+ 8(IF)', total: 17, vs: 'vs SPD 15' },
        });
    });

    it('tells a hold throw that got the batter from one he beat', () => {
        const hold = (defenseTotal: number) => makeState({
            lastRoll: defenseTotal - 8, lastRollType: 'fielding',
            pendingDpResult: { roll: defenseTotal - 8, defenseTotal, offenseSpeed: 16, isDP: false, goldGloveUsed: false, choice: 'hold' },
        });
        expect(describeRoll(hold(17), 'top', 'home')?.result).toEqual({ text: 'GROUND OUT', goodForMe: true });
        // A tie goes to the batter: he is safe at first with a hit.
        expect(describeRoll(hold(16), 'top', 'home')?.result).toEqual({ text: 'INFIELD SINGLE', goodForMe: false });
        expect(describeRoll(hold(12), 'top', 'away')?.result).toEqual({ text: 'INFIELD SINGLE', goodForMe: true });
    });

    it('describes a steal throw from the steal result, not a ground-ball one', () => {
        const state = makeState({ lastRoll: 14, lastRollType: 'steal', pendingStealResult: caught });
        expect(describeRoll(state, 'top', 'home')).toEqual({
            side: 'home', label: 'CATCH', color: 'blue',
            result: { text: 'CAUGHT STEALING', goodForMe: true },
            breakdown: { equation: '+ 3(A) + 10(G)', total: 27, vs: 'vs SPD 15' },
        });
    });

    it('describes an extra-base throw from the extra-base result', () => {
        const state = makeState({ lastRoll: 12, lastRollType: 'extra_base', pendingExtraBaseResult: thrownOut });
        expect(describeRoll(state, 'top', 'away')).toEqual({
            side: 'home', label: 'THROW', color: 'blue',
            result: { text: 'RUNNER OUT', goodForMe: false },
            breakdown: { equation: '+ 6(OF)', total: 18, vs: 'vs SPD 20' },
        });
    });

    it('puts a bunt roll in the batting box and tells a popup from a sacrifice', () => {
        const sac = makeState({ lastRoll: 8, lastRollType: 'bunt', lastOutcome: 'SAC' });
        expect(describeRoll(sac, 'top', 'home')).toEqual({
            side: 'away', label: 'BUNT', color: 'green', result: { text: 'SAC BUNT', goodForMe: true },
        });
        const popup = makeState({ lastRoll: 1, lastRollType: 'bunt', lastOutcome: 'PU' });
        expect(describeRoll(popup, 'top', 'home')?.result?.text).toBe('BUNT POPUP');
    });

    it('still shows a throw whose result the server did not keep', () => {
        const state = makeState({ lastRoll: 6, lastRollType: 'steal' });
        expect(describeRoll(state, 'top', 'home')).toEqual({ side: 'home', label: 'CATCH', color: 'blue', result: null });
    });

    it('returns null for a roll type it does not know', () => {
        const state = makeState({ lastRoll: 6, lastRollType: 'coin_flip' as never });
        expect(resolveRollType(state)).toBeNull();
        expect(describeRoll(state, 'top', 'home')).toBeNull();
    });

    describe('with a server that stamps every throw as fielding', () => {
        it('reads a steal throw as a steal even with a stale ground-ball result around', () => {
            const state = makeState({
                lastRoll: 14, lastRollType: 'fielding',
                pendingDpResult: { ...dp, isDP: false }, pendingStealResult: caught,
            });
            expect(resolveRollType(state)).toBe('steal');
            expect(describeRoll(state, 'top', 'home')).toMatchObject({
                label: 'CATCH', result: { text: 'CAUGHT STEALING' },
            });
        });

        it('reads an extra-base throw as an extra-base throw', () => {
            const state = makeState({ lastRoll: 12, lastRollType: 'fielding', pendingExtraBaseResult: thrownOut });
            expect(resolveRollType(state)).toBe('extra_base');
        });

        it('does not dress a roll in an earlier play\'s ground-ball result', () => {
            // A bunt (roll 6) stamped 'fielding' while the previous at-bat's
            // double-play result (roll 9) is still in the state.
            const state = makeState({ lastRoll: 6, lastRollType: 'fielding', lastOutcome: 'SAC', pendingDpResult: dp });
            expect(describeRoll(state, 'top', 'home')).toEqual({ side: 'home', label: 'FIELD', color: 'blue', result: null });
        });

        it('keeps a real ground-ball roll as fielding', () => {
            const state = makeState({ lastRoll: 9, lastRollType: 'fielding', pendingDpResult: dp, pendingStealResult: caught });
            expect(resolveRollType(state)).toBe('fielding');
        });
    });
});

describe('GameBoard: who "you" are', () => {
    const series = { gameNumber: 2, bestOf: 5, homeWins: 1, awayWins: 0 };

    it('phone menu: lists the series away first and marks the viewer', () => {
        setViewport(true);
        const { container } = render(<GameBoard {...boardProps(makeState(), { myRole: 'away', homeName: 'Hosts', awayName: 'Visitors', seriesInfo: series })} />);
        fireEvent.click(container.querySelector('.gb-m-sb-menu-btn')!);
        expect(container.querySelector('.gb-m-menu-series-score')!.textContent).toBe('Visitors (you) 0–1 Hosts');
    });

    it('desktop: lists the series away first, like the scoreboard', () => {
        setViewport(false);
        const { container } = render(<GameBoard {...boardProps(makeState(), { homeName: 'Hosts', awayName: 'Visitors', seriesInfo: series })} />);
        const texts = Array.from(container.querySelectorAll('text')).map(t => t.textContent);
        expect(texts).toContain('Visitors 0 – 1 Hosts');
    });

    it('phone: the bullpen panels say whose they are', () => {
        setViewport(true);
        const { container, getByText } = render(<GameBoard {...boardProps(makeState())} />);
        const [oppBtn, myBtn] = Array.from(container.querySelectorAll('.gb-m-sb-btn'));
        fireEvent.click(myBtn);
        expect(getByText('MY BULLPEN & BENCH')).toBeTruthy();
        fireEvent.click(oppBtn);
        expect(getByText('OPP BULLPEN & BENCH')).toBeTruthy();
    });
});
