import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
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
    getCareerBattingStats: vi.fn().mockResolvedValue([]),
    getCareerPitchingStats: vi.fn().mockResolvedValue([]),
}));

import StatsPage from './StatsPage';
import { getGame } from '../lib/games';
import { getGameHistory, getCareerBattingStats, toHistoryGame } from '../lib/stats';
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
        fireEvent.click(await screen.findByText("Derek Jeter ('05 UL #221)"));

        expect((await screen.findByTestId('card-preview')).textContent).toContain('Derek Jeter');
        fireEvent.click(screen.getByText('Close preview'));
        expect(screen.queryByTestId('card-preview')).toBeNull();
    });
});
