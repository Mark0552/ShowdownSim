import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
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
    getSeries: vi.fn(),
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
import { getMyGames, deleteGame } from '../lib/games';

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
