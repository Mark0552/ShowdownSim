import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, cleanup, fireEvent } from '@testing-library/react';
import type { GameRow, SeriesRow } from '../types/game';

// --- Collaborators -----------------------------------------------------------
// GamePage owns the socket, the series bookkeeping and the game-over flow; the
// board itself is replaced by a stub that exposes the props under test.

vi.mock('../components/game/GameBoard', () => ({
    default: (props: any) => {
        if (props.state.phase === 'board_crash') throw new Error('render failed');
        return (
            <div
                data-testid="board"
                data-my-turn={String(props.isMyTurn)}
                data-opponent-away={String(!!props.opponentDisconnected)}
                data-series={JSON.stringify(props.seriesInfo ?? null)}
                data-my-ready={String(!!props.myReadyForNext)}
                data-movements={JSON.stringify(props.pendingMovements ?? [])}
            >
                <button onClick={() => props.onAction({ type: 'ROLL_PITCH' })}>act</button>
                <button onClick={() => props.onToggleReadyForNext?.()}>ready</button>
            </div>
        );
    },
}));

/** What the client-side diff returns, when the page falls back to it. */
const diffResult = vi.hoisted(() => ({ movements: [] as unknown[] }));
vi.mock('../engine/movements', () => ({ computeRunnerMovements: vi.fn(() => diffResult.movements) }));
vi.mock('../lib/sounds', () => ({ playSound: vi.fn() }));
vi.mock('../lib/stats', () => ({ saveGameStats: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/lineups', () => ({ getLineups: vi.fn().mockResolvedValue([]) }));
vi.mock('../lib/auth', () => ({ getUser: vi.fn().mockResolvedValue({ id: 'home-id' }) }));

/** The games row as the ready-next poll sees it; `failing` makes the poll error. */
const readyRow = vi.hoisted(() => ({ home_ready_next: false, away_ready_next: false, failing: false }));

vi.mock('../lib/supabase', () => {
    const query: any = {};
    for (const m of ['select', 'eq']) query[m] = () => query;
    query.maybeSingle = () => Promise.resolve(readyRow.failing
        ? { data: null, error: { message: 'network down' } }
        : { data: { home_ready_next: readyRow.home_ready_next, away_ready_next: readyRow.away_ready_next }, error: null });
    const channel: any = { on: () => channel, subscribe: () => channel, unsubscribe: vi.fn() };
    return {
        supabase: {
            from: vi.fn(() => query),
            channel: vi.fn(() => channel),
            removeChannel: vi.fn(),
        },
    };
});

vi.mock('../lib/games', () => ({
    GAME_SERVER_URL: 'ws://game-server.test',
    getGame: vi.fn(),
    getMyRole: (game: GameRow, userId: string) =>
        game.home_user_id === userId ? 'home' : game.away_user_id === userId ? 'away' : null,
}));

vi.mock('../lib/series', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/series')>()),
    getSeries: vi.fn(),
    ensureNextSeriesGame: vi.fn(),
    syncSeriesWinsFromGames: vi.fn(),
    updateSeries: vi.fn().mockResolvedValue(undefined),
    subscribeToSeriesGames: vi.fn(() => () => {}),
    setReadyForNextGame: vi.fn(async (_gameId: string, role: 'home' | 'away', ready: boolean) => {
        readyRow[`${role}_ready_next`] = ready;
    }),
    finalizeSeriesGame: vi.fn(),
}));

import GamePage from './GamePage';
import { supabase } from '../lib/supabase';
import { getGame } from '../lib/games';
import { getSeries, ensureNextSeriesGame, syncSeriesWinsFromGames, finalizeSeriesGame } from '../lib/series';
import { computeRunnerMovements } from '../engine/movements';
import { saveGameStats } from '../lib/stats';

// --- Fake socket -------------------------------------------------------------

class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    static instances: FakeWebSocket[] = [];

    readyState = FakeWebSocket.CONNECTING;
    sent: any[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;

    constructor(public url: string) {
        FakeWebSocket.instances.push(this);
    }
    send(data: string) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = FakeWebSocket.CLOSED; }

    // Test drivers
    open() { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
    receive(msg: any) { this.onmessage?.({ data: JSON.stringify(msg) }); }
    drop() { this.readyState = FakeWebSocket.CLOSED; this.onclose?.(); }
    sentOfType(type: string) { return this.sent.filter(m => m.type === type); }
}

// --- Fixtures ----------------------------------------------------------------

function gameRow(overrides: Partial<GameRow> = {}): GameRow {
    return {
        id: 'g1',
        status: 'in_progress',
        mode: 'lineup',
        home_user_id: 'home-id',
        away_user_id: 'away-id',
        home_username: 'Homer',
        away_username: 'Visitor',
        home_lineup_id: null,
        away_lineup_id: null,
        home_ready_next: false,
        away_ready_next: false,
        state: { homeLineup: { slots: [] }, awayLineup: { slots: [] } },
        series_id: null,
        game_number: 1,
        ...overrides,
    } as GameRow;
}

function seriesRow(overrides: Partial<SeriesRow> = {}): SeriesRow {
    return {
        id: 's1',
        home_user_id: 'home-id',
        away_user_id: 'away-id',
        best_of: 3,
        home_wins: 0,
        away_wins: 0,
        status: 'waiting',
        starter_offset: 1,
        ...overrides,
    } as SeriesRow;
}

function playState(overrides: Record<string, unknown> = {}) {
    return {
        phase: 'pitch',
        isOver: false,
        winnerId: null,
        score: { home: 0, away: 0 },
        homeTeam: { userId: 'home-id', lineup: [{ cardId: 'h1' }], pitcher: { cardId: 'hp' } },
        awayTeam: { userId: 'away-id', lineup: [{ cardId: 'a1' }], pitcher: { cardId: 'ap' } },
        ...overrides,
    };
}

const finalState = () => playState({ isOver: true, winnerId: 'home-id', score: { home: 3, away: 1 } });

/** Mount the page and walk the socket through join + first state. */
async function mountInGame(row: GameRow, state: any = playState(), turn = 'home') {
    vi.mocked(getGame).mockResolvedValue(row);
    const onBack = vi.fn();
    render(<GamePage gameId={row.id} onBack={onBack} />);
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0];
    act(() => ws.open());
    act(() => ws.receive({ type: 'joined', gameId: row.id, role: 'home', players: 2 }));
    act(() => ws.receive({ type: 'game_state', state, turn }));
    await screen.findByTestId('board');
    return { ws, onBack };
}

/**
 * Advance the fake clock in half-second steps. React only re-runs effects
 * when an act() scope ends, so a single long jump would never start the
 * timers that an effect schedules in response to an earlier timer.
 */
async function passTime(ms: number) {
    for (let elapsed = 0; elapsed < ms; elapsed += 500) {
        await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    }
}

const board = () => screen.getByTestId('board');
const seriesInfo = () => JSON.parse(board().getAttribute('data-series')!);

beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    readyRow.home_ready_next = false;
    readyRow.away_ready_next = false;
    readyRow.failing = false;
    diffResult.movements = [];
    vi.mocked(computeRunnerMovements).mockClear();
    window.location.hash = '';
    vi.mocked(supabase.from).mockClear();
    vi.mocked(supabase.channel).mockClear();
    vi.mocked(getGame).mockReset();
    vi.mocked(getSeries).mockReset();
    vi.mocked(syncSeriesWinsFromGames).mockReset();
    vi.mocked(ensureNextSeriesGame).mockReset();
    vi.mocked(finalizeSeriesGame).mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

// --- Tests -------------------------------------------------------------------

describe('GamePage series record', () => {
    it('shows creator/opponent wins against this game\'s home and away sides', async () => {
        // Game 3 of a best-of-5 is hosted by the opponent, so the creator
        // (2 wins) is the AWAY side here.
        const row = gameRow({
            id: 'g3', series_id: 's1', game_number: 3,
            home_user_id: 'away-id', away_user_id: 'home-id',
        });
        vi.mocked(syncSeriesWinsFromGames).mockResolvedValue(
            seriesRow({ best_of: 5, home_wins: 2, away_wins: 0 }),
        );

        await mountInGame(row);

        expect(seriesInfo()).toMatchObject({ gameNumber: 3, bestOf: 5, homeWins: 0, awayWins: 2 });
    });
});

describe('GamePage server replies', () => {
    it('keeps the board and shows a transient message when the server rejects an action', async () => {
        const { ws } = await mountInGame(gameRow());
        vi.useFakeTimers();

        act(() => ws.receive({ type: 'action_rejected', message: 'Not your turn. Waiting for away team.' }));

        expect(screen.getByTestId('board')).toBeTruthy();
        expect(screen.getByText('Not your turn. Waiting for away team.')).toBeTruthy();
        expect(screen.queryByText('Back to Lobby')).toBeNull();

        await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
        expect(screen.queryByText('Not your turn. Waiting for away team.')).toBeNull();
        expect(screen.getByTestId('board')).toBeTruthy();
    });

    it('treats an error before any game state as fatal, with a way back', async () => {
        vi.mocked(getGame).mockResolvedValue(gameRow());
        render(<GamePage gameId="g1" onBack={vi.fn()} />);
        await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
        const ws = FakeWebSocket.instances[0];
        act(() => ws.open());

        act(() => ws.receive({ type: 'error', message: 'Missing gameId, userId, or role' }));

        expect(screen.getByText('Missing gameId, userId, or role')).toBeTruthy();
        expect(screen.getByText('Back to Lobby')).toBeTruthy();
    });

    it('ends the session on a fatal error once the board is up', async () => {
        const { ws, onBack } = await mountInGame(gameRow());

        act(() => ws.receive({ type: 'error', message: 'Could not load the game. Please try again.', fatal: true }));

        expect(screen.queryByTestId('board')).toBeNull();
        expect(screen.getByText('Could not load the game. Please try again.')).toBeTruthy();
        expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
        fireEvent.click(screen.getByText('Back to Lobby'));
        expect(onBack).toHaveBeenCalled();
    });

    it('keeps the board for an error the server marks as not fatal', async () => {
        const { ws } = await mountInGame(gameRow());

        fireEvent.click(screen.getByText('act'));
        act(() => ws.receive({ type: 'error', message: 'That action could not be processed.', fatal: false }));

        expect(screen.getByTestId('board')).toBeTruthy();
        expect(screen.getByText('That action could not be processed.')).toBeTruthy();
        expect(ws.readyState).toBe(FakeWebSocket.OPEN);
        // The refused action no longer holds the buttons.
        fireEvent.click(screen.getByText('act'));
        expect(ws.sentOfType('action')).toHaveLength(2);
    });

    it('reads an error without `fatal` from an older server as a refused action once the board is up', async () => {
        // Servers before the field sent routine refusals as 'error'.
        const { ws } = await mountInGame(gameRow());

        fireEvent.click(screen.getByText('act'));
        act(() => ws.receive({ type: 'error', message: 'Not your turn. Waiting for away team.' }));

        expect(screen.getByTestId('board')).toBeTruthy();
        expect(screen.getByText('Not your turn. Waiting for away team.')).toBeTruthy();
        expect(ws.readyState).toBe(FakeWebSocket.OPEN);
        fireEvent.click(screen.getByText('act'));
        expect(ws.sentOfType('action')).toHaveLength(2);
    });

    it('re-joins an older server that says the opponent is away as an error', async () => {
        const { ws } = await mountInGame(gameRow());

        act(() => ws.receive({ type: 'error', message: 'Waiting for opponent to reconnect' }));

        expect(ws.sentOfType('join_game')).toHaveLength(2);
    });

    it('releases a stale action silently', async () => {
        const { ws } = await mountInGame(gameRow());

        fireEvent.click(screen.getByText('act'));
        act(() => ws.receive({ type: 'action_rejected', message: '' }));

        expect(screen.queryByText('That action is not available right now.')).toBeNull();
        expect(document.body.textContent).toBe(board().textContent);
        fireEvent.click(screen.getByText('act'));
        expect(ws.sentOfType('action')).toHaveLength(2);
    });

    it('stops reconnecting once another tab has taken the seat', async () => {
        const { ws } = await mountInGame(gameRow());
        vi.useFakeTimers();

        act(() => ws.receive({ type: 'error', message: 'This game was opened in another tab or device.', fatal: true }));
        expect(screen.getByText('This game was opened in another tab or device.')).toBeTruthy();

        // Neither the socket closing nor the usual recovery triggers bring
        // this tab back: it would take the seat from the other one.
        act(() => ws.drop());
        act(() => { window.dispatchEvent(new Event('online')); });
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        await act(async () => { await vi.advanceTimersByTimeAsync(60000); });

        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(ws.sentOfType('join_game')).toHaveLength(1);
    });
});

describe('GamePage join that fails for now', () => {
    const latest = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    const RETRYABLE = { type: 'error', message: 'Could not load the game. Please try again.', fatal: false, retryable: true };

    it('joins again after a delay and plays on when the retry gets in', async () => {
        const { ws } = await mountInGame(gameRow());
        vi.useFakeTimers();
        // A redeploy: the socket drops and the first rejoin cannot read the game.
        act(() => ws.drop());
        await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
        act(() => latest().open());
        const failed = latest();

        act(() => failed.receive(RETRYABLE));

        expect(screen.getByTestId('board')).toBeTruthy();
        expect(screen.queryByText('Back to Lobby')).toBeNull();
        expect(failed.readyState).toBe(FakeWebSocket.CLOSED);
        expect(board().getAttribute('data-my-turn')).toBe('false');

        await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
        expect(latest()).not.toBe(failed);
        act(() => latest().open());
        expect(latest().sentOfType('join_game')).toHaveLength(1);
        act(() => latest().receive({ type: 'joined', gameId: 'g1', role: 'home', players: 2 }));
        act(() => latest().receive({ type: 'game_state', state: playState(), turn: 'home' }));

        expect(board().getAttribute('data-my-turn')).toBe('true');
    });

    it('retries the first join from the loading screen too', async () => {
        vi.mocked(getGame).mockResolvedValue(gameRow());
        render(<GamePage gameId="g1" onBack={vi.fn()} />);
        await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
        vi.useFakeTimers();
        act(() => latest().open());

        act(() => latest().receive(RETRYABLE));

        expect(screen.queryByText('Back to Lobby')).toBeNull();
        expect(screen.getByText(/Could not load the game\. Reconnecting in 1s/)).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
        expect(FakeWebSocket.instances).toHaveLength(2);
    });

    it('gives up after the usual number of attempts and leaves the reconnect button', async () => {
        const { ws } = await mountInGame(gameRow());
        vi.useFakeTimers();
        act(() => ws.drop());
        // Every rejoin opens fine and then fails to load the game.
        for (let i = 0; i < 10; i++) {
            await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
            act(() => latest().open());
            act(() => latest().receive(RETRYABLE));
        }
        const attempts = FakeWebSocket.instances.length;
        await act(async () => { await vi.advanceTimersByTimeAsync(60000); });

        expect(FakeWebSocket.instances).toHaveLength(attempts);
        expect(screen.getByText('Connection lost.')).toBeTruthy();
        fireEvent.click(screen.getByText('RECONNECT'));
        expect(FakeWebSocket.instances).toHaveLength(attempts + 1);
    });
});

describe('GamePage board crash', () => {
    it('replaces a board that fails to render with a way to reload or leave', async () => {
        const { ws, onBack } = await mountInGame(gameRow());

        act(() => ws.receive({ type: 'game_state', state: playState({ phase: 'board_crash' }), turn: 'home' }));

        expect(screen.queryByTestId('board')).toBeNull();
        expect(screen.getByRole('alert').textContent).toContain('Something went wrong');
        expect(screen.getByText('Reload')).toBeTruthy();
        // The page itself is still up: its own overlays keep working.
        act(() => ws.receive({ type: 'action_rejected', message: 'Not your turn.' }));
        expect(screen.getByText('Not your turn.')).toBeTruthy();

        fireEvent.click(screen.getByText('Back to Lobby'));
        expect(onBack).toHaveBeenCalled();
    });
});

describe('GamePage action sending', () => {
    it('sends one action per server reply', async () => {
        const { ws } = await mountInGame(gameRow());

        fireEvent.click(screen.getByText('act'));
        fireEvent.click(screen.getByText('act'));
        expect(ws.sentOfType('action')).toHaveLength(1);

        act(() => ws.receive({ type: 'game_state', state: playState({ phase: 'swing' }), turn: 'home' }));
        fireEvent.click(screen.getByText('act'));
        expect(ws.sentOfType('action')).toHaveLength(2);
    });

    it('unlocks after a rejection', async () => {
        const { ws } = await mountInGame(gameRow());

        fireEvent.click(screen.getByText('act'));
        act(() => ws.receive({ type: 'action_rejected', message: 'Waiting for opponent to reconnect' }));
        fireEvent.click(screen.getByText('act'));

        expect(ws.sentOfType('action')).toHaveLength(2);
    });

    it('holds actions on a new socket until the server has seated it', async () => {
        // The server answers an action from a socket it has not seated yet
        // with an error, which ends the session.
        const { ws } = await mountInGame(gameRow());
        vi.useFakeTimers();
        act(() => ws.drop());
        await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
        const next = FakeWebSocket.instances[1];
        act(() => next.open());

        fireEvent.click(screen.getByText('act'));
        expect(next.sentOfType('action')).toHaveLength(0);
        expect(board().getAttribute('data-my-turn')).toBe('false');

        act(() => next.receive({ type: 'joined', gameId: 'g1', role: 'home', players: 2 }));
        fireEvent.click(screen.getByText('act'));
        expect(next.sentOfType('action')).toHaveLength(1);
    });

    it('unlocks on its own when the server never answers', async () => {
        const { ws } = await mountInGame(gameRow());
        vi.useFakeTimers();

        fireEvent.click(screen.getByText('act'));
        await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
        fireEvent.click(screen.getByText('act'));

        expect(ws.sentOfType('action')).toHaveLength(2);
    });
});

describe('GamePage runner movements', () => {
    const movements = () => JSON.parse(board().getAttribute('data-movements')!);
    const steal = { cardId: 'h1', imagePath: '', fromBase: 'first', toBase: 'second', segments: 1 };

    it('animates the list an action came with, without diffing', async () => {
        const { ws } = await mountInGame(gameRow());
        vi.mocked(computeRunnerMovements).mockClear();

        act(() => ws.receive({ type: 'game_state', state: playState(), turn: 'away', runnerMovements: [steal] }));

        expect(movements()).toEqual([steal]);
        expect(computeRunnerMovements).not.toHaveBeenCalled();
    });

    it('takes an empty list as "nobody moved" rather than diffing the states itself', async () => {
        // A pinch runner replacing a runner: the client diff once showed it as
        // an out; the server knows nobody ran.
        const { ws } = await mountInGame(gameRow());
        diffResult.movements = [{ ...steal, toBase: 'out', outTarget: 'second' }];
        vi.mocked(computeRunnerMovements).mockClear();

        act(() => ws.receive({ type: 'game_state', state: playState(), turn: 'home', runnerMovements: [] }));

        expect(movements()).toEqual([]);
        expect(computeRunnerMovements).not.toHaveBeenCalled();
    });

    it('diffs against the last state shown when a rejoin state comes without a list', async () => {
        const first = playState();
        const { ws } = await mountInGame(gameRow(), first);
        diffResult.movements = [steal];
        const rejoin = playState({ phase: 'swing' });

        act(() => ws.receive({ type: 'game_state', state: rejoin, turn: 'home' }));

        expect(computeRunnerMovements).toHaveBeenLastCalledWith(first, rejoin);
        expect(movements()).toEqual([steal]);
    });
});

describe('GamePage opponent presence', () => {
    /** Mount, then replay a (re)join in which the server reports `players` in the room. */
    async function rejoin(players: number) {
        const mounted = await mountInGame(gameRow());
        act(() => mounted.ws.receive({ type: 'joined', gameId: 'g1', role: 'home', players }));
        return mounted;
    }

    it('does not offer the turn when rejoining a room the opponent has left', async () => {
        const { ws } = await rejoin(1);
        // The server sends the room's state to the rejoining player, and
        // announces the join to everyone in the room, the joiner included.
        act(() => ws.receive({ type: 'game_state', state: playState(), turn: 'home' }));
        act(() => ws.receive({ type: 'player_joined', userId: 'home-id' }));

        expect(board().getAttribute('data-my-turn')).toBe('false');
        expect(screen.getByText('Opponent Disconnected')).toBeTruthy();

        act(() => ws.receive({ type: 'player_joined', userId: 'away-id' }));
        expect(board().getAttribute('data-my-turn')).toBe('true');
        expect(screen.queryByText('Opponent Disconnected')).toBeNull();
    });

    it('treats the state that follows "waiting" as the opponent arriving', async () => {
        // After a server restart the room has no state until both players are back.
        const { ws } = await rejoin(1);
        act(() => ws.receive({ type: 'waiting', message: 'Waiting for opponent...' }));
        expect(board().getAttribute('data-my-turn')).toBe('false');
        expect(screen.getByText('Opponent Disconnected')).toBeTruthy();

        act(() => ws.receive({ type: 'game_state', state: playState(), turn: 'home' }));
        expect(board().getAttribute('data-my-turn')).toBe('true');
    });

    it('is not left waiting when the opponent arrives while this client is still joining', async () => {
        // Both players connect at once: the server counted one socket when
        // this join started, but by the time it set the game up the opponent
        // was there. It then broadcasts the state with no 'waiting' and no
        // join echo — nothing else will ever announce the opponent.
        const { ws } = await rejoin(1);
        act(() => ws.receive({ type: 'game_state', state: playState(), turn: 'home' }));

        expect(board().getAttribute('data-my-turn')).toBe('true');
        expect(screen.queryByText('Opponent Disconnected')).toBeNull();
    });

    it('keeps the opponent present when their join is announced before this client\'s own echo', async () => {
        const { ws } = await rejoin(1);
        act(() => ws.receive({ type: 'player_joined', userId: 'away-id' }));
        act(() => ws.receive({ type: 'game_state', state: playState(), turn: 'home' }));
        act(() => ws.receive({ type: 'player_joined', userId: 'home-id' }));

        expect(board().getAttribute('data-my-turn')).toBe('true');
    });

    it('re-joins when the server says the opponent is away but never announced them leaving', async () => {
        // What a player sees after the server dropped THEIR registration
        // (a stale socket of theirs closed after they had reconnected).
        const { ws } = await mountInGame(gameRow());
        vi.useFakeTimers();
        fireEvent.click(screen.getByText('act'));

        act(() => ws.receive({ type: 'action_rejected', message: 'Waiting for opponent to reconnect' }));
        expect(ws.sentOfType('join_game')).toHaveLength(2);

        // A second rejection right away does not start a join loop.
        fireEvent.click(screen.getByText('act'));
        act(() => ws.receive({ type: 'action_rejected', message: 'Waiting for opponent to reconnect' }));
        expect(ws.sentOfType('join_game')).toHaveLength(2);
    });

    it('does not re-join over that rejection when the opponent is known to be away', async () => {
        const { ws } = await mountInGame(gameRow());
        act(() => ws.receive({ type: 'player_left', userId: 'away-id' }));

        act(() => ws.receive({ type: 'action_rejected', message: 'Waiting for opponent to reconnect' }));

        expect(ws.sentOfType('join_game')).toHaveLength(1);
    });

    it('shows the opponent as gone when they leave, and back when they return', async () => {
        const { ws } = await mountInGame(gameRow());

        act(() => ws.receive({ type: 'player_left', userId: 'away-id' }));
        expect(board().getAttribute('data-my-turn')).toBe('false');
        expect(board().getAttribute('data-opponent-away')).toBe('true');
        expect(screen.getByText('Opponent Disconnected')).toBeTruthy();

        act(() => ws.receive({ type: 'player_joined', userId: 'away-id' }));
        expect(board().getAttribute('data-my-turn')).toBe('true');
        expect(board().getAttribute('data-opponent-away')).toBe('false');
    });
});

describe('GamePage own connection', () => {
    const latest = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    const RECONNECTING = 'Connection lost — reconnecting…';

    it('shows a banner, withholds the turn, and recovers when the socket drops mid-game', async () => {
        const { ws } = await mountInGame(gameRow());
        vi.useFakeTimers();

        act(() => ws.drop());
        expect(screen.getByText(RECONNECTING)).toBeTruthy();
        expect(board().getAttribute('data-my-turn')).toBe('false');

        await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
        expect(FakeWebSocket.instances).toHaveLength(2);
        act(() => latest().open());
        act(() => latest().receive({ type: 'joined', gameId: 'g1', role: 'home', players: 2 }));
        act(() => latest().receive({ type: 'game_state', state: playState(), turn: 'home' }));

        expect(screen.queryByText(RECONNECTING)).toBeNull();
        expect(board().getAttribute('data-my-turn')).toBe('true');
    });

    it('offers a manual reconnect once the automatic attempts run out', async () => {
        const { ws } = await mountInGame(gameRow());
        vi.useFakeTimers();

        act(() => ws.drop());
        for (let i = 0; i < 10; i++) {
            await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
            act(() => latest().drop());
        }
        const attempts = FakeWebSocket.instances.length;
        await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
        expect(FakeWebSocket.instances).toHaveLength(attempts);
        expect(screen.getByText('Connection lost.')).toBeTruthy();

        fireEvent.click(screen.getByText('RECONNECT'));
        expect(FakeWebSocket.instances).toHaveLength(attempts + 1);
        expect(screen.getByText(RECONNECTING)).toBeTruthy();
    });

    it('reconnects straight away when the browser comes back online', async () => {
        const { ws } = await mountInGame(gameRow());
        vi.useFakeTimers();
        act(() => ws.drop());
        // Second attempt fails too; the next one is 2s out.
        await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
        act(() => latest().drop());
        const before = FakeWebSocket.instances.length;

        act(() => { window.dispatchEvent(new Event('online')); });

        expect(FakeWebSocket.instances).toHaveLength(before + 1);
    });

    it('replaces a socket that stops answering pings', async () => {
        // The heartbeat interval is created at mount, so the clock has to be
        // faked before then; shouldAdvanceTime keeps waitFor polling.
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const { ws } = await mountInGame(gameRow());

        await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
        expect(ws.sentOfType('ping')).toHaveLength(1);
        act(() => ws.receive({ type: 'pong' }));
        await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
        expect(FakeWebSocket.instances).toHaveLength(1);

        // Next ping goes unanswered.
        await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
        expect(FakeWebSocket.instances).toHaveLength(2);
        expect(screen.getByText(RECONNECTING)).toBeTruthy();
    });
});

describe('GamePage socket lifecycle', () => {
    it('connects to the configured game server and joins with the player\'s lineup', async () => {
        const row = gameRow({ state: { homeLineup: { slots: ['mine'] }, awayLineup: { slots: ['theirs'] } } });
        const { ws } = await mountInGame(row);

        expect(ws.url).toBe('ws://game-server.test');
        expect(ws.sentOfType('join_game')).toEqual([{
            type: 'join_game',
            gameId: 'g1',
            userId: 'home-id',
            role: 'home',
            lineupData: { slots: ['mine'] },
        }]);
    });

    it('keeps the socket and does not re-run the join when the game ends', async () => {
        const { ws } = await mountInGame(gameRow());
        expect(getGame).toHaveBeenCalledTimes(1);

        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));
        await act(async () => { await Promise.resolve(); });

        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(ws.readyState).toBe(FakeWebSocket.OPEN);
        expect(ws.sentOfType('join_game')).toHaveLength(1);
        expect(getGame).toHaveBeenCalledTimes(1);
    });

    it('does not reconnect when the socket closes after the game is over', async () => {
        const { ws } = await mountInGame(gameRow());
        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));

        vi.useFakeTimers();
        act(() => ws.drop());
        await act(async () => { await vi.advanceTimersByTimeAsync(20000); });

        expect(FakeWebSocket.instances).toHaveLength(1);
    });
});

describe('GamePage game over', () => {
    it('saves the final stats once, even when the final state arrives again', async () => {
        const { ws } = await mountInGame(gameRow());
        vi.mocked(saveGameStats).mockClear();
        const final = finalState();

        act(() => ws.receive({ type: 'game_state', state: final, turn: 'home', runnerMovements: [] }));
        await screen.findByText('Stats saved');
        // A rejoin re-sends the final board.
        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));
        await act(async () => { await Promise.resolve(); });

        expect(saveGameStats).toHaveBeenCalledTimes(1);
        expect(saveGameStats).toHaveBeenCalledWith('g1', null, final);
    });

    it('does not count an over-looking state without a winner as the end of the game', async () => {
        const { ws } = await mountInGame(gameRow());
        vi.mocked(saveGameStats).mockClear();

        act(() => ws.receive({ type: 'game_state', state: playState({ isOver: true }), turn: 'home' }));
        await act(async () => { await Promise.resolve(); });
        expect(saveGameStats).not.toHaveBeenCalled();

        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));
        await screen.findByText('Stats saved');
        expect(saveGameStats).toHaveBeenCalledTimes(1);
    });
});

describe('GamePage ready-for-next-game sync', () => {
    it('does not poll or subscribe to the game row while the game is being played', async () => {
        const row = gameRow({ series_id: 's1', game_number: 1 });
        vi.mocked(getSeries).mockResolvedValue(seriesRow());
        vi.mocked(finalizeSeriesGame).mockResolvedValue(seriesRow({ home_wins: 1 }));
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const { ws } = await mountInGame(row);

        await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
        expect(supabase.from).not.toHaveBeenCalled();
        expect(supabase.channel).not.toHaveBeenCalled();

        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));
        await act(async () => { await vi.advanceTimersByTimeAsync(3500); });
        expect(supabase.from).toHaveBeenCalledWith('games');
        expect(supabase.channel).toHaveBeenCalledTimes(1);
    });

    it('never starts for a standalone game', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const { ws } = await mountInGame(gameRow());
        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));
        await act(async () => { await vi.advanceTimersByTimeAsync(10000); });

        expect(supabase.from).not.toHaveBeenCalled();
        expect(supabase.channel).not.toHaveBeenCalled();
    });
});

describe('GamePage series auto-advance', () => {
    it('does not create another game when the re-synced tally shows the series is decided', async () => {
        // Both players are already ready. The tally loaded at mount (1-0) is
        // stale: the game being finished here is the clincher.
        const row = gameRow({
            id: 'g2', series_id: 's1', game_number: 2,
            home_ready_next: true, away_ready_next: true,
        });
        readyRow.home_ready_next = true;
        readyRow.away_ready_next = true;
        const stale = seriesRow({ home_wins: 1 });
        const decided = seriesRow({ home_wins: 2, status: 'finished', winner_user_id: 'home-id' });
        vi.mocked(syncSeriesWinsFromGames).mockResolvedValue(stale);
        // Reads at game over still miss the final write; the read made just
        // before advancing sees it.
        vi.mocked(finalizeSeriesGame)
            .mockResolvedValueOnce(stale)
            .mockResolvedValueOnce(stale)
            .mockResolvedValue(decided);
        vi.mocked(ensureNextSeriesGame).mockResolvedValue(gameRow({ id: 'g3' }));

        const { ws } = await mountInGame(row);
        vi.useFakeTimers();
        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));
        await act(async () => { await vi.advanceTimersByTimeAsync(6000); });

        expect(ensureNextSeriesGame).not.toHaveBeenCalled();
        expect(window.location.hash).toBe('');
        expect(seriesInfo()).toMatchObject({ homeWins: 2, awayWins: 0 });
    });

    it('advances to the next game when the series is still open', async () => {
        const row = gameRow({
            id: 'g1', series_id: 's1', game_number: 1,
            home_ready_next: true, away_ready_next: true,
        });
        readyRow.home_ready_next = true;
        readyRow.away_ready_next = true;
        vi.mocked(getSeries).mockResolvedValue(seriesRow());
        vi.mocked(finalizeSeriesGame).mockResolvedValue(seriesRow({ home_wins: 1 }));
        vi.mocked(ensureNextSeriesGame).mockResolvedValue(gameRow({ id: 'g2', game_number: 2 }));

        const { ws } = await mountInGame(row);
        vi.useFakeTimers();
        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));
        await act(async () => { await vi.advanceTimersByTimeAsync(4000); });

        expect(ensureNextSeriesGame).toHaveBeenCalledWith('s1', 2);
        expect(window.location.hash).toBe('#game/g2');
    });

    /** Series game 1, both players ready, about to receive the final state. */
    async function mountReadyToAdvance() {
        const row = gameRow({
            id: 'g1', series_id: 's1', game_number: 1,
            home_ready_next: true, away_ready_next: true,
        });
        readyRow.home_ready_next = true;
        readyRow.away_ready_next = true;
        vi.mocked(getSeries).mockResolvedValue(seriesRow());
        vi.mocked(finalizeSeriesGame).mockResolvedValue(seriesRow({ home_wins: 1 }));
        vi.mocked(ensureNextSeriesGame).mockResolvedValue(gameRow({ id: 'g2', game_number: 2 }));
        return mountInGame(row);
    }

    it('still advances after a ready-up is cancelled mid-countdown and then restored', async () => {
        const { ws } = await mountReadyToAdvance();
        vi.useFakeTimers();
        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));
        await act(async () => { await vi.advanceTimersByTimeAsync(500); });

        // Cancel while "NEXT GAME IN 2…" is showing.
        await act(async () => { fireEvent.click(screen.getByText('ready')); });
        await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
        expect(ensureNextSeriesGame).not.toHaveBeenCalled();

        // Ready again: a fresh countdown must run.
        await act(async () => { fireEvent.click(screen.getByText('ready')); });
        await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
        expect(ensureNextSeriesGame).toHaveBeenCalledWith('s1', 2);
        expect(window.location.hash).toBe('#game/g2');
    });

    it('retries a failed advance, then tells the players when it keeps failing', async () => {
        const { ws } = await mountReadyToAdvance();
        vi.mocked(ensureNextSeriesGame).mockRejectedValue(
            new Error('Cannot advance series: game 1 has not finished yet.'),
        );
        vi.useFakeTimers();
        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));

        await passTime(30000);

        // First attempt plus three retries, then it stops and reports.
        expect(ensureNextSeriesGame).toHaveBeenCalledTimes(4);
        expect(screen.getByText(/Could not start the next game\. Cannot advance series: game 1 has not finished yet\./)).toBeTruthy();
        expect(window.location.hash).toBe('');
    });

    it('recovers when a retried advance succeeds', async () => {
        const { ws } = await mountReadyToAdvance();
        vi.mocked(ensureNextSeriesGame)
            .mockRejectedValueOnce(new Error('Cannot advance series: game 1 has not finished yet.'))
            .mockResolvedValue(gameRow({ id: 'g2', game_number: 2 }));
        vi.useFakeTimers();
        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));

        await passTime(10000);

        expect(ensureNextSeriesGame).toHaveBeenCalledTimes(2);
        expect(window.location.hash).toBe('#game/g2');
    });

    it('does not treat a failed ready-flag poll as "nobody is ready"', async () => {
        readyRow.failing = true;
        const { ws } = await mountReadyToAdvance();
        vi.useFakeTimers();
        act(() => ws.receive({ type: 'game_state', state: finalState(), turn: 'home' }));
        await act(async () => { await vi.advanceTimersByTimeAsync(4000); });

        expect(ensureNextSeriesGame).toHaveBeenCalledWith('s1', 2);
    });
});
