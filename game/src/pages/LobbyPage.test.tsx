import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import type { GameRow } from '../types/game';

const channel = vi.hoisted(() => ({ unsubscribe: () => {} }));

vi.mock('../lib/games', () => ({
    createGame: vi.fn(),
    getOpenGames: vi.fn().mockResolvedValue([]),
    getMyGames: vi.fn().mockResolvedValue([]),
    joinGame: vi.fn(),
    selectLineup: vi.fn(),
    markReadyForDraft: vi.fn(),
    deleteGame: vi.fn(),
    subscribeToGame: vi.fn(() => channel),
    subscribeToLobby: vi.fn(() => channel),
    subscribeToMyGames: vi.fn(() => channel),
    getMyRole: (game: GameRow, userId: string) =>
        game.home_user_id === userId ? 'home' : game.away_user_id === userId ? 'away' : null,
}));
vi.mock('../lib/series', () => ({
    createSeries: vi.fn(),
    getSeriesByIds: vi.fn().mockResolvedValue([]),
    deleteSeries: vi.fn(),
}));
vi.mock('../lib/lineups', () => ({ getLineups: vi.fn().mockResolvedValue([]) }));
vi.mock('../lib/auth', () => ({ getUser: vi.fn().mockResolvedValue({ id: 'me' }) }));
vi.mock('../lib/supabase', () => {
    const query: any = {};
    for (const m of ['select', 'eq']) query[m] = () => query;
    query.maybeSingle = () => Promise.resolve({ data: null, error: { message: 'offline' } });
    query.single = query.maybeSingle;
    return { supabase: { from: () => query } };
});

import LobbyPage from './LobbyPage';
import { getMyGames, deleteGame, subscribeToGame } from '../lib/games';

function game(overrides: Partial<GameRow> = {}): GameRow {
    return {
        id: 'g1-0000-0000',
        status: 'waiting',
        mode: 'lineup',
        home_user_id: 'me',
        away_user_id: null,
        home_username: 'me',
        away_username: null,
        home_ready: false,
        away_ready: false,
        series_id: null,
        game_number: 1,
        state: {},
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...overrides,
    } as GameRow;
}

beforeEach(() => {
    vi.mocked(getMyGames).mockReset().mockResolvedValue([]);
    vi.mocked(deleteGame).mockReset().mockResolvedValue(undefined);
    vi.mocked(subscribeToGame).mockClear();
});

afterEach(() => {
    cleanup();
});

describe('LobbyPage: my own open game', () => {
    it('lists a game still waiting for an opponent and reopens its waiting screen', async () => {
        vi.mocked(getMyGames).mockResolvedValue([game()]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);

        expect(await screen.findByText('Open game')).toBeTruthy();
        fireEvent.click(screen.getByText('Continue'));

        expect(screen.getByText('Waiting for Opponent')).toBeTruthy();
        expect(screen.getByText('Waiting for another player to join...')).toBeTruthy();
    });
});

describe('LobbyPage: cancelling out of a game', () => {
    it('removes the game from My Games when the creator cancels it', async () => {
        vi.mocked(getMyGames).mockResolvedValue([game()]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Continue'));

        fireEvent.click(screen.getByText(/Cancel/));

        await screen.findByText('Game Lobby');
        expect(deleteGame).toHaveBeenCalledWith('g1-0000-0000');
        expect(screen.queryByText('Open game')).toBeNull();
    });

    it('tells the creator when the game could not be cancelled, and keeps it listed', async () => {
        vi.mocked(getMyGames).mockResolvedValue([game()]);
        vi.mocked(deleteGame).mockRejectedValue(new Error('network down'));
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Continue'));

        fireEvent.click(screen.getByText(/Cancel/));

        expect(await screen.findByText('network down')).toBeTruthy();
        expect(screen.getByText('Open game')).toBeTruthy();
    });

    it('tells a joiner that the game is still there when their cancel deletes nothing', async () => {
        const joined = game({
            status: 'lineup_select',
            home_user_id: 'host', home_username: 'Host',
            away_user_id: 'me', away_username: 'me',
        });
        vi.mocked(getMyGames).mockResolvedValue([joined]);
        vi.mocked(deleteGame).mockRejectedValue(
            new Error('This game could not be deleted: you do not have permission to delete it.'),
        );
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Continue'));

        fireEvent.click(screen.getByText(/Cancel/));

        expect(await screen.findByText(/Only the host can cancel this game/)).toBeTruthy();
        expect(screen.getByText('@ Host')).toBeTruthy();
    });
});

describe('LobbyPage: watching the game being set up', () => {
    it('keeps one subscription across parent re-renders and starts the game through the latest callback', async () => {
        const joined = game({
            status: 'lineup_select',
            away_user_id: 'them', away_username: 'Them',
        });
        vi.mocked(getMyGames).mockResolvedValue([joined]);
        const first = vi.fn();
        const { rerender } = render(<LobbyPage onBack={vi.fn()} onGameStart={first} />);
        fireEvent.click(await screen.findByText('Continue'));
        expect(subscribeToGame).toHaveBeenCalledTimes(1);

        // App passes a new function on every render of the shell.
        const latest = vi.fn();
        rerender(<LobbyPage onBack={vi.fn()} onGameStart={latest} />);
        expect(subscribeToGame).toHaveBeenCalledTimes(1);

        const onUpdate = vi.mocked(subscribeToGame).mock.calls[0][1];
        act(() => { onUpdate({ ...joined, home_ready: true, away_ready: true }); });

        expect(latest).toHaveBeenCalledWith('g1-0000-0000', 'game');
        expect(first).not.toHaveBeenCalled();
    });
});
