import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import type { GameRow } from '../types/game';

vi.mock('../components/game/BoxScore', () => ({
    default: (props: any) => (
        <div data-testid="box-score" data-away={props.awayName} data-home={props.homeName}>
            {props.homeTeam.lineup.length} hitters
        </div>
    ),
}));
vi.mock('../components/game/GameLogOverlay', () => ({ default: () => <div data-testid="game-log" /> }));
vi.mock('../components/cards/CardTooltip', () => ({
    default: (props: any) => (
        <div data-testid="card-preview">
            {props.card.name}
            {props.onClose && <button onClick={props.onClose}>Close preview</button>}
        </div>
    ),
}));
vi.mock('../data/cardData', () => ({ loadCards: vi.fn().mockResolvedValue({ all: [] }) }));
vi.mock('../lib/supabase', () => ({ supabase: {} }));
vi.mock('../lib/auth', () => ({ getUser: vi.fn().mockResolvedValue({ id: 'me' }) }));
vi.mock('../lib/series', () => ({ getSeriesByIds: vi.fn().mockResolvedValue([]) }));
vi.mock('../lib/games', () => ({ getGame: vi.fn() }));
vi.mock('../lib/stats', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/stats')>()),
    getGameHistory: vi.fn(),
    getGameLineups: vi.fn().mockResolvedValue({}),
    getCareerBattingStats: vi.fn().mockResolvedValue([]),
    getCareerPitchingStats: vi.fn().mockResolvedValue([]),
}));

import StatsPage from './StatsPage';
import { getGame } from '../lib/games';
import { getGameHistory, getGameLineups, getCareerBattingStats, toHistoryGame } from '../lib/stats';
import { getSeriesByIds } from '../lib/series';
import type { SeriesRow } from '../types/game';
import { loadCards } from '../data/cardData';

/** A history row as getGameHistory returns it: summary state only. */
const historyGame = toHistoryGame({
    id: 'g1', status: 'finished', home_user_id: 'me', away_user_id: 'them',
    home_username: 'me', away_username: 'Rival', winner_user_id: 'me',
    series_id: null, game_number: 1, created_at: '2026-01-01T00:00:00Z',
    score: { home: 5, away: 2 }, home_pitcher: 'Santana', away_pitcher: 'Halladay',
});

const fullGame = {
    ...historyGame,
    state: {
        score: { home: 5, away: 2 },
        homeTeam: { lineup: new Array(9).fill({}), pitcher: { name: 'Santana' } },
        awayTeam: { lineup: new Array(9).fill({}), pitcher: { name: 'Halladay' } },
        gameLog: [],
    },
} as GameRow;

beforeEach(() => {
    vi.mocked(getGameHistory).mockReset().mockResolvedValue([historyGame]);
    vi.mocked(getGame).mockReset();
    vi.mocked(getSeriesByIds).mockReset().mockResolvedValue([]);
    vi.mocked(getGameLineups).mockReset().mockResolvedValue({});
});

afterEach(() => cleanup());

describe('StatsPage game history', () => {
    it('lists a game from its summary and loads the full game for the box score', async () => {
        vi.mocked(getGame).mockResolvedValue(fullGame);
        render(<StatsPage onBack={vi.fn()} />);

        expect(await screen.findByText('W 5-2')).toBeTruthy();
        expect(getGame).not.toHaveBeenCalled();

        fireEvent.click(screen.getByText('View'));

        expect((await screen.findByTestId('box-score')).textContent).toBe('9 hitters');
        expect(getGame).toHaveBeenCalledWith('g1');
    });

    it('labels the box score sections with the usernames shown in its title', async () => {
        vi.mocked(getGame).mockResolvedValue({ ...fullGame, away_lineup_name: 'Small Ball', home_lineup_name: null } as GameRow);
        render(<StatsPage onBack={vi.fn()} />);

        fireEvent.click(await screen.findByText('View'));

        const box = await screen.findByTestId('box-score');
        expect(box.getAttribute('data-away')).toBe('Rival');
        expect(box.getAttribute('data-home')).toBe('me');
    });

    it('still lists the games when the card pool for its tooltips will not load', async () => {
        vi.mocked(loadCards).mockRejectedValueOnce(new Error('Could not load hitters.json (HTTP 404)'));
        render(<StatsPage onBack={vi.fn()} />);

        expect(await screen.findByText('W 5-2')).toBeTruthy();
    });

    it('does not open a game whose loading the player dismissed', async () => {
        let resolve!: (game: GameRow) => void;
        vi.mocked(getGame).mockReturnValue(new Promise(r => { resolve = r; }));
        render(<StatsPage onBack={vi.fn()} />);

        fireEvent.click(await screen.findByText('View'));
        fireEvent.click(screen.getByText('Loading game...'));
        await act(async () => { resolve(fullGame); });

        expect(screen.queryByTestId('box-score')).toBeNull();
    });

    it('shows the game asked for last when an earlier request comes back after it', async () => {
        const requests: ((game: GameRow) => void)[] = [];
        vi.mocked(getGame).mockImplementation(() => new Promise(r => { requests.push(r); }));
        render(<StatsPage onBack={vi.fn()} />);

        fireEvent.click(await screen.findByText('View'));
        fireEvent.click(screen.getByText('Loading game...'));
        fireEvent.click(screen.getByText('View'));
        await act(async () => { requests[1](fullGame); });
        const stale = { ...fullGame, state: { ...fullGame.state, homeTeam: { lineup: [{}], pitcher: {} } } } as GameRow;
        await act(async () => { requests[0](stale); });

        expect(screen.getByTestId('box-score').textContent).toBe('9 hitters');
    });

    it('says so when the full game cannot be loaded', async () => {
        vi.mocked(getGame).mockRejectedValue(new Error('offline'));
        render(<StatsPage onBack={vi.fn()} />);

        fireEvent.click(await screen.findByText('View'));

        expect(await screen.findByText(/Could not load that game/)).toBeTruthy();
        expect(screen.queryByTestId('box-score')).toBeNull();
    });
});

describe('StatsPage career tables', () => {
    it('opens a card preview on a tap of the name, closable without hovering away', async () => {
        vi.mocked(loadCards).mockResolvedValueOnce({ all: [{ id: 'c1', name: 'Derek Jeter' }] } as any);
        vi.mocked(getCareerBattingStats).mockResolvedValueOnce([
            { card_id: 'c1', card_name: "Derek Jeter ('05 UL #221)", games: 5, pa: 19, ab: 18, h: 7 },
        ]);
        render(<StatsPage onBack={vi.fn()} />);
        await screen.findByText('W 5-2');

        fireEvent.click(screen.getByText('Career Stats'));
        // The card details are a separate span (a second line on a phone).
        const nameCell = await screen.findByText('Derek Jeter');
        expect(nameCell.textContent).toBe("Derek Jeter ('05 UL #221)");
        expect(nameCell.querySelector('.career-card-details')!.textContent).toBe(" ('05 UL #221)");
        fireEvent.click(nameCell);
        const sorted = [...document.querySelectorAll('.career-table th[aria-sort]')];
        expect(sorted.map(th => [th.textContent, th.getAttribute('aria-sort')])).toEqual([['H ▼', 'descending']]);

        expect((await screen.findByTestId('card-preview')).textContent).toContain('Derek Jeter');
        fireEvent.click(screen.getByText('Close preview'));
        expect(screen.queryByTestId('card-preview')).toBeNull();
    });
});

describe('StatsPage tab switch', () => {
    it('shows the spinner, not an empty career table, while the career stats load', async () => {
        let resolveBatting!: (rows: any[]) => void;
        vi.mocked(getCareerBattingStats).mockReturnValueOnce(new Promise(r => { resolveBatting = r; }));
        render(<StatsPage onBack={vi.fn()} />);
        await screen.findByText('W 5-2');

        fireEvent.click(screen.getByText('Career Stats'));

        expect(screen.getByText('Loading...')).toBeTruthy();
        expect(screen.queryByText('No batting stats recorded yet.')).toBeNull();
        await act(async () => resolveBatting([]));
        expect(screen.getByText('No batting stats recorded yet.')).toBeTruthy();
    });

    it('keeps the career spinner up when the history request it replaced finishes late', async () => {
        let resolveHistory!: (rows: GameRow[]) => void;
        vi.mocked(getGameHistory).mockReset().mockReturnValueOnce(new Promise(r => { resolveHistory = r; }));
        let resolveBatting!: (rows: any[]) => void;
        vi.mocked(getCareerBattingStats).mockReturnValueOnce(new Promise(r => { resolveBatting = r; }));
        render(<StatsPage onBack={vi.fn()} />);

        fireEvent.click(screen.getByText('Career Stats'));
        await act(async () => resolveHistory([historyGame]));

        expect(screen.getByText('Loading...')).toBeTruthy();
        await act(async () => resolveBatting([]));
        expect(screen.queryByText('Loading...')).toBeNull();
        expect(screen.getByText('No batting stats recorded yet.')).toBeTruthy();
    });
});

describe('StatsPage series in history', () => {
    const lineup = (prefix: string) => ({
        slots: [1, 2, 3, 4].map(n => ({ assignedPosition: `Starter-${n}`, card: { name: `${prefix} SP${n}` } })),
    });
    const series = {
        id: 's1', home_user_id: 'me', away_user_id: 'them', home_username: 'me', away_username: 'Rival',
        best_of: 3, home_wins: 1, away_wins: 0, status: 'in_progress', starter_offset: 1,
    } as SeriesRow;
    const game1 = toHistoryGame({
        id: 'sg1', status: 'finished', home_user_id: 'me', away_user_id: 'them',
        home_username: 'me', away_username: 'Rival', winner_user_id: 'me',
        series_id: 's1', game_number: 1, created_at: '2026-01-02T00:00:00Z',
        score: { home: 4, away: 1 }, home_pitcher: 'My SP1', away_pitcher: 'Their SP1',
    });

    it('lists the games still to come of an undecided series, with their projected starters', async () => {
        vi.mocked(getGameHistory).mockReset().mockResolvedValue([game1]);
        vi.mocked(getSeriesByIds).mockResolvedValue([series]);
        vi.mocked(getGameLineups).mockResolvedValue({ sg1: { homeLineup: lineup('My'), awayLineup: lineup('Their') } });
        render(<StatsPage onBack={vi.fn()} />);

        expect(await screen.findByText('G2')).toBeTruthy();
        expect(screen.getByText('G3')).toBeTruthy();
        expect(screen.getAllByText('UPCOMING')).toHaveLength(2);
        expect(screen.getByText('· My SP2')).toBeTruthy();
        expect(getGameLineups).toHaveBeenCalledTimes(1);
        expect(getGameLineups).toHaveBeenCalledWith(['sg1']);
    });

    it('does not fetch lineups for a decided series', async () => {
        vi.mocked(getGameHistory).mockReset().mockResolvedValue([game1]);
        vi.mocked(getSeriesByIds).mockResolvedValue([{ ...series, status: 'finished', home_wins: 2, winner_user_id: 'me' }]);
        vi.mocked(getGameLineups).mockClear();
        render(<StatsPage onBack={vi.fn()} />);

        expect(await screen.findByText('G1')).toBeTruthy();
        expect(screen.queryByText('UPCOMING')).toBeNull();
        expect(getGameLineups).not.toHaveBeenCalled();
    });
});

describe('StatsPage empty history', () => {
    it('points to the lobby when there are no finished games', async () => {
        vi.mocked(getGameHistory).mockReset().mockResolvedValue([]);
        const onPlay = vi.fn();
        render(<StatsPage onBack={vi.fn()} onPlay={onPlay} />);

        fireEvent.click(await screen.findByRole('button', { name: 'Find a game' }));
        expect(onPlay).toHaveBeenCalled();
    });
});

describe('StatsPage empty career', () => {
    it('shows each empty career table like the empty history: on the page, with the way to a game', async () => {
        const onPlay = vi.fn();
        render(<StatsPage onBack={vi.fn()} onPlay={onPlay} />);
        await screen.findByText('W 5-2');
        fireEvent.click(screen.getByText('Career Stats'));

        for (const [tab, message] of [['Hitters', 'No batting stats recorded yet.'], ['Pitchers', 'No pitching stats recorded yet.']]) {
            fireEvent.click(await screen.findByRole('button', { name: tab }));
            const empty = await screen.findByText(message);
            // Not inside the table wrapper, which is an opaque slab on a phone.
            expect(empty.closest('.career-table-wrap')).toBeNull();
            expect(document.querySelector('.career-table-wrap')).toBeNull();
            onPlay.mockClear();
            fireEvent.click(screen.getByRole('button', { name: 'Find a game' }));
            expect(onPlay).toHaveBeenCalledTimes(1);
        }
    });
});
