import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import type { GameAction, GameState, PlayerSlot, TeamState } from '../../engine/gameEngine';
import ActionButtons, { finalScoreLine } from './ActionButtons';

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

type Layout = 'html' | 'svg';

/** Render the buttons for whichever side is to act in `state`, the way
 *  GameBoard does. Returns the rendered labels plus a click helper. */
function renderActions(state: GameState, layout: Layout, myRole: 'home' | 'away') {
    const onAction = vi.fn<(action: GameAction) => void>();
    const battingTeam = state.halfInning === 'top' ? state.awayTeam : state.homeTeam;
    const fieldingTeam = state.halfInning === 'top' ? state.homeTeam : state.awayTeam;
    const buttons = (
        <ActionButtons
            layout={layout} state={state} myRole={myRole} isMyTurn
            onAction={onAction} battingTeam={battingTeam} fieldingTeam={fieldingTeam}
            hasRunners={!!(state.bases.first || state.bases.second || state.bases.third)}
            outcomeNames={{}} onShowSubPanel={vi.fn()}
        />
    );
    const { container } = render(layout === 'svg' ? <svg>{buttons}</svg> : buttons);
    // One entry per button: its texts joined with ' | ' (label first).
    const entries = layout === 'html'
        ? Array.from(container.querySelectorAll('button')).map(el => ({
            el: el as Element,
            text: Array.from(el.querySelectorAll('span')).map(s => s.textContent).join(' | '),
        }))
        : Array.from(container.querySelectorAll('g.roll-button')).map(el => ({
            el: el as Element,
            text: Array.from(el.querySelectorAll('text')).map(t => t.textContent).join(' | '),
        }));
    return {
        container, onAction,
        texts: entries.map(e => e.text),
        find: (label: string) => entries.find(e => e.text.startsWith(label)),
    };
}

const LAYOUTS: Layout[] = ['html', 'svg'];

describe.each(LAYOUTS)('RP icon (%s)', (layout) => {
    // 7th inning, home reliever with an unused RP icon on the mound.
    const rpState = (over: Partial<GameState>) => makeState({
        inning: 7, subPhaseStep: 'defense',
        homeTeam: team('h', { pitcher: pitcher('hP', { icons: ['RP'], role: 'Reliever', ip: 9 }) }),
        ...over,
    });
    const labels = (state: GameState) => renderActions(state, layout, 'home').texts.map(t => t.split(' | ')[0]);
    const RP = 'RP ICON (+3 CTRL)';

    it('is not offered in defense_sub while the offense still has a bunt decision coming', () => {
        // Runner on first, nobody out: the sac bunt is available, and using
        // RP here would jump straight to the pitch past that decision.
        const found = labels(rpState({ phase: 'defense_sub', bases: { first: 'a1', second: null, third: null } }));
        expect(found).toContain('READY TO PITCH');
        expect(found).not.toContain(RP);
    });

    it('is offered in defense_sub when no bunt is possible', () => {
        expect(labels(rpState({ phase: 'defense_sub' }))).toContain(RP);
        expect(labels(rpState({ phase: 'defense_sub', outs: 2, bases: { first: 'a1', second: null, third: null } }))).toContain(RP);
    });

    it('is offered in the pitch phase, after the bunt decision', () => {
        expect(labels(rpState({ phase: 'pitch', bases: { first: 'a1', second: null, third: null } }))).toContain(RP);
    });
});

describe.each(LAYOUTS)('extra-base throw G buttons (%s)', (layout) => {
    const runner = { runnerId: 'a1', runnerName: 'Hitter a1', fromBase: 'third', toBase: 'home', runnerSpeed: 15, targetWithBonuses: 20 };
    const throwState = (lineup: PlayerSlot[], iconUsage: TeamState['iconUsage'] = {}) => makeState({
        phase: 'extra_base', lastOutcome: 'S', bases: { first: 'a2', second: null, third: 'a1' },
        extraBaseEligible: [runner],
        homeTeam: team('h', { lineup, iconUsage }),
    });
    const withG = (overrides: Record<string, Partial<PlayerSlot>>) =>
        SLOTS.map((slot, i) => hitter(`h${i + 1}`, slot, overrides[slot] || {}));
    const gLabels = (state: GameState) => renderActions(state, layout, 'home').texts
        .map(t => t.split(' | ')[0]).filter(l => l.startsWith('USE G'));

    it('offers an outfielder with an unused G icon who is playing a position on his card', () => {
        const state = throwState(withG({ CF: { icons: ['G'], name: 'Glove' } }));
        expect(gLabels(state)).toHaveLength(1);
        expect(gLabels(state)[0]).toContain('Glove');
    });

    it('does not offer a G icon the server will not honour', () => {
        const state = throwState(withG({
            // A first baseman stationed in left: out of position, so no G.
            'LF-RF-1': { icons: ['G'], name: 'Misplaced', positions: [{ position: '1B', fielding: 1 }] },
            // An infielder's G does not apply to an outfield throw.
            SS: { icons: ['G'], name: 'Infielder' },
            // Already spent this game.
            CF: { icons: ['G'], name: 'Spent' },
        }), { h8: { G: 1 } });
        expect(gLabels(state)).toEqual([]);
    });
});

describe.each(LAYOUTS)('result icon prompt (%s)', (layout) => {
    const prompt = makeState({
        phase: 'result_icons', lastOutcome: 'S',
        iconPrompt: { team: 'home', availableIcons: [{ cardId: 'hP', icon: 'K', description: 'K: Override to Strikeout' }] },
    });

    it('names the icon and says what it does', () => {
        const { texts, find, onAction } = renderActions(prompt, layout, 'home');
        expect(texts).toEqual(['USE K ICON | Override to Strikeout', 'DECLINE | Keep S']);
        const useK = find('USE K ICON')!.el;
        // Icons are blue on both boards.
        if (layout === 'svg') expect(useK.querySelector('rect')?.getAttribute('fill')).toBe('#60a5fa');
        else expect(useK.classList.contains('gb-m-act-btn-blue')).toBe(true);
        useK.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(onAction).toHaveBeenCalledWith({ type: 'USE_ICON', cardId: 'hP', icon: 'K' });
    });
});

describe('button colours mean the same on both boards', () => {
    // red rolls dice, green is an offensive choice, purple a defensive one,
    // blue uses an icon, gold opens a substitution picker, gray skips.
    const SVG_FILL: Record<string, string[]> = {
        red: ['#e94560'], green: ['#22c55e', '#4ade80'], purple: ['#8b5cf6'],
        blue: ['#60a5fa'], gold: ['#d4a018'], gray: ['#334155'],
    };
    const colourOf = (layout: Layout, el: Element) => {
        if (layout === 'html') return /gb-m-act-btn-(\w+)/.exec(el.className)![1];
        const fill = el.querySelector('rect')!.getAttribute('fill')!;
        return Object.keys(SVG_FILL).find(c => SVG_FILL[c].includes(fill));
    };
    const twentyOnMound = team('h', { pitcher: pitcher('hP', { icons: ['20'] }) });
    const cases: [string, GameState, 'home' | 'away', Record<string, string>][] = [
        ['sp_roll', makeState({ phase: 'sp_roll' }), 'home', { 'ROLL FOR PITCHERS': 'red' }],
        ['swing', makeState({ phase: 'swing' }), 'away', { 'ROLL SWING': 'red' }],
        ['defense_sub (bunt possible)', makeState({ phase: 'defense_sub', bases: { first: 'a1', second: null, third: null } }), 'home',
            { 'DEFENSIVE SUB': 'gold', 'INTENTIONAL WALK': 'purple', 'READY TO PITCH': 'gray' }],
        ['defense_sub', makeState({ phase: 'defense_sub', homeTeam: twentyOnMound }), 'home',
            { 'ROLL PITCH': 'red', 'USE 20 ICON': 'blue' }],
        ['bunt_decision', makeState({ phase: 'bunt_decision', bases: { first: 'a1', second: null, third: null } }), 'away',
            { 'SAC BUNT': 'green', 'NO BUNT': 'gray' }],
        ['gb_decision', makeState({
            phase: 'gb_decision', bases: { first: 'a1', second: null, third: 'a3' },
            gbOptions: { canDP: true, canForceHome: true, canHoldRunners: true, canAdvanceRunners: true, gPlayers: [{ cardId: 'h3', name: 'Glove', position: '2B' }] },
        } as Partial<GameState>), 'home',
            { 'DOUBLE PLAY': 'red', 'FORCE HOME': 'purple', 'HOLD RUNNERS': 'red', 'LET ADVANCE': 'gray', 'USE G': 'blue' }],
        ['steal_sb', makeState({
            phase: 'steal_sb', bases: { first: 'a1', second: null, third: null },
            pendingSteal: { runnerId: 'a1', runnerName: 'Hitter a1', runnerSpeed: 18, fromBase: 'first', toBase: 'second', catcherArm: 3 } as GameState['pendingSteal'],
        }), 'away', { 'USE SB': 'blue', 'NORMAL STEAL': 'gray' }],
        ['steal_resolve', makeState({
            phase: 'steal_resolve', bases: { first: 'a1', second: null, third: null },
            pendingSteal: { runnerId: 'a1', runnerName: 'Hitter a1', runnerSpeed: 18, fromBase: 'first', toBase: 'second', catcherArm: 3 } as GameState['pendingSteal'],
        }), 'home', { 'THROW TO SECOND': 'red' }],
    ];

    it.each(LAYOUTS.flatMap(layout => cases.map(c => [layout, ...c] as const)))(
        '%s: %s', (layout, _phase, state, myRole, expected) => {
            const { find } = renderActions(state, layout, myRole);
            for (const [label, colour] of Object.entries(expected)) {
                expect([label, colourOf(layout, find(label)!.el)]).toEqual([label, colour]);
            }
        },
    );
});

describe.each(LAYOUTS)('steal decisions (%s)', (layout) => {
    const lead = { runnerId: 'a1', runnerName: 'Hitter a1', runnerSpeed: 18, fromBase: 'second', toBase: 'third', throwBonus: 5 };
    const trailing = { runnerId: 'a2', runnerName: 'Hitter a2', runnerSpeed: 14, fromBase: 'first', toBase: 'second', throwBonus: 0 };
    const steal = (targets: object[] | undefined) => ({
        runnerId: 'a1', runnerName: 'Hitter a1', runnerSpeed: 18, fromBase: 'second', toBase: 'third',
        catcherArm: 3, stealThirdBonus: 5, catcherGPlayers: [],
        ...(targets ? { targets } : {}),
    }) as GameState['pendingSteal'];
    const bases = { first: 'a2', second: 'a1', third: null };

    it('asks about the SB icon for whichever runner is pending, with his throw math', () => {
        const state = makeState({
            phase: 'steal_sb', bases,
            pendingSteal: steal([{ ...lead, outcome: 'sb' }, { ...trailing, outcome: 'pending-sb' }]),
        });
        const { container, find, onAction } = renderActions(state, layout, 'away');
        expect(container.textContent).toContain('Hitter a2 (first → second) — Use SB icon for automatic safe?');
        expect(find('NORMAL STEAL')?.text).toBe('NORMAL STEAL | Spd 14 vs d20+Arm(3)');
        find('USE SB')!.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(onAction).toHaveBeenCalledWith({ type: 'STEAL_SB_DECISION', useSB: true });
    });

    it('shows the +5 to third for the lead runner', () => {
        const state = makeState({ phase: 'steal_sb', bases, pendingSteal: steal([{ ...lead, outcome: 'pending-sb' }]) });
        expect(renderActions(state, layout, 'away').find('NORMAL STEAL')?.text).toBe('NORMAL STEAL | Spd 18 vs d20+Arm(3)+5');
    });

    it('offers the trailing runner STEAL or STAY', () => {
        const state = makeState({
            phase: 'steal_trailing_decision', bases,
            pendingSteal: steal([{ ...lead, outcome: 'steal' }, { ...trailing, outcome: 'pending-go' }]),
        });
        const { texts } = renderActions(state, layout, 'away');
        expect(texts).toEqual(['ATTEMPT STEAL | Hitter a2 → second', 'STAY ON FIRST | Hitter a2 holds']);
    });

    it('lets the catcher throw only at runners who are actually stealing', () => {
        const state = makeState({
            phase: 'steal_resolve', bases,
            pendingSteal: steal([{ ...lead, outcome: 'sb' }, { ...trailing, outcome: 'steal' }]),
        });
        const { texts, find, onAction } = renderActions(state, layout, 'home');
        expect(texts).toHaveLength(1);
        expect(texts[0]).toContain('THROW TO SECOND');
        expect(texts[0]).toContain('d20+Arm(3) vs Spd 14');
        find('THROW TO SECOND')!.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(onAction).toHaveBeenCalledWith({ type: 'STEAL_G_DECISION', targetRunnerId: 'a2' });
    });

    it('offers both targets on a double steal', () => {
        const state = makeState({
            phase: 'steal_resolve', bases,
            pendingSteal: steal([{ ...lead, outcome: 'steal' }, { ...trailing, outcome: 'steal' }]),
        });
        const { texts, container } = renderActions(state, layout, 'home');
        expect(container.textContent).toContain('Double steal! Catcher chooses throw target.');
        expect(texts.map(t => t.split(' | ')[0])).toEqual(['THROW TO THIRD', 'THROW TO SECOND']);
        expect(texts[0]).toContain('d20+Arm(3)+5(third) vs Spd 18');
    });

    it('reads a steal that has no targets list from its own fields', () => {
        const resolve = makeState({ phase: 'steal_resolve', bases, pendingSteal: steal(undefined) });
        const throwBtn = renderActions(resolve, layout, 'home').texts;
        expect(throwBtn).toHaveLength(1);
        expect(throwBtn[0]).toContain('THROW TO THIRD');
        expect(throwBtn[0]).toContain('d20+Arm(3)+5(third) vs Spd 18');

        const sb = makeState({ phase: 'steal_sb', bases, pendingSteal: steal(undefined) });
        expect(renderActions(sb, layout, 'away').find('NORMAL STEAL')?.text).toBe('NORMAL STEAL | Spd 18 vs d20+Arm(3)+5');
    });
});

describe('desktop G-icon rows stay on the board', () => {
    // The action bar is y=770..948 of the 950-high board.
    const BAR_TOP = 770;
    const BAR_BOTTOM = 948;
    const buttonRects = (container: HTMLElement) =>
        Array.from(container.querySelectorAll('g.roll-button > rect')).map(r => ({
            y: Number(r.getAttribute('y')), h: Number(r.getAttribute('height')),
        }));
    const expectOnBoard = (container: HTMLElement) => {
        const rects = buttonRects(container);
        expect(rects.length).toBeGreaterThan(0);
        for (const r of rects) {
            expect(r.y).toBeGreaterThanOrEqual(BAR_TOP);
            expect(r.y + r.h).toBeLessThanOrEqual(BAR_BOTTOM);
        }
        // The context label sits above the first row, inside the bar.
        const labelY = Number(container.querySelector('g > text[font-size="14"]')?.getAttribute('y'));
        expect(labelY).toBeGreaterThan(BAR_TOP + 10);
        expect(labelY).toBeLessThan(Math.min(...rects.map(r => r.y)));
    };
    const gInfielders = (n: number) => ['1B', '2B', '3B', 'SS'].slice(0, n)
        .map((position, i) => ({ cardId: `h${i + 2}`, name: `Glove ${i + 1}`, position }));
    const gbState = (gCount: number) => makeState({
        phase: 'gb_decision', lastOutcome: 'GB', bases: { first: 'a1', second: null, third: 'a2' },
        gbOptions: {
            hasRunnerFirst: true, hasRunnerSecond: false, hasRunnerThird: true,
            canDP: true, canForceHome: false, canHoldThird: true, canHoldRunners: false, canAdvanceRunners: false,
            gPlayers: gInfielders(gCount),
        },
    });

    it('steal: the USE G throw row fits under the throw row', () => {
        const state = makeState({
            phase: 'steal_resolve', bases: { first: 'a1', second: null, third: null },
            pendingSteal: {
                runnerId: 'a1', runnerName: 'Hitter a1', runnerSpeed: 15, fromBase: 'first', toBase: 'second',
                catcherArm: 3, stealThirdBonus: 0, catcherGPlayers: [{ cardId: 'h1', name: 'Backstop', position: 'C' }],
                targets: [{
                    runnerId: 'a1', runnerName: 'Hitter a1', runnerSpeed: 15, fromBase: 'first', toBase: 'second',
                    throwBonus: 0, outcome: 'steal',
                }],
            },
        });
        const { container, find, onAction } = renderActions(state, 'svg', 'home');
        expectOnBoard(container);
        expect(find('USE G + THROW TO SECOND')?.text).toContain('Backstop');
        expect(find('USE G + THROW TO SECOND')?.text).toContain('d20+Arm(3+10) vs Spd 15');

        find('USE G + THROW TO SECOND')!.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(onAction).toHaveBeenCalledWith({ type: 'STEAL_G_DECISION', targetRunnerId: 'a1', goldGloveCardId: 'h1' });
    });

    it.each([2, 3, 4])('ground ball: %i G infielders all fit', (gCount) => {
        const { container, texts } = renderActions(gbState(gCount), 'svg', 'home');
        expectOnBoard(container);
        // Every G player is offered under both rolled choices.
        expect(texts.filter(t => t.startsWith('USE G'))).toHaveLength(gCount * 2);
    });

    it('extra-base throw: two G outfielders both fit', () => {
        const state = makeState({
            phase: 'extra_base', lastOutcome: 'S', bases: { first: 'a2', second: null, third: 'a1' },
            extraBaseEligible: [{ runnerId: 'a1', runnerName: 'Hitter a1', fromBase: 'third', toBase: 'home', runnerSpeed: 15, targetWithBonuses: 20 }],
            homeTeam: team('h', {
                lineup: SLOTS.map((slot, i) => hitter(`h${i + 1}`, slot, slot === 'CF' || slot === 'LF-RF-1' ? { icons: ['G'] } : {})),
            }),
        });
        const { container, texts } = renderActions(state, 'svg', 'home');
        expectOnBoard(container);
        expect(texts.filter(t => t.startsWith('USE G'))).toHaveLength(2);
    });

    it('leaves the usual one-G-player layout where it was', () => {
        const { container, find } = renderActions(gbState(1), 'svg', 'home');
        expectOnBoard(container);
        expect(find('DOUBLE PLAY')?.el.querySelector('rect')?.getAttribute('y')).toBe('820');
        const gButton = find('USE G: Glove 1 (1B)');
        expect(gButton?.el.querySelector('rect')?.getAttribute('y')).toBe('902');
        expect(gButton?.el.querySelector('rect')?.getAttribute('height')).toBe('28');
        expect(gButton?.text).toBe('USE G: Glove 1 (1B) | d20+IF(8+10) vs Spd 15');
    });

    it('extra-base offer: wrapped onto two rows, the question stays above them', () => {
        // Runners on third and first after a single, both with open bases
        // ahead: two SEND buttons + SEND ALL + HOLD are too wide for one row.
        const state = makeState({
            phase: 'extra_base_offer', lastOutcome: 'S', bases: { first: 'a2', second: null, third: 'a1' },
            extraBaseEligible: [
                { runnerId: 'a1', runnerName: 'Hitter a1', fromBase: 'third', toBase: 'home', runnerSpeed: 15, targetWithBonuses: 20 },
                { runnerId: 'a2', runnerName: 'Hitter a2', fromBase: 'first', toBase: 'second', runnerSpeed: 15, targetWithBonuses: 15 },
            ],
        });
        const { container, texts } = renderActions(state, 'svg', 'away');
        expect(texts.map(t => t.split(' | ')[0])).toEqual(['SEND: Hitter a1', 'SEND: Hitter a2', 'SEND ALL', 'HOLD RUNNERS']);
        expectOnBoard(container);
    });

    it('pre-at-bat: pinch-hit, pinch-run, SB icon and steal wrap instead of running off the left edge', () => {
        const state = makeState({
            phase: 'pre_atbat', bases: { first: 'a1', second: null, third: null },
            awayTeam: team('a', {
                lineup: SLOTS.map((slot, i) => hitter(`a${i + 1}`, slot, i === 0 ? { icons: ['SB'] } : {})),
                bench: [hitter('aB', 'bench')],
            }),
        });
        const { container, texts } = renderActions(state, 'svg', 'away');
        expect(texts.map(t => t.split(' | ')[0])).toEqual(['PINCH HIT', 'PINCH RUN', 'SB: Hitter a1', 'STEAL 2ND', 'NO ACTION']);
        const rects = Array.from(container.querySelectorAll('g.roll-button > rect')).map(r => ({
            x: Number(r.getAttribute('x')), w: Number(r.getAttribute('width')),
            y: Number(r.getAttribute('y')), h: Number(r.getAttribute('height')),
        }));
        for (const r of rects) {
            expect(r.x).toBeGreaterThanOrEqual(0);
            expect(r.x + r.w).toBeLessThanOrEqual(820);
            expect(r.y).toBeGreaterThanOrEqual(BAR_TOP);
            expect(r.y + r.h).toBeLessThanOrEqual(BAR_BOTTOM);
        }
        // Substitutions on the first row, the steal choices on the second.
        expect(new Set(rects.map(r => r.y)).size).toBe(2);
    });
});

describe('phone G band', () => {
    // jsdom has no layout: give the band a 40px view and stack its options
    // 38px tall, 4px apart, from wherever it is scrolled to.
    const layOut = (container: HTMLElement) => {
        const list = container.querySelector('.gb-m-actions-sub-list') as HTMLElement;
        const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
        list.getBoundingClientRect = () => box(600, 40);
        Array.from(list.children).forEach((option, i) => {
            (option as HTMLElement).getBoundingClientRect = () => box(600 + i * 42 - list.scrollTop, 38);
        });
        return list;
    };
    const gbState = (gCount: number) => makeState({
        phase: 'gb_decision', lastOutcome: 'GB', bases: { first: 'a1', second: 'a2', third: 'a3' },
        gbOptions: {
            hasRunnerFirst: true, hasRunnerSecond: true, hasRunnerThird: true,
            canDP: true, canForceHome: true, canHoldThird: false, canHoldRunners: false, canAdvanceRunners: false,
            gPlayers: ['1B', '3B', '2B'].slice(0, gCount).map((position, i) => ({ cardId: `h${i + 2}`, name: `Glove ${i + 1}`, position })),
        },
    });
    const moreButton = (container: HTMLElement) => container.querySelector('.gb-m-actions-more');

    it('says how many G options are out of view and scrolls the next one in', () => {
        const { container } = renderActions(gbState(3), 'html', 'home');
        const list = layOut(container);
        // Nothing measured yet in jsdom: no cue until the band reports overflow.
        expect(moreButton(container)).toBeNull();
        act(() => { fireEvent.scroll(list); });
        expect(moreButton(container)?.textContent).toBe('+2MORE ▾');
        expect(moreButton(container)?.getAttribute('aria-label')).toBe('Show 2 more G options');

        // Scrolls by exactly what brings the second option fully into view.
        act(() => { fireEvent.click(moreButton(container)!); });
        expect(list.scrollTop).toBe(40);
        act(() => { fireEvent.scroll(list); });
        expect(moreButton(container)?.textContent).toBe('+1MORE ▾');

        // At the end it points back up, and takes the band to the top.
        act(() => { fireEvent.click(moreButton(container)!); });
        expect(list.scrollTop).toBe(82);
        act(() => { fireEvent.scroll(list); });
        expect(moreButton(container)?.textContent).toBe('+2MORE ▴');
        act(() => { fireEvent.click(moreButton(container)!); });
        expect(list.scrollTop).toBe(0);
    });

    it('shows no cue when every option is in view', () => {
        const { container } = renderActions(gbState(1), 'html', 'home');
        act(() => { fireEvent.scroll(layOut(container)); });
        expect(moreButton(container)).toBeNull();
    });

    it('is not a G play: the cue never sends an action', () => {
        const { container, onAction } = renderActions(gbState(3), 'html', 'home');
        act(() => { fireEvent.scroll(layOut(container)); });
        act(() => { fireEvent.click(moreButton(container)!); });
        expect(onAction).not.toHaveBeenCalled();
    });
});

describe.each(LAYOUTS)('extra-base offer (%s)', (layout) => {
    // Single with runners on first and second: a1 now stands on third and
    // may try for home, a2 on second may try for third, a3 (the batter) is
    // on first.
    const lead = { runnerId: 'a1', runnerName: 'Hitter a1', fromBase: 'third', toBase: 'home', runnerSpeed: 15, targetWithBonuses: 20 };
    const trailing = { runnerId: 'a2', runnerName: 'Hitter a2', fromBase: 'second', toBase: 'third', runnerSpeed: 15, targetWithBonuses: 15 };
    // The phone names the runner by surname ("SEND: Castillo", where the
    // full name was cut: "SEND: Luis Castil…"); the desktop has room for it.
    const send = (name: string) => `SEND: ${layout === 'html' ? name.split(' ').pop() : name}`;

    it('does not offer the trailing runner alone while the lead runner holds the base ahead', () => {
        const state = makeState({
            phase: 'extra_base_offer', lastOutcome: 'S',
            bases: { first: 'a3', second: 'a2', third: 'a1' },
            extraBaseEligible: [lead, trailing],
        });
        const { texts, find, onAction } = renderActions(state, layout, 'away');
        expect(texts.map(t => t.split(' | ')[0])).toEqual([send('Hitter a1'), 'SEND ALL', 'HOLD RUNNERS']);

        find('SEND ALL')!.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(onAction).toHaveBeenCalledWith({ type: 'SEND_RUNNERS', runnerIds: ['a1', 'a2'] });
    });

    it('offers a lone runner whose target base is open', () => {
        const state = makeState({
            phase: 'extra_base_offer', lastOutcome: 'S',
            bases: { first: 'a3', second: 'a2', third: null },
            extraBaseEligible: [trailing],
        });
        const { texts, find, onAction } = renderActions(state, layout, 'away');
        expect(texts.map(t => t.split(' | ')[0])).toEqual([send('Hitter a2'), 'HOLD RUNNERS']);

        find(send('Hitter a2'))!.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(onAction).toHaveBeenCalledWith({ type: 'SEND_RUNNERS', runnerIds: ['a2'] });
    });
});

// ---------------------------------------------------------------------------

describe.each(LAYOUTS)('pitch math preview (%s)', (layout) => {
    it('ignores the previous pitch\'s fatigue when a fresh pitcher is on the mound', () => {
        // Bottom of the 8th. The tired home starter threw the last pitch at
        // -1; the away pitcher now on the mound is good for nine.
        const state = makeState({
            inning: 8, halfInning: 'bottom', phase: 'pitch', fatiguePenalty: 1,
            awayTeam: team('a', { pitcher: pitcher('aP', { control: 5, ip: 9 }) }),
            homeTeam: team('h', { lineup: SLOTS.map((slot, i) => hitter(`h${i + 1}`, slot, { onBase: 11 })) }),
        });
        const { find } = renderActions(state, layout, 'away');
        expect(find('ROLL PITCH')?.text).toBe('ROLL PITCH | d20+Ctrl(5) vs OB(11)');
    });

    it('shows the fatigue the next pitch will actually carry', () => {
        // First pitch of the 8th by a starter good for six: state.fatiguePenalty
        // still holds what the other team's pitcher last threw with.
        const state = makeState({
            inning: 8, phase: 'pitch', fatiguePenalty: 0,
            homeTeam: team('h', { pitcher: pitcher('hP', { control: 4, ip: 6, icons: ['20'] }) }),
        });
        const { find } = renderActions(state, layout, 'home');
        expect(find('ROLL PITCH')?.text).toBe('ROLL PITCH | d20+Ctrl(4-2=2) vs OB(10)');
        expect(find('USE 20 ICON')?.text).toBe('USE 20 ICON | d20+Ctrl(4-2+3=5) vs OB(10)');
    });

    it('counts the series-fatigue penalty and runs allowed', () => {
        const state = makeState({
            inning: 9, phase: 'pitch',
            homeTeam: team('h', {
                pitcher: pitcher('hP', { control: 5, ip: 2, ipPenalty: 1, role: 'Reliever' }),
                pitcherEntryInning: 9,
                pitcherStats: { hP: { ip: 0, h: 3, r: 3, bb: 0, ibb: 0, so: 0, hr: 0, bf: 4 } },
            }),
        });
        const { find } = renderActions(state, layout, 'home');
        expect(find('ROLL PITCH')?.text).toBe('ROLL PITCH | d20+Ctrl(5-1=4) vs OB(10)');
    });

    it('floors effective control at zero, as the server does', () => {
        const state = makeState({
            inning: 9, phase: 'pitch',
            homeTeam: team('h', { pitcher: pitcher('hP', { control: 1, ip: 5 }) }),
        });
        const { find } = renderActions(state, layout, 'home');
        expect(find('ROLL PITCH')?.text).toBe('ROLL PITCH | d20+Ctrl(1-4=0) vs OB(10)');
    });

    it('applies an RP bonus only for the pitcher who activated it', () => {
        const withRp = (rpActivePitcherId: string) => makeState({
            inning: 7, phase: 'pitch', controlModifier: 3, rpActivePitcherId,
            homeTeam: team('h', { pitcher: pitcher('hP', { control: 4, ip: 9 }) }),
        });
        expect(renderActions(withRp('hP'), layout, 'home').find('ROLL PITCH')?.text)
            .toBe('ROLL PITCH | d20+Ctrl(4+3=7) vs OB(10)');
        expect(renderActions(withRp('someone-else'), layout, 'home').find('ROLL PITCH')?.text)
            .toBe('ROLL PITCH | d20+Ctrl(4) vs OB(10)');
    });
});

describe('game-over card', () => {
    // Home won 7-6.
    const final = makeState({ isOver: true, winnerId: 'h-user', score: { home: 7, away: 6 } });
    const renderOver = (layout: Layout, over: Partial<Parameters<typeof ActionButtons>[0]> = {}) => {
        const props = {
            layout, state: final, myRole: 'home' as const, isMyTurn: false, onAction: vi.fn(),
            battingTeam: final.homeTeam, fieldingTeam: final.awayTeam, hasRunners: false,
            outcomeNames: {}, onShowSubPanel: vi.fn(), oppName: 'the_big_unit_51',
            onExit: vi.fn(), onShowBoxScore: vi.fn(), ...over,
        };
        const buttons = <ActionButtons {...props} />;
        return { props, ...render(layout === 'svg' ? <svg>{buttons}</svg> : buttons) };
    };

    it('reads the score from my side, labelled', () => {
        expect(finalScoreLine(final, 'home', 'the_big_unit_51')).toBe('YOU 7 – 6 THE_BIG_UNIT_51');
        expect(finalScoreLine(final, 'away', 'skipper_joe')).toBe('YOU 6 – 7 SKIPPER_JOE');
        expect(finalScoreLine(final, 'home', 'a_very_long_username')).toBe('YOU 7 – 6 A_VERY_LONG_USE…');
    });

    it('mobile: offers the box score and the lobby when no series game follows', () => {
        const { container, props } = renderOver('html');
        expect(container.textContent).toContain('YOU WIN!');
        expect(container.textContent).toContain('YOU 7 – 6 THE_BIG_UNIT_51');
        const byLabel = (l: string) => Array.from(container.querySelectorAll('button')).find(b => b.textContent === l);
        byLabel('BOX SCORE')!.click();
        byLabel('EXIT TO LOBBY')!.click();
        expect(props.onShowBoxScore).toHaveBeenCalled();
        expect(props.onExit).toHaveBeenCalled();
    });

    it('mobile: shows READY UP instead while the series goes on', () => {
        const { container } = renderOver('html', { seriesStatus: 'in-progress', onToggleReadyForNext: vi.fn(), myReadyForNext: true });
        const labels = Array.from(container.querySelectorAll('button')).map(b => b.textContent);
        expect(labels).toEqual(['READY ✓Tap to cancel']);
    });

    it('desktop: offers a way back to the lobby beside the card', () => {
        const { container, props } = renderOver('svg');
        const lobby = Array.from(container.querySelectorAll('g.roll-button')).find(g => g.textContent?.startsWith('BACK TO LOBBY'));
        lobby!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(props.onExit).toHaveBeenCalled();
        expect(container.textContent).toContain('YOU 7 – 6 THE_BIG_UNIT_51');
    });
});

describe('mobile waiting bar', () => {
    const waiting = (recentLog?: string[]) => {
        const state = makeState({ phase: 'swing' });
        return render(
            <ActionButtons layout="html" state={state} myRole="home" isMyTurn={false} onAction={vi.fn()}
                battingTeam={state.awayTeam} fieldingTeam={state.homeTeam} hasRunners={false}
                outcomeNames={{}} onShowSubPanel={vi.fn()} recentLog={recentLog} />,
        ).container;
    };

    it('lists the latest plays above the waiting message', () => {
        const c = waiting(['Swing: 15 -> Single', 'Hitter a2 vs Pitcher hP', 'Pitch: 3 + 4 = 7 vs OB 10']);
        expect(Array.from(c.querySelectorAll('.gb-m-actions-log li')).map(li => li.textContent))
            .toEqual(['Swing: 15 -> Single', 'Hitter a2 vs Pitcher hP', 'Pitch: 3 + 4 = 7 vs OB 10']);
        expect(c.querySelector('.gb-m-actions-wait')?.textContent).toBe('Batter swinging...');
    });

    it('is just the message before anything has happened', () => {
        const c = waiting([]);
        expect(c.querySelector('.gb-m-actions-log')).toBeNull();
        expect(c.querySelector('.gb-m-actions-wait')?.textContent).toBe('Batter swinging...');
    });

    it('says the opponent is gone rather than what they would be doing', () => {
        const state = makeState({ phase: 'swing' });
        const props = {
            state, myRole: 'home' as const, isMyTurn: false, onAction: vi.fn(),
            battingTeam: state.awayTeam, fieldingTeam: state.homeTeam, hasRunners: false,
            outcomeNames: {}, onShowSubPanel: vi.fn(), opponentDisconnected: true,
        };
        const phone = render(<ActionButtons layout="html" {...props} />).container;
        expect(phone.querySelector('.gb-m-actions-wait')?.textContent).toBe('Waiting for opponent to reconnect...');
        const desktop = render(<svg><ActionButtons {...props} /></svg>).container;
        expect(desktop.textContent).toContain('Waiting for opponent to reconnect...');
        expect(desktop.textContent).not.toContain('Batter swinging...');
    });
});
