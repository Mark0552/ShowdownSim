import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';
import type { GameRow, SeriesRow } from '../types/game';

const channel = vi.hoisted(() => ({ unsubscribe: () => {} }));

vi.mock('../lib/games', () => ({
    createGame: vi.fn(),
    getOpenGames: vi.fn().mockResolvedValue([]),
    getMyGames: vi.fn().mockResolvedValue([]),
    getFinishedSeriesGames: vi.fn().mockResolvedValue([]),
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
// Every saved lineup counts as playable: these tests are about the lobby.
vi.mock('../logic/teamRules', () => ({
    validateTeam: vi.fn(() => ({ valid: true, errors: [], warnings: [], totalPoints: 4800, playerCount: 20 })),
}));
vi.mock('../lib/auth', () => ({ getUser: vi.fn().mockResolvedValue({ id: 'me' }) }));
vi.mock('../lib/supabase', () => {
    const query: any = {};
    for (const m of ['select', 'eq']) query[m] = () => query;
    query.maybeSingle = () => Promise.resolve({ data: null, error: { message: 'offline' } });
    query.single = query.maybeSingle;
    return { supabase: { from: () => query } };
});

import LobbyPage from './LobbyPage';
import { getMyGames, getOpenGames, getFinishedSeriesGames, deleteGame, joinGame, selectLineup, subscribeToGame, subscribeToMyGames } from '../lib/games';
import { getLineups } from '../lib/lineups';
import { createSeries, getSeriesByIds } from '../lib/series';
import { validateTeam } from '../logic/teamRules';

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
    vi.mocked(getOpenGames).mockReset().mockResolvedValue([]);
    vi.mocked(getLineups).mockReset().mockResolvedValue([]);
    vi.mocked(getSeriesByIds).mockReset().mockResolvedValue([]);
    vi.mocked(getFinishedSeriesGames).mockReset().mockResolvedValue([]);
    vi.mocked(validateTeam).mockReset()
        .mockReturnValue({ valid: true, errors: [], warnings: [], totalPoints: 4800, playerCount: 20 });
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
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

describe('LobbyPage: creating a game', () => {
    it('shows the host what they set up, including the password to pass on', async () => {
        vi.mocked(createSeries).mockResolvedValue({
            game: game({ id: 'g9-0000-0000', mode: 'draft', series_id: 's9', password: 'dugout42' }),
            series: { id: 's9', best_of: 5 } as SeriesRow,
        });
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Create Game'));
        fireEvent.click(screen.getByText('Best of 5'));
        fireEvent.click(screen.getByText('Draft Teams'));
        fireEvent.change(screen.getByPlaceholderText('Leave empty for public game'), { target: { value: 'dugout42' } });
        fireEvent.click(screen.getByText('CREATE'));

        expect(await screen.findByText('Best of 5 · Draft · Password: dugout42')).toBeTruthy();
        expect(createSeries).toHaveBeenCalledWith(5, 'dugout42', 'draft');
    });
});

describe('LobbyPage: choosing a lineup', () => {
    it('names the tapped lineup on my card and asks for READY until it is pressed', async () => {
        const joined = game({ status: 'lineup_select', away_user_id: 'them', away_username: 'Them' });
        vi.mocked(getMyGames).mockResolvedValue([joined]);
        vi.mocked(getLineups).mockResolvedValue([{
            id: 'l1', name: 'My Nine', created_at: '', updated_at: '',
            data: { name: 'My Nine', slots: [], rules: 'AL' },
        }]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Continue'));
        expect(screen.getAllByText('Selecting...')).toHaveLength(2);

        fireEvent.click(screen.getByText('My Nine'));

        const myCard = screen.getByText('You').closest('.matchup-player') as HTMLElement;
        expect(myCard.textContent).toContain('My Nine');
        expect(myCard.textContent).toContain('Tap READY');
        expect(screen.getByRole('button', { name: 'READY' })).toBeTruthy();
    });
});

describe('LobbyPage: an older saved lineup', () => {
    it('can still be picked when it only has a warning, and says what it is', async () => {
        // A hitter saved without a batting order: the game seats him in the
        // open spot, so the lineup plays.
        const warning = 'Barry Larkin has no batting order and will bat in the open spot (save the lineup again to set it)';
        vi.mocked(validateTeam).mockReturnValue({ valid: true, errors: [], warnings: [warning], totalPoints: 4800, playerCount: 20 });
        const lineupData = { name: 'Old Nine', slots: [], rules: 'AL' as const };
        vi.mocked(getMyGames).mockResolvedValue([game({ status: 'lineup_select', away_user_id: 'them', away_username: 'Them' })]);
        vi.mocked(getLineups).mockResolvedValue([{ id: 'l1', name: 'Old Nine', created_at: '', updated_at: '', data: lineupData }]);
        vi.mocked(selectLineup).mockResolvedValue(undefined as never);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Continue'));

        const pick = screen.getByText('Old Nine').closest('button') as HTMLButtonElement;
        expect(pick.disabled).toBe(false);
        expect(pick.textContent).toContain(warning);
        expect(pick.textContent).not.toContain("Can't play");

        fireEvent.click(pick);
        fireEvent.click(screen.getByRole('button', { name: 'READY' }));
        expect(selectLineup).toHaveBeenCalledWith('g1-0000-0000', 'home', 'l1', 'Old Nine', lineupData);
    });
});

describe('LobbyPage: my standalone games', () => {
    it('reads a live game from my side of the score', async () => {
        vi.mocked(getMyGames).mockResolvedValue([game({
            status: 'in_progress',
            home_user_id: 'host', home_username: 'knuckles',
            away_user_id: 'me', away_username: 'me',
            state: { inning: 4, halfInning: 'bottom', score: { away: 2, home: 0 } },
        })]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);

        expect(await screen.findByText('Bot 4 · You 2, knuckles 0')).toBeTruthy();
        expect(screen.queryByText('(Away)')).toBeNull();
    });
});

describe('LobbyPage: series cards', () => {
    it('lists the earlier finals, and Resume still goes to the game in play', async () => {
        const inSeries = (n: number, o: Partial<GameRow>) => game({
            id: `s1-g${n}`, series_id: 's1', game_number: n,
            away_user_id: 'them', away_username: 'Them', ...o,
        });
        vi.mocked(getMyGames).mockResolvedValue([inSeries(3, { status: 'in_progress', state: { inning: 2, halfInning: 'top' } })]);
        vi.mocked(getSeriesByIds).mockResolvedValue([{
            id: 's1', home_user_id: 'me', away_user_id: 'them', home_username: 'me', away_username: 'Them',
            best_of: 5, home_wins: 1, away_wins: 1, status: 'in_progress', starter_offset: 0,
        } as SeriesRow]);
        vi.mocked(getFinishedSeriesGames).mockResolvedValue([
            inSeries(1, { status: 'finished', winner_user_id: 'me', state: { score: { home: 5, away: 2 } } }),
            inSeries(2, { status: 'finished', winner_user_id: 'them', state: { score: { home: 1, away: 3 } } }),
        ]);
        const onGameStart = vi.fn();
        render(<LobbyPage onBack={vi.fn()} onGameStart={onGameStart} />);

        expect(await screen.findByText('me won 5–2')).toBeTruthy();
        expect(screen.getByText('Them won 3–1')).toBeTruthy();

        fireEvent.click(screen.getByText('Resume Series'));
        expect(onGameStart).toHaveBeenCalledWith('s1-g3', 'game');
    });

    it('reads the finals again only when a series game changes status', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const live = game({ id: 's1-g2', series_id: 's1', game_number: 2, status: 'in_progress', away_user_id: 'them' });
        vi.mocked(getMyGames).mockResolvedValue([live]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        await act(async () => { await Promise.resolve(); });
        await vi.waitFor(() => expect(getFinishedSeriesGames).toHaveBeenCalledTimes(1));
        const calls = vi.mocked(subscribeToMyGames).mock.calls;
        const onChange = calls[calls.length - 1][0];

        // An action in the live game: nothing about the series' games changed.
        onChange();
        await act(async () => { vi.advanceTimersByTime(500); });
        await vi.waitFor(() => expect(getMyGames).toHaveBeenCalledTimes(2));
        expect(getFinishedSeriesGames).toHaveBeenCalledTimes(1);

        // The game finishes.
        vi.mocked(getMyGames).mockResolvedValue([{ ...live, status: 'finished' }]);
        onChange();
        await act(async () => { vi.advanceTimersByTime(500); });
        await vi.waitFor(() => expect(getFinishedSeriesGames).toHaveBeenCalledTimes(2));
    });
});

describe('LobbyPage: before a draft', () => {
    it('says who picks first and calls neither player "Selecting"', async () => {
        const joined = game({
            status: 'lineup_select', mode: 'draft',
            home_user_id: 'host', home_username: 'Host',
            away_user_id: 'me', away_username: 'me',
        });
        vi.mocked(getMyGames).mockResolvedValue([joined]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Continue'));

        expect(screen.getByText('Host picks first.')).toBeTruthy();
        expect(screen.getAllByText('Not ready')).toHaveLength(2);
        expect(screen.queryByText('Selecting...')).toBeNull();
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

    it('offers a joiner no Cancel game (only the host can delete it); Lobby takes them back', async () => {
        const joined = game({
            status: 'lineup_select',
            home_user_id: 'host', home_username: 'Host',
            away_user_id: 'me', away_username: 'me',
        });
        vi.mocked(getMyGames).mockResolvedValue([joined]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Continue'));

        expect(screen.queryByText('Cancel game')).toBeNull();
        fireEvent.click(screen.getByText(/Lobby/));

        expect(await screen.findByText('@ Host')).toBeTruthy();
        expect(deleteGame).not.toHaveBeenCalled();
    });

    it('goes back to the list without deleting anything from the header button', async () => {
        vi.mocked(getMyGames).mockResolvedValue([game()]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Continue'));

        fireEvent.click(screen.getByText(/Lobby/));

        await screen.findByText('Game Lobby');
        expect(deleteGame).not.toHaveBeenCalled();
        expect(await screen.findByText('Open game')).toBeTruthy();
    });

    it('asks before deleting a game an opponent has already joined', async () => {
        const joined = game({ status: 'lineup_select', away_user_id: 'them', away_username: 'Them' });
        vi.mocked(getMyGames).mockResolvedValue([joined]);
        const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
        try {
            render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
            fireEvent.click(await screen.findByText('Continue'));

            fireEvent.click(screen.getByText('Cancel game'));
            expect(confirmSpy).toHaveBeenCalledTimes(1);
            expect(deleteGame).not.toHaveBeenCalled();
            expect(screen.getByText('Select Lineup')).toBeTruthy();

            confirmSpy.mockReturnValue(true);
            fireEvent.click(screen.getByText('Cancel game'));
            await screen.findByText('Game Lobby');
            expect(deleteGame).toHaveBeenCalledWith('g1-0000-0000');
        } finally {
            confirmSpy.mockRestore();
        }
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

describe('LobbyPage: error banner', () => {
    const openGame = game({ id: 'g2-0000-0000', home_user_id: 'host', home_username: 'Host' });

    it('can be dismissed', async () => {
        vi.mocked(getOpenGames).mockResolvedValue([openGame]);
        vi.mocked(joinGame).mockRejectedValue(new Error('That game is no longer available.'));
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Join'));
        expect(await screen.findByText('That game is no longer available.')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

        expect(screen.queryByText('That game is no longer available.')).toBeNull();
    });

    it('does not outlive the next thing the user does', async () => {
        vi.mocked(getOpenGames).mockResolvedValue([openGame]);
        vi.mocked(getMyGames).mockResolvedValue([game()]);
        vi.mocked(joinGame).mockRejectedValue(new Error('That game is no longer available.'));
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Join'));
        expect(await screen.findByText('That game is no longer available.')).toBeTruthy();

        // Open my own waiting game, then come back to the list.
        fireEvent.click(screen.getByText('Continue'));
        expect(screen.getByText('Waiting for Opponent')).toBeTruthy();
        expect(screen.queryByText('That game is no longer available.')).toBeNull();
        fireEvent.click(screen.getByText(/Cancel/));
        await screen.findByText('Game Lobby');

        expect(screen.queryByText('That game is no longer available.')).toBeNull();
    });

    it('shows a lineup that could not be saved on the lineup screen itself', async () => {
        const joined = game({ status: 'lineup_select', away_user_id: 'them', away_username: 'Them' });
        vi.mocked(getMyGames).mockResolvedValue([joined]);
        vi.mocked(getLineups).mockResolvedValue([{
            id: 'l1', name: 'My Nine', created_at: '', updated_at: '',
            data: { name: 'My Nine', slots: [], rules: 'AL' },
        }]);
        vi.mocked(selectLineup).mockRejectedValue(new Error('Failed to save lineup: offline'));
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Continue'));

        fireEvent.click(screen.getByText('My Nine'));
        fireEvent.click(screen.getByText('READY'));

        expect((await screen.findByRole('alert')).textContent).toContain('Failed to save lineup: offline');
        expect(screen.getByText('Select Lineup')).toBeTruthy();
    });
});

describe('LobbyPage: open games list', () => {
    const openGame = game({ id: 'g2-0000-0000', home_user_id: 'host', home_username: 'Host' });
    const setVisibility = (state: 'visible' | 'hidden') =>
        Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });

    afterEach(() => setVisibility('visible'));

    it('drops a game someone else joined or cancelled without waiting for a realtime event', async () => {
        // Only the poll's interval is faked; findBy* keeps its real timers.
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        vi.mocked(getOpenGames).mockResolvedValueOnce([openGame]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        expect(await screen.findByText('Host')).toBeTruthy();

        act(() => { vi.advanceTimersByTime(5000); });

        expect(await screen.findByText('No open games. Create one!')).toBeTruthy();
        expect(screen.queryByText('Host')).toBeNull();
    });

    it('does not poll while the tab is hidden, and catches up when it is shown again', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        vi.mocked(getOpenGames).mockResolvedValueOnce([openGame]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        expect(await screen.findByText('Host')).toBeTruthy();
        const callsWhenShown = vi.mocked(getOpenGames).mock.calls.length;

        setVisibility('hidden');
        act(() => { vi.advanceTimersByTime(30_000); });
        expect(getOpenGames).toHaveBeenCalledTimes(callsWhenShown);

        setVisibility('visible');
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(await screen.findByText('No open games. Create one!')).toBeTruthy();
    });

    it('says whether each open game is a draft or bring-a-lineup, and how long a series', async () => {
        vi.mocked(getOpenGames).mockResolvedValue([
            openGame,
            game({ id: 'g3-0000-0000', home_user_id: 'fan', home_username: 'Fan', mode: 'draft', series_id: 's3' }),
        ]);
        vi.mocked(getSeriesByIds).mockResolvedValue([{ id: 's3', best_of: 7 } as SeriesRow]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);

        const hostRow = (await screen.findByText('Host')).closest('.game-row') as HTMLElement;
        expect(hostRow.textContent).toContain('Lineup');
        expect(hostRow.textContent).toContain('Single game');
        const fanRow = screen.getByText('Fan').closest('.game-row') as HTMLElement;
        expect(fanRow.textContent).toContain('Draft');
        expect(await within(fanRow).findByText('Best of 7')).toBeTruthy();
    });

    it('asks for a password in the app and keeps asking after a wrong guess', async () => {
        vi.mocked(getOpenGames).mockResolvedValue([{ ...openGame, password: 'bullpen' }]);
        vi.mocked(joinGame).mockReset().mockResolvedValue(
            game({ id: 'g2-0000-0000', status: 'lineup_select', home_user_id: 'host', home_username: 'Host', away_user_id: 'me' }),
        );
        const promptSpy = vi.spyOn(window, 'prompt');
        try {
            render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
            fireEvent.click(await screen.findByText('Join'));
            const input = screen.getByLabelText('Game password');

            fireEvent.change(input, { target: { value: 'curveball' } });
            fireEvent.click(screen.getByRole('button', { name: 'JOIN' }));
            expect(screen.getByText('Incorrect password. Try again.')).toBeTruthy();
            expect(joinGame).not.toHaveBeenCalled();

            fireEvent.change(input, { target: { value: 'bullpen ' } });
            fireEvent.click(screen.getByRole('button', { name: 'JOIN' }));
            expect(joinGame).toHaveBeenCalledWith('g2-0000-0000');
            expect(await screen.findByText('Select Lineup')).toBeTruthy();
            expect(promptSpy).not.toHaveBeenCalled();
        } finally {
            promptSpy.mockRestore();
        }
    });

    it('leaves the list alone while a game is being set up', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        vi.mocked(getMyGames).mockResolvedValue([game()]);
        render(<LobbyPage onBack={vi.fn()} onGameStart={vi.fn()} />);
        fireEvent.click(await screen.findByText('Continue'));
        const callsBefore = vi.mocked(getOpenGames).mock.calls.length;

        act(() => { vi.advanceTimersByTime(30_000); });

        expect(getOpenGames).toHaveBeenCalledTimes(callsBefore);
    });
});
