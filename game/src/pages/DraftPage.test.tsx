/**
 * DraftPage driven through a fake WebSocket: the page is rendered for real
 * and the test plays the server, so these cover the message handling and the
 * set-lineup interactions without a browser or a backend.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, within, act, fireEvent, waitFor } from '@testing-library/react';
import type { Card, HitterCard, PitcherCard, FieldPosition } from '../types/cards';
import type { DraftState } from '../types/draft';
import type { Team, RosterSlot } from '../types/team';
import { buildSnakeOrder, emptyDraftTeam } from '../types/draft';
import { getUser } from '../lib/auth';
import { loadCards } from '../data/cardData';
import DraftPage from './DraftPage';

// ---------------------------------------------------------------------------
// A small card pool
// ---------------------------------------------------------------------------

function hitter(name: string, positions: FieldPosition[], points = 100): HitterCard {
    return {
        id: `id:${name}`, name, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base Set', points, onBase: 9, speed: 12, hand: 'R',
        positions: positions.map(position => ({ position, fielding: 1 })), icons: [],
        chart: { SO: '1-3', GB: '4-6', FB: '7-9', W: '10-12', S: '13-17', SPlus: null, DB: '18-19', TR: null, HR: '20+' },
        imagePath: `/cards/${name}.jpg`, type: 'hitter',
    };
}
function pitcher(name: string, role: PitcherCard['role'], points = 100): PitcherCard {
    return {
        id: `id:${name}`, name, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base Set', points, control: 4, ip: 6, role, hand: 'R', icons: [],
        chart: { PU: '1-2', SO: '3-8', GB: '9-13', FB: '14-17', W: '18', S: '19', DB: '20', HR: null },
        imagePath: `/cards/${name}.jpg`, type: 'pitcher',
    };
}

const LINEUP: [string, string, FieldPosition[]][] = [
    ['C', 'Cal Catcher', ['C']],
    ['1B', 'Finn First', ['1B']],
    ['2B', 'Sam Second', ['2B']],
    ['3B', 'Theo Third', ['3B']],
    ['SS', 'Shay Short', ['SS']],
    ['LF-RF-1', 'Lee Left', ['LF', 'RF']],
    ['LF-RF-2', 'Ray Right', ['LF', 'RF']],
    ['CF', 'Cy Center', ['CF']],
    ['DH', 'Dana Hitter', ['1B']],
];
const starters = LINEUP.map(([, name, positions]) => hitter(name, positions));
const rotation = ['Ace One', 'Arm Two', 'Arm Three', 'Arm Four'].map(n => pitcher(n, 'Starter'));
const bullpen = [pitcher('Rel One', 'Reliever'), pitcher('Rel Two', 'Reliever'), pitcher('Rel Three', 'Reliever'), pitcher('Clo One', 'Closer')];
const bench = ['Ben One', 'Ben Two', 'Ben Three'].map(n => hitter(n, ['1B'], 50));
// Cards nobody has drafted, for the picking phase.
const freeAgents: Card[] = [
    hitter('Free Catcher', ['C'], 300), hitter('Free Short', ['SS'], 200), hitter('Free Center', ['CF'], 150),
    pitcher('Free Starter', 'Starter', 250), pitcher('Free Closer', 'Closer', 120),
    ...Array.from({ length: 12 }, (_, i) => hitter(`Depth Bat ${i}`, ['C', '2B', '3B', 'SS', 'LF', 'RF', 'CF'], 10)),
    ...Array.from({ length: 6 }, (_, i) => pitcher(`Depth Arm ${i}`, 'Starter', 10)),
    ...Array.from({ length: 6 }, (_, i) => pitcher(`Depth Pen ${i}`, 'Reliever', 10)),
];
const POOL: Card[] = [...starters, ...rotation, ...bullpen, ...bench, ...freeAgents];

vi.mock('../data/cardData', () => ({
    loadCards: vi.fn(async () => ({ all: POOL, hitters: [], pitchers: [] })),
}));
vi.mock('../lib/auth', () => ({
    getUser: vi.fn(async () => ({ id: 'user-home' })),
}));
vi.mock('../lib/games', () => ({
    GAME_SERVER_URL: 'ws://game-server.test',
    getGame: vi.fn(async () => ({ id: 'game-1', home_user_id: 'user-home', away_user_id: 'user-away' })),
    getMyRole: (game: { home_user_id: string; away_user_id: string }, userId: string) =>
        game.home_user_id === userId ? 'home' : game.away_user_id === userId ? 'away' : null,
}));

// ---------------------------------------------------------------------------
// Fake WebSocket: the test is the server
// ---------------------------------------------------------------------------

class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    static instances: FakeSocket[] = [];

    readyState = FakeSocket.CONNECTING;
    sent: any[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;

    constructor(public url: string) {
        FakeSocket.instances.push(this);
    }
    send(data: string) { this.sent.push(JSON.parse(data)); }
    close() {
        this.readyState = FakeSocket.CLOSED;
        this.onclose?.();
    }

    // --- driven by the test ---
    open() {
        this.readyState = FakeSocket.OPEN;
        act(() => { this.onopen?.(); });
    }
    receive(message: object) {
        act(() => { this.onmessage?.({ data: JSON.stringify(message) }); });
    }
    drop() {
        this.readyState = FakeSocket.CLOSED;
        act(() => { this.onclose?.(); });
    }
    actions() {
        return this.sent.filter(m => m.type === 'action').map(m => m.action);
    }
}

// ---------------------------------------------------------------------------
// Server-side states
// ---------------------------------------------------------------------------

function draftState(overrides: Partial<DraftState> = {}): DraftState {
    return {
        type: 'draft',
        pickOrder: buildSnakeOrder(),
        pickIndex: 0,
        home: emptyDraftTeam(5000),
        away: emptyDraftTeam(5000),
        picks: [],
        ...overrides,
    };
}

/** The default lineup the server builds once the draft is complete. */
function defaultLineup(): Team {
    const slots: RosterSlot[] = [
        ...starters.map((card, i) => ({ card, assignedPosition: LINEUP[i][0], battingOrder: i + 1, isBackup: false })),
        ...rotation.map((card, i) => ({ card, assignedPosition: `Starter-${i + 1}`, battingOrder: null, isBackup: false })),
        ...bullpen.map(card => ({ card, assignedPosition: card.role === 'Closer' ? 'Closer' : 'Reliever', battingOrder: null, isBackup: false })),
        ...bench.map(card => ({ card, assignedPosition: 'bench', battingOrder: null, isBackup: true })),
    ];
    return { name: 'Home', slots, rules: 'AL' };
}

/**
 * The set-lineup state as the server shows it to the home player: fresh
 * objects every time, like a message parsed off the wire, and without the
 * opponent's lineup once they have submitted it.
 */
function settingLineupState(flags: { homeSubmitted?: boolean; awaySubmitted?: boolean } = {}) {
    const state = JSON.parse(JSON.stringify({
        type: 'setting_lineup',
        draft: draftState({ pickIndex: 40 }),
        homeLineup: defaultLineup(),
        awayLineup: { name: 'Away', slots: [], rules: 'AL' },
        homeSubmitted: false,
        awaySubmitted: false,
        ...flags,
    }));
    if (state.awaySubmitted) delete state.awayLineup;
    return state;
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const onBack = vi.fn();
const onPlayStart = vi.fn();

async function mountDraft() {
    const view = render(<DraftPage gameId="game-1" onBack={onBack} onPlayStart={onPlayStart} />);
    await waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0];
    socket.open();
    return { socket, ...view };
}

/** Mount and bring the page to the set-lineup screen with both players connected. */
async function mountSetLineup() {
    const mounted = await mountDraft();
    mounted.socket.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 2 });
    mounted.socket.receive({ type: 'draft_complete', state: settingLineupState() });
    await screen.findByText('Set Your Lineup');
    return mounted;
}

/** Mount and bring the page to the picking phase with home (me) on the clock. */
async function mountPicking(state: DraftState = draftState()) {
    const mounted = await mountDraft();
    mounted.socket.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 2 });
    mounted.socket.receive({ type: 'draft_state', state, turn: state.pickOrder[state.pickIndex] });
    await screen.findByText(/Pick \d+ \/ 40/);
    return mounted;
}

function poolCard(name: string): HTMLElement {
    return within(document.querySelector('.draft-grid') as HTMLElement).getByText(name).closest('button') as HTMLElement;
}
const tooltip = () => document.querySelector('.card-tooltip');

/** Hover long enough for a tooltip to appear, if one is going to. */
function hoverAndWait(el: HTMLElement) {
    fireEvent.mouseEnter(el);
    act(() => { vi.advanceTimersByTime(1000); });
}

function stubViewport({ phone }: { phone: boolean }) {
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: phone && query.includes('max-width: 899px'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
    }));
}

function row(title: 'Position Assignment' | 'Batting Order' | 'Starting Rotation'): HTMLElement {
    return screen.getByRole('heading', { name: title }).closest('section') as HTMLElement;
}
/** The slot box in a row that currently holds the named player. */
function slotOf(rowEl: HTMLElement, playerName: string): HTMLElement {
    return cardOf(rowEl, playerName).closest('.setlineup-slot') as HTMLElement;
}
function cardOf(rowEl: HTMLElement, playerName: string): HTMLElement {
    // By the slot's own name label: an open tooltip repeats the name.
    return within(rowEl).getByText(playerName, { selector: '.setlineup-slot-name' })
        .closest('.setlineup-slot-card') as HTMLElement;
}
function labelOf(rowEl: HTMLElement, playerName: string): string {
    return slotOf(rowEl, playerName).querySelector('.setlineup-slot-label')!.textContent!;
}

function drag(from: HTMLElement, onto: HTMLElement) {
    const data: Record<string, string> = {};
    const dataTransfer = {
        setData: (type: string, value: string) => { data[type] = value; },
        getData: (type: string) => data[type] ?? '',
        effectAllowed: 'none',
    };
    fireEvent.dragStart(from, { dataTransfer });
    fireEvent.dragOver(onto, { dataTransfer });
    fireEvent.drop(onto, { dataTransfer });
    fireEvent.dragEnd(from, { dataTransfer });
}

/** Press SUBMIT and return what was sent, as card name -> slot. */
function submitLineup(socket: FakeSocket) {
    fireEvent.click(screen.getByRole('button', { name: 'SUBMIT LINEUP' }));
    const action = socket.actions().find(a => a.type === 'SUBMIT_LINEUP');
    expect(action, 'a SUBMIT_LINEUP action should have been sent').toBeTruthy();
    const position: Record<string, string> = {};
    const order: Record<string, number | null> = {};
    for (const slot of action.lineup.slots as RosterSlot[]) {
        position[slot.card.name] = slot.assignedPosition;
        order[slot.card.name] = slot.battingOrder;
    }
    return { position, order, lineup: action.lineup as Team };
}

beforeEach(() => {
    FakeSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    onBack.mockClear();
    onPlayStart.mockClear();
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Set-lineup screen: drag and tap
// ---------------------------------------------------------------------------

describe('set-lineup screen', () => {
    test('submits the default lineup untouched', async () => {
        const { socket } = await mountSetLineup();
        const { position, order } = submitLineup(socket);
        expect(position['Shay Short']).toBe('SS');
        expect(position['Ace One']).toBe('Starter-1');
        expect(position['Ben One']).toBe('bench');
        expect(order['Cal Catcher']).toBe(1);
        expect(order['Dana Hitter']).toBe(9);
    });

    test('dragging within a row swaps positions, batting order and rotation', async () => {
        const { socket } = await mountSetLineup();
        drag(cardOf(row('Position Assignment'), 'Finn First'), slotOf(row('Position Assignment'), 'Dana Hitter'));
        drag(cardOf(row('Batting Order'), 'Cal Catcher'), slotOf(row('Batting Order'), 'Sam Second'));
        drag(cardOf(row('Starting Rotation'), 'Ace One'), slotOf(row('Starting Rotation'), 'Arm Four'));

        const { position, order } = submitLineup(socket);
        expect(position['Finn First']).toBe('DH');
        expect(position['Dana Hitter']).toBe('1B');
        expect(order['Cal Catcher']).toBe(3);
        expect(order['Sam Second']).toBe(1);
        expect(position['Ace One']).toBe('Starter-4');
        expect(position['Arm Four']).toBe('Starter-1');
    });

    test('tapping two cards in a row swaps them; tapping across rows does not', async () => {
        const { socket } = await mountSetLineup();
        fireEvent.click(cardOf(row('Batting Order'), 'Cal Catcher'));
        expect(slotOf(row('Batting Order'), 'Cal Catcher')).toHaveClass('picked');
        fireEvent.click(cardOf(row('Batting Order'), 'Theo Third'));
        expect(labelOf(row('Batting Order'), 'Theo Third')).toBe('#1');
        expect(labelOf(row('Batting Order'), 'Cal Catcher')).toBe('#4');

        fireEvent.click(cardOf(row('Starting Rotation'), 'Ace One'));
        fireEvent.click(cardOf(row('Position Assignment'), 'Shay Short'));
        fireEvent.click(cardOf(row('Starting Rotation'), 'Arm Two'));

        const { position, order } = submitLineup(socket);
        expect(order['Theo Third']).toBe(1);
        expect(order['Cal Catcher']).toBe(4);
        expect(position['Shay Short']).toBe('SS');
        expect(position['Ace One']).toBe('Starter-2');
        expect(position['Arm Two']).toBe('Starter-1');
    });

    test('dropping a starting pitcher on a hitter slot changes nothing', async () => {
        const { socket } = await mountSetLineup();
        drag(cardOf(row('Starting Rotation'), 'Arm Two'), slotOf(row('Position Assignment'), 'Shay Short'));
        drag(cardOf(row('Starting Rotation'), 'Arm Three'), slotOf(row('Batting Order'), 'Cal Catcher'));

        expect(within(row('Starting Rotation')).getAllByText(/^Arm |^Ace /)).toHaveLength(4);
        expect(screen.queryByText(/cannot play/)).not.toBeInTheDocument();
        const { position, order } = submitLineup(socket);
        expect(position['Shay Short']).toBe('SS');
        expect(position['Arm Two']).toBe('Starter-2');
        expect(position['Arm Three']).toBe('Starter-3');
        expect(order['Cal Catcher']).toBe(1);
    });

    test('dropping a hitter on a rotation slot changes nothing', async () => {
        const { socket } = await mountSetLineup();
        drag(cardOf(row('Batting Order'), 'Shay Short'), slotOf(row('Starting Rotation'), 'Arm Two'));
        drag(cardOf(row('Position Assignment'), 'Cy Center'), slotOf(row('Starting Rotation'), 'Ace One'));

        expect(within(row('Starting Rotation')).getAllByText(/^Arm |^Ace /)).toHaveLength(4);
        const { position } = submitLineup(socket);
        expect(position['Shay Short']).toBe('SS');
        expect(position['Cy Center']).toBe('CF');
        expect(position['Arm Two']).toBe('Starter-2');
        expect(position['Ace One']).toBe('Starter-1');
    });

    test('a drop that did not start on this screen is ignored', async () => {
        const { socket } = await mountSetLineup();
        // e.g. text dragged in from elsewhere whose payload happens to be a card id
        const dataTransfer = { getData: () => rotation[0].id, setData: () => {}, effectAllowed: 'none' };
        fireEvent.drop(slotOf(row('Position Assignment'), 'Shay Short'), { dataTransfer });
        const { position } = submitLineup(socket);
        expect(position['Shay Short']).toBe('SS');
        expect(position['Ace One']).toBe('Starter-1');
    });

    test('edits survive the opponent submitting their lineup', async () => {
        const { socket } = await mountSetLineup();
        drag(cardOf(row('Batting Order'), 'Cal Catcher'), slotOf(row('Batting Order'), 'Sam Second'));
        drag(cardOf(row('Starting Rotation'), 'Ace One'), slotOf(row('Starting Rotation'), 'Arm Four'));
        drag(cardOf(row('Position Assignment'), 'Finn First'), slotOf(row('Position Assignment'), 'Dana Hitter'));

        // The server broadcasts the whole setting-lineup state again; my lineup
        // in it is still the untouched default.
        socket.receive({ type: 'set_lineup_update', state: settingLineupState({ awaySubmitted: true }) });

        expect(screen.getByText('Opponent ready ✓')).toBeInTheDocument();
        expect(labelOf(row('Batting Order'), 'Sam Second')).toBe('#1');
        const { position, order } = submitLineup(socket);
        expect(order['Sam Second']).toBe(1);
        expect(order['Cal Catcher']).toBe(3);
        expect(position['Ace One']).toBe('Starter-4');
        expect(position['Finn First']).toBe('DH');
    });

    test('edits survive a reconnect that re-sends the draft result', async () => {
        const { socket } = await mountSetLineup();
        fireEvent.click(cardOf(row('Batting Order'), 'Dana Hitter'));
        fireEvent.click(cardOf(row('Batting Order'), 'Cal Catcher'));

        socket.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 2 });
        socket.receive({ type: 'draft_complete', state: settingLineupState() });

        const { order } = submitLineup(socket);
        expect(order['Dana Hitter']).toBe(1);
        expect(order['Cal Catcher']).toBe(9);
    });

    test('after submitting, the screen waits for the opponent and then for the game', async () => {
        const { socket } = await mountSetLineup();
        submitLineup(socket);
        socket.receive({ type: 'set_lineup_update', state: settingLineupState({ homeSubmitted: true }) });
        expect(screen.getByText('LINEUP SUBMITTED')).toBeInTheDocument();
        expect(screen.getByText('Waiting for opponent to submit lineup…')).toBeInTheDocument();

        socket.receive({ type: 'set_lineup_update', state: settingLineupState({ homeSubmitted: true, awaySubmitted: true }) });
        expect(screen.getByText('Starting game…')).toBeInTheDocument();
        socket.receive({ type: 'game_state', state: {}, turn: 'home' });
        expect(onPlayStart).toHaveBeenCalledWith('game-1');
    });

    test('a picked hitter is ringed only in its own row, and out-of-position swaps are marked', async () => {
        await mountSetLineup();
        fireEvent.click(cardOf(row('Position Assignment'), 'Dana Hitter'));

        expect(slotOf(row('Position Assignment'), 'Dana Hitter')).toHaveClass('picked');
        // The same hitter in Batting Order cannot take a tap from this pick.
        expect(slotOf(row('Batting Order'), 'Dana Hitter')).not.toHaveClass('picked');
        expect(slotOf(row('Batting Order'), 'Shay Short')).not.toHaveClass('tap-target');

        // Every other slot in the row is a target. The DH (a first baseman)
        // and Finn can trade 1B and DH, but neither Dana nor the catcher
        // could then play where they land.
        const first = slotOf(row('Position Assignment'), 'Finn First');
        expect(first).toHaveClass('tap-target');
        expect(first).not.toHaveClass('bad');
        expect(slotOf(row('Position Assignment'), 'Cal Catcher')).toHaveClass('tap-target', 'bad');
    });

    test('a slot whose occupant cannot play it says so in words', async () => {
        await mountSetLineup();
        fireEvent.click(cardOf(row('Position Assignment'), 'Cal Catcher'));
        fireEvent.click(cardOf(row('Position Assignment'), 'Shay Short'));

        expect(within(slotOf(row('Position Assignment'), 'Cal Catcher')).getByText("can't play SS")).toBeInTheDocument();
        expect(within(slotOf(row('Position Assignment'), 'Shay Short')).getByText("can't play C")).toBeInTheDocument();
    });

    test('an illegal position swap is flagged and blocks submit until it is undone', async () => {
        await mountSetLineup();
        drag(cardOf(row('Position Assignment'), 'Cal Catcher'), slotOf(row('Position Assignment'), 'Shay Short'));
        expect(screen.getByText('Cal Catcher cannot play SS')).toBeInTheDocument();
        // Shown beside SUBMIT: the first reason, and how many more there are.
        const footer = document.querySelector('.setlineup-footer') as HTMLElement;
        expect(footer).toHaveTextContent('Cal Catcher cannot play SS (+1 more)');
        expect(within(footer).getByRole('button', { name: 'SUBMIT LINEUP' })).toBeDisabled();

        drag(cardOf(row('Position Assignment'), 'Cal Catcher'), slotOf(row('Position Assignment'), 'Shay Short'));
        expect(screen.queryByText(/cannot play/)).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'SUBMIT LINEUP' })).toBeEnabled();
    });
});

// ---------------------------------------------------------------------------
// Card tooltips
// ---------------------------------------------------------------------------

describe('card tooltips', () => {
    test('hovering a pool card shows its tooltip after a delay and leaving hides it', async () => {
        stubViewport({ phone: false });
        await mountPicking();
        vi.useFakeTimers();
        const card = poolCard('Free Catcher');

        fireEvent.mouseEnter(card);
        expect(tooltip()).toBeNull();
        act(() => { vi.advanceTimersByTime(400); });
        expect(tooltip()).toHaveTextContent('Free Catcher');

        fireEvent.mouseLeave(card);
        expect(tooltip()).toBeNull();
    });

    test('clicking a pool card opens the confirm dialog without a tooltip on top of it', async () => {
        stubViewport({ phone: false });
        await mountPicking();
        vi.useFakeTimers();
        const card = poolCard('Free Catcher');

        // A tap delivers mouseenter immediately followed by click.
        fireEvent.mouseEnter(card);
        fireEvent.click(card);
        act(() => { vi.advanceTimersByTime(1000); });

        expect(screen.getByText('Where does this player go?')).toBeInTheDocument();
        expect(tooltip()).toBeNull();
    });

    test('on a phone-width screen no hover tooltip opens anywhere on the draft screen', async () => {
        stubViewport({ phone: true });
        const state = draftState({ pickIndex: 1, picks: [{ pickNumber: 1, actor: 'home', cardId: starters[0].id, bucket: 'starterHitter' }] });
        state.home.starterHitters = [starters[0].id];
        await mountPicking(state);
        vi.useFakeTimers();

        hoverAndWait(poolCard('Free Catcher'));
        expect(tooltip()).toBeNull();
        for (const name of screen.getAllByText('Cal Catcher')) {
            hoverAndWait(name);
            expect(tooltip()).toBeNull();
        }
    });

    test('on a phone, tapping a roster or pick-history name opens its card until it is closed', async () => {
        stubViewport({ phone: true });
        const state = draftState({ pickIndex: 1, picks: [{ pickNumber: 1, actor: 'home', cardId: starters[0].id, bucket: 'starterHitter' }] });
        state.home.starterHitters = [starters[0].id];
        await mountPicking(state);

        const names = screen.getAllByText('Cal Catcher');
        expect(names.length).toBeGreaterThanOrEqual(2); // roster panel + pick history
        for (const name of names) {
            // What a touch browser sends for a tap.
            fireEvent.mouseEnter(name);
            fireEvent.click(name);
            expect(tooltip()).toHaveTextContent('Cal Catcher');
            // The overlay now covers the name; that is not a reason to close it.
            fireEvent.mouseLeave(name);
            expect(tooltip()).toHaveTextContent('Cal Catcher');

            fireEvent.click(screen.getByRole('button', { name: 'Close' }));
            expect(tooltip()).toBeNull();
        }

        // Tapping outside the card closes it too.
        fireEvent.click(names[0]);
        fireEvent.click(document.querySelector('.ct-backdrop') as HTMLElement);
        expect(tooltip()).toBeNull();
    });

    test('on a phone, tapping a pool card on the opponent\'s clock opens its full card to scout', async () => {
        stubViewport({ phone: true });
        await mountPicking(draftState({ pickIndex: 1 }));

        fireEvent.mouseEnter(poolCard('Free Catcher'));
        fireEvent.click(poolCard('Free Catcher'));

        expect(tooltip()).toHaveTextContent('Free Catcher');
        expect(screen.queryByText('Where does this player go?')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(tooltip()).toBeNull();
    });

    test('the confirm dialog gives the stat line, and on a phone the card opens in full', async () => {
        stubViewport({ phone: true });
        await mountPicking();
        fireEvent.click(poolCard('Free Catcher'));

        const dialog = document.querySelector('.draft-modal') as HTMLElement;
        expect(within(dialog).getByText('OB 9 · Spd 12 · C')).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Show full card' }));
        expect(tooltip()).toHaveTextContent('Free Catcher');
        // Closing the card leaves the pick still to be confirmed.
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(tooltip()).toBeNull();
        expect(screen.getByText('Where does this player go?')).toBeInTheDocument();
    });

    test('on desktop a click on a name opens nothing; the tooltip is hover only', async () => {
        stubViewport({ phone: false });
        const state = draftState({ pickIndex: 1, picks: [{ pickNumber: 1, actor: 'home', cardId: starters[0].id, bucket: 'starterHitter' }] });
        state.home.starterHitters = [starters[0].id];
        await mountPicking(state);

        fireEvent.click(screen.getAllByText('Cal Catcher')[0]);
        expect(tooltip()).toBeNull();
    });

    test('roster names and pick history still show a tooltip on desktop', async () => {
        stubViewport({ phone: false });
        const state = draftState({ pickIndex: 1, picks: [{ pickNumber: 1, actor: 'home', cardId: starters[0].id, bucket: 'starterHitter' }] });
        state.home.starterHitters = [starters[0].id];
        await mountPicking(state);
        vi.useFakeTimers();

        const names = screen.getAllByText('Cal Catcher');
        expect(names.length).toBeGreaterThanOrEqual(2); // roster panel + pick history
        for (const name of names) {
            hoverAndWait(name);
            expect(tooltip()).toHaveTextContent('Cal Catcher');
            fireEvent.mouseLeave(name);
            expect(tooltip()).toBeNull();
        }
    });

    test('set-lineup cards: tooltip on desktop hover, none on a phone, none once a card is picked', async () => {
        stubViewport({ phone: false });
        const desktop = await mountSetLineup();
        vi.useFakeTimers();
        hoverAndWait(cardOf(row('Batting Order'), 'Shay Short'));
        expect(tooltip()).toHaveTextContent('Shay Short');
        // Tapping picks the card; the tooltip gets out of the way.
        fireEvent.click(cardOf(row('Batting Order'), 'Shay Short'));
        expect(tooltip()).toBeNull();
        hoverAndWait(cardOf(row('Batting Order'), 'Cal Catcher'));
        expect(tooltip()).toBeNull();
        // Read-only rows (bullpen, bench) have tooltips too.
        fireEvent.click(document.querySelector('.setlineup-body') as HTMLElement);
        hoverAndWait(screen.getByText('Ben One').closest('.setlineup-readonly-row') as HTMLElement);
        expect(tooltip()).toHaveTextContent('Ben One');
        vi.useRealTimers();
        desktop.unmount();

        FakeSocket.instances = [];
        stubViewport({ phone: true });
        await mountSetLineup();
        vi.useFakeTimers();
        hoverAndWait(cardOf(row('Batting Order'), 'Shay Short'));
        hoverAndWait(screen.getByText('Ben One').closest('.setlineup-readonly-row') as HTMLElement);
        expect(tooltip()).toBeNull();
    });
});

// ---------------------------------------------------------------------------
// Picking
// ---------------------------------------------------------------------------

describe('picking', () => {
    test('pool card images load lazily', async () => {
        await mountPicking();
        const images = document.querySelectorAll('.draft-grid img');
        expect(images.length).toBe(POOL.length);
        for (const img of images) {
            expect(img).toHaveAttribute('loading', 'lazy');
            expect(img).toHaveAttribute('decoding', 'async');
        }
    });

    test('a hitter asks starter or bench, and the confirmed pick is sent to the server', async () => {
        const { socket } = await mountPicking();
        fireEvent.click(poolCard('Free Catcher'));
        expect(screen.getByText('Where does this player go?')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Bench — 60 pts' }));

        expect(socket.actions()).toContainEqual({ type: 'DRAFT_PICK', cardId: 'id:Free Catcher', bucket: 'benchHitter' });
        expect(screen.queryByText('Where does this player go?')).not.toBeInTheDocument();
    });

    test('a pitcher has one destination and the pick can be cancelled', async () => {
        const { socket } = await mountPicking();
        fireEvent.click(poolCard('Free Starter'));
        expect(screen.getByText('Confirm this pick?')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Starting Rotation — 250 pts' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(screen.queryByText('Confirm this pick?')).not.toBeInTheDocument();
        expect(socket.actions().filter(a => a.type === 'DRAFT_PICK')).toHaveLength(0);
    });

    test('a hitter that can only go to the bench is priced as a bench pick', async () => {
        const state = draftState();
        state.home.starterHitters = starters.map(c => c.id);
        await mountPicking(state);

        expect(within(poolCard('Free Catcher')).getByText('Bench 60 pts')).toBeInTheDocument();
        expect(within(poolCard('Free Starter')).getByText('250 pts')).toBeInTheDocument();
    });

    test('cards are not clickable while the opponent is on the clock', async () => {
        const { socket } = await mountPicking(draftState({ pickIndex: 1 }));
        expect(screen.getByText("OPPONENT'S PICK")).toBeInTheDocument();
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'true');
        fireEvent.click(poolCard('Free Catcher'));
        expect(screen.queryByText('Where does this player go?')).not.toBeInTheDocument();

        // The opponent picks; the board updates and it is my turn again.
        const next = draftState({ pickIndex: 3, picks: [] });
        next.away.starterHitters = ['id:Free Catcher', 'id:Free Short'];
        socket.receive({ type: 'draft_state', state: next, turn: 'home' });
        expect(screen.getByText('YOUR PICK')).toBeInTheDocument();
        expect(within(document.querySelector('.draft-grid') as HTMLElement).queryByText('Free Catcher')).not.toBeInTheDocument();
        expect(poolCard('Free Center')).toHaveAttribute('aria-disabled', 'false');
    });
});

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

describe('connection', () => {
    test('joins the game as soon as the socket opens', async () => {
        const { socket } = await mountDraft();
        expect(socket.sent[0]).toEqual({ type: 'join_game', gameId: 'game-1', userId: 'user-home', role: 'home' });
    });

    test('connects to the configured game server', async () => {
        const { socket } = await mountDraft();
        expect(socket.url).toBe('ws://game-server.test');
    });

    test('a parent re-render with new callbacks keeps the same socket', async () => {
        const { socket, rerender } = await mountPicking();
        const laterOnPlayStart = vi.fn();
        // App passes inline arrow functions, so every render of the shell
        // hands the page new callback identities.
        rerender(<DraftPage gameId="game-1" onBack={() => {}} onPlayStart={laterOnPlayStart} />);
        await act(async () => { await Promise.resolve(); });

        expect(FakeSocket.instances).toHaveLength(1);
        expect(socket.readyState).toBe(FakeSocket.OPEN);

        socket.receive({ type: 'game_state', state: {}, turn: 'home' });
        expect(laterOnPlayStart).toHaveBeenCalledWith('game-1');
        expect(onPlayStart).not.toHaveBeenCalled();
    });

    test('a server rejection is a dismissible notice, not a dead end', async () => {
        const { socket } = await mountPicking();
        socket.receive({ type: 'error', message: 'Not your pick — waiting for away' });

        expect(screen.getByRole('alert')).toHaveTextContent('Not your pick — waiting for away');
        expect(screen.getByText('YOUR PICK')).toBeInTheDocument();
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'false');

        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    test('a refused action is a brief notice that clears itself, and the draft carries on', async () => {
        const { socket } = await mountPicking();
        vi.useFakeTimers();
        socket.receive({ type: 'action_rejected', message: 'Not your pick — waiting for away' });

        expect(screen.getByRole('alert')).toHaveTextContent('Not your pick — waiting for away');
        expect(screen.getByText('YOUR PICK')).toBeInTheDocument();
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'false');
        expect(screen.queryByRole('button', { name: 'Back to Lobby' })).not.toBeInTheDocument();

        act(() => { vi.advanceTimersByTime(6000); });
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByText('YOUR PICK')).toBeInTheDocument();
    });

    test('a later notice is not cut short by an earlier refusal', async () => {
        const { socket } = await mountPicking();
        vi.useFakeTimers();
        socket.receive({ type: 'action_rejected', message: 'Not your pick — waiting for away' });
        act(() => { vi.advanceTimersByTime(3000); });
        socket.receive({ type: 'error', message: 'Could not start the game from the submitted lineups.' });

        act(() => { vi.advanceTimersByTime(10_000); });
        expect(screen.getByRole('alert')).toHaveTextContent('Could not start the game');
    });

    test('a notice goes away by itself once the draft moves on', async () => {
        const { socket } = await mountPicking();
        socket.receive({ type: 'error', message: 'Pick rejected: budget' });
        expect(screen.getByRole('alert')).toBeInTheDocument();
        socket.receive({ type: 'draft_state', state: draftState({ pickIndex: 1 }), turn: 'away' });
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    test('resuming a draft alone shows it paused and blocks picking until the opponent arrives', async () => {
        const { socket } = await mountDraft();
        socket.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 1 });
        socket.receive({ type: 'draft_state', state: draftState(), turn: 'home' });
        // The server announces every join to the whole room, including mine.
        socket.receive({ type: 'player_joined', userId: 'user-home' });
        await screen.findByText('YOUR PICK');

        expect(screen.getByText(/waiting for opponent to reconnect/)).toBeInTheDocument();
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'true');

        socket.receive({ type: 'player_joined', userId: 'user-away' });
        expect(screen.queryByText(/waiting for opponent to reconnect/)).not.toBeInTheDocument();
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'false');
    });

    test('the opponent leaving pauses the draft; rejoining alone keeps it paused', async () => {
        const { socket } = await mountPicking();
        socket.receive({ type: 'player_left', userId: 'user-away' });
        expect(screen.getByText(/waiting for opponent to reconnect/)).toBeInTheDocument();
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'true');

        // My own reconnect while the opponent is still away.
        socket.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 1 });
        socket.receive({ type: 'draft_state', state: draftState(), turn: 'home' });
        expect(screen.getByText(/waiting for opponent to reconnect/)).toBeInTheDocument();
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'true');
    });

    test('a pick going through shows the opponent is there even if their arrival was missed', async () => {
        const { socket } = await mountDraft();
        socket.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 1 });
        socket.receive({ type: 'draft_state', state: draftState({ pickIndex: 1 }), turn: 'away' });
        await screen.findByText("OPPONENT'S PICK");
        expect(screen.getByText(/waiting for opponent to reconnect/)).toBeInTheDocument();

        // No player_joined reached us, but the opponent's pick was accepted,
        // which the server only does with both players connected.
        socket.receive({ type: 'draft_state', state: draftState({ pickIndex: 3 }), turn: 'home' });
        expect(screen.queryByText(/waiting for opponent to reconnect/)).not.toBeInTheDocument();
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'false');
    });

    test('losing my own connection is shown, blocks picking, and clears on reconnect', async () => {
        const { socket } = await mountPicking();
        vi.useFakeTimers();
        socket.drop();

        expect(screen.getByRole('status')).toHaveTextContent(/Connection lost.*reconnecting in 1s/i);
        expect(screen.getByText('YOUR PICK')).toBeInTheDocument();
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'true');

        act(() => { vi.advanceTimersByTime(1000); });
        expect(FakeSocket.instances).toHaveLength(2);
        const next = FakeSocket.instances[1];
        next.open();
        expect(next.sent[0]).toMatchObject({ type: 'join_game', gameId: 'game-1', role: 'home' });
        // Open is not enough: the server has to confirm the join first.
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'true');
        next.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 2 });
        next.receive({ type: 'draft_state', state: draftState(), turn: 'home' });

        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'false');
    });

    test('a pick confirmed just as the connection drops is not sent, and the page says so', async () => {
        const { socket } = await mountPicking();
        fireEvent.click(poolCard('Free Starter'));
        vi.useFakeTimers();
        socket.drop();
        fireEvent.click(screen.getByRole('button', { name: 'Starting Rotation — 250 pts' }));

        expect(socket.actions().filter(a => a.type === 'DRAFT_PICK')).toHaveLength(0);
        expect(screen.getByRole('alert')).toHaveTextContent(/not connected/i);
        expect(screen.getByText('YOUR PICK')).toBeInTheDocument();
        expect(screen.queryByText('Confirm this pick?')).not.toBeInTheDocument();
    });

    test('when automatic reconnects run out, a button reconnects by hand', async () => {
        await mountPicking();
        vi.useFakeTimers();
        // The first drop and each failed attempt after it.
        for (let attempt = 0; attempt <= 10; attempt++) {
            FakeSocket.instances[FakeSocket.instances.length - 1].drop();
            act(() => { vi.advanceTimersByTime(15_000); });
        }
        expect(FakeSocket.instances).toHaveLength(11);
        expect(screen.getByRole('status')).toHaveTextContent(/Connection lost/);

        fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
        expect(FakeSocket.instances).toHaveLength(12);
        const next = FakeSocket.instances[11];
        next.open();
        next.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 2 });
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    test('a pick confirmed on a new socket before the server seats it is not sent', async () => {
        const { socket } = await mountPicking();
        fireEvent.click(poolCard('Free Starter'));
        vi.useFakeTimers();
        socket.drop();
        act(() => { vi.advanceTimersByTime(1000); });
        const next = FakeSocket.instances[1];
        next.open();
        // Open, but the join is still loading the game on the server.
        fireEvent.click(screen.getByRole('button', { name: 'Starting Rotation — 250 pts' }));

        expect(next.actions().filter(a => a.type === 'DRAFT_PICK')).toHaveLength(0);
        expect(screen.getByRole('alert')).toHaveTextContent('Not connected — your pick was not sent.');
    });

    test('a stale action is released without a notice', async () => {
        const { socket } = await mountSetLineup();
        fireEvent.click(screen.getByRole('button', { name: 'SUBMIT LINEUP' }));
        socket.receive({ type: 'action_rejected', message: '' });

        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'SUBMIT LINEUP' })).toBeEnabled();
    });

    test('losing the seat to another tab ends the draft here, with a way back, and never reconnects', async () => {
        const { socket } = await mountPicking();
        fireEvent.click(poolCard('Free Starter'));
        vi.useFakeTimers();

        socket.receive({ type: 'error', message: 'This game was opened in another tab or device.', fatal: true });

        expect(screen.getByText('This game was opened in another tab or device.')).toBeInTheDocument();
        expect(screen.queryByText('YOUR PICK')).not.toBeInTheDocument();
        expect(screen.queryByText('Confirm this pick?')).not.toBeInTheDocument();
        expect(socket.readyState).toBe(FakeSocket.CLOSED);
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(FakeSocket.instances).toHaveLength(1);

        fireEvent.click(screen.getByRole('button', { name: 'Back to Lobby' }));
        expect(onBack).toHaveBeenCalled();
    });

    test('a join that fails for now is tried again, and gives up after the usual attempts', async () => {
        const { socket } = await mountDraft();
        vi.useFakeTimers();
        const retryable = { type: 'error', message: 'Could not load the game. Please try again.', fatal: false, retryable: true };

        socket.receive(retryable);
        expect(socket.readyState).toBe(FakeSocket.CLOSED);
        expect(screen.queryByRole('button', { name: 'Back to Lobby' })).not.toBeInTheDocument();
        expect(screen.getByText(/Could not load the draft — reconnecting in 1s/)).toBeInTheDocument();
        act(() => { vi.advanceTimersByTime(1000); });
        expect(FakeSocket.instances).toHaveLength(2);

        // Every later attempt opens and then fails the same way.
        for (let attempt = 1; attempt < 10; attempt++) {
            const latest = FakeSocket.instances[FakeSocket.instances.length - 1];
            latest.open();
            latest.receive(retryable);
            act(() => { vi.advanceTimersByTime(15_000); });
        }
        const last = FakeSocket.instances[FakeSocket.instances.length - 1];
        last.open();
        last.receive(retryable);
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(FakeSocket.instances).toHaveLength(11);
        expect(screen.getByText('Could not load the draft.')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
        expect(FakeSocket.instances).toHaveLength(12);
        const next = FakeSocket.instances[11];
        next.open();
        next.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 2 });
        next.receive({ type: 'draft_state', state: draftState(), turn: 'home' });
        expect(screen.getByText('YOUR PICK')).toBeInTheDocument();
    });

    test('the loading screen can be left, and shows what the server says', async () => {
        const { socket } = await mountDraft();
        socket.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 1 });
        expect(screen.getByText('Waiting for opponent to join…')).toBeInTheDocument();

        socket.receive({ type: 'error', message: 'Draft is paused — waiting for opponent' });
        expect(screen.getByRole('alert')).toHaveTextContent('Draft is paused — waiting for opponent');

        fireEvent.click(screen.getByRole('button', { name: /Leave/ }));
        expect(onBack).toHaveBeenCalled();
    });

    test('a card pool that will not load is an error with a way back, not an endless wait', async () => {
        vi.mocked(loadCards).mockRejectedValueOnce(new Error('Could not load hitters.json (HTTP 404)'));
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        render(<DraftPage gameId="game-1" onBack={onBack} onPlayStart={onPlayStart} />);

        expect(await screen.findByText(/Could not load the card data/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Back to Lobby' }));
        expect(onBack).toHaveBeenCalled();
        logged.mockRestore();
    });

    test('failing to enter the draft at all shows the error with a way back', async () => {
        vi.mocked(getUser).mockResolvedValueOnce(null);
        render(<DraftPage gameId="game-1" onBack={onBack} onPlayStart={onPlayStart} />);
        expect(await screen.findByText('Not logged in')).toBeInTheDocument();
        expect(FakeSocket.instances).toHaveLength(0);
        fireEvent.click(screen.getByRole('button', { name: 'Back to Lobby' }));
        expect(onBack).toHaveBeenCalled();
    });

    test('leaving the page closes the socket without scheduling a reconnect', async () => {
        const { socket, unmount } = await mountPicking();
        vi.useFakeTimers();
        unmount();
        expect(socket.readyState).toBe(FakeSocket.CLOSED);
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(FakeSocket.instances).toHaveLength(1);
    });
});

// ---------------------------------------------------------------------------
// Before the draft starts
// ---------------------------------------------------------------------------

describe('readying up', () => {
    const readies = (socket: FakeSocket) => socket.actions().filter(a => a.type === 'READY_FOR_DRAFT');

    test('with the opponent already there, ready is sent straight away', async () => {
        const { socket } = await mountDraft();
        socket.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 2 });
        socket.receive({ type: 'draft_waiting', ready: { home: false, away: false }, players: 2 });
        expect(readies(socket)).toHaveLength(1);
        expect(screen.getByText('Waiting for both players to ready up…')).toBeInTheDocument();
    });

    test('alone, it waits for the opponent instead of sending a ready the server rejects', async () => {
        const { socket } = await mountDraft();
        socket.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 1 });
        socket.receive({ type: 'draft_waiting', ready: { home: false, away: false }, players: 1 });
        expect(readies(socket)).toHaveLength(0);
        expect(screen.getByText('Waiting for opponent to join…')).toBeInTheDocument();

        // The opponent joins and readies up; the server tells the room.
        socket.receive({ type: 'draft_ready_update', ready: { home: false, away: true } });
        expect(readies(socket)).toHaveLength(1);

        // My own ready is echoed back; nothing more to send.
        socket.receive({ type: 'draft_ready_update', ready: { home: true, away: true } });
        expect(readies(socket)).toHaveLength(1);

        socket.receive({ type: 'draft_state', state: draftState(), turn: 'home' });
        expect(await screen.findByText('YOUR PICK')).toBeInTheDocument();
        expect(screen.queryByText(/waiting for opponent to reconnect/)).not.toBeInTheDocument();
        expect(poolCard('Free Catcher')).toHaveAttribute('aria-disabled', 'false');
    });
});

// ---------------------------------------------------------------------------
// Set-lineup screen: connection
// ---------------------------------------------------------------------------

describe('set-lineup screen connection', () => {
    test('submit waits for the connection and for the opponent', async () => {
        const { socket } = await mountSetLineup();
        const submit = () => screen.getByRole('button', { name: 'SUBMIT LINEUP' });
        expect(submit()).toBeEnabled();

        socket.receive({ type: 'player_left', userId: 'user-away' });
        expect(screen.getByText(/waiting for opponent to reconnect/)).toBeInTheDocument();
        expect(submit()).toBeDisabled();
        socket.receive({ type: 'player_joined', userId: 'user-away' });
        expect(submit()).toBeEnabled();

        vi.useFakeTimers();
        socket.drop();
        expect(screen.getByRole('status')).toHaveTextContent(/Connection lost/);
        expect(submit()).toBeDisabled();
    });

    test('a lineup submission going through shows the opponent is there', async () => {
        const mounted = await mountDraft();
        mounted.socket.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 1 });
        mounted.socket.receive({ type: 'draft_complete', state: settingLineupState() });
        await screen.findByText('Set Your Lineup');
        expect(screen.getByRole('button', { name: 'SUBMIT LINEUP' })).toBeDisabled();

        mounted.socket.receive({ type: 'set_lineup_update', state: settingLineupState({ awaySubmitted: true }) });
        expect(screen.getByRole('button', { name: 'SUBMIT LINEUP' })).toBeEnabled();
    });

    test('a rejected lineup shows the server message and keeps the edits', async () => {
        const { socket } = await mountSetLineup();
        drag(cardOf(row('Batting Order'), 'Cal Catcher'), slotOf(row('Batting Order'), 'Sam Second'));
        submitLineup(socket);
        socket.receive({ type: 'error', message: 'Slot \'1B\' assigned twice' });

        expect(screen.getByRole('alert')).toHaveTextContent("Slot '1B' assigned twice");
        expect(screen.getByText('Set Your Lineup')).toBeInTheDocument();
        expect(labelOf(row('Batting Order'), 'Sam Second')).toBe('#1');
        expect(screen.getByRole('button', { name: 'SUBMIT LINEUP' })).toBeEnabled();
    });

    test('submit can be pressed once; it comes back if the server refuses the lineup', async () => {
        const { socket } = await mountSetLineup();
        const submit = () => screen.getByRole('button', { name: 'SUBMIT LINEUP' });
        const submissions = () => socket.actions().filter(a => a.type === 'SUBMIT_LINEUP');

        fireEvent.click(submit());
        expect(submit()).toBeDisabled();
        fireEvent.click(submit());
        expect(submissions()).toHaveLength(1);

        socket.receive({ type: 'action_rejected', message: 'Draft is paused — waiting for opponent' });
        expect(submit()).toBeEnabled();
        fireEvent.click(submit());
        expect(submissions()).toHaveLength(2);
    });

    test('a submission cut off by a lost connection can be sent again after rejoining', async () => {
        const { socket } = await mountSetLineup();
        fireEvent.click(screen.getByRole('button', { name: 'SUBMIT LINEUP' }));

        vi.useFakeTimers();
        socket.drop();
        act(() => { vi.advanceTimersByTime(1000); });
        const next = FakeSocket.instances[1];
        next.open();
        next.receive({ type: 'joined', gameId: 'game-1', role: 'home', players: 2 });
        // The server never got it: the lineup it re-sends is still unsubmitted.
        next.receive({ type: 'draft_complete', state: settingLineupState() });

        expect(screen.getByRole('button', { name: 'SUBMIT LINEUP' })).toBeEnabled();
    });
});
