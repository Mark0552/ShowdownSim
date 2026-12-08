import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import type { GameRow, SeriesRow } from '../../types/game';
import SeriesCard from './SeriesCard';

afterEach(() => cleanup());

function series(overrides: Partial<SeriesRow> = {}): SeriesRow {
    return {
        id: 's1', mode: 'lineup',
        home_user_id: 'creator', away_user_id: 'opponent',
        home_username: 'Alice', away_username: 'Bob',
        best_of: 5, home_wins: 0, away_wins: 0,
        home_lineup_id: null, away_lineup_id: null, home_lineup_name: null, away_lineup_name: null,
        status: 'waiting', winner_user_id: null, starter_offset: 0, reliever_history: null,
        created_at: '2026-01-01T00:00:00Z',
        ...overrides,
    };
}

function finishedGame(gameNumber: number, winner: 'creator' | 'opponent'): GameRow {
    return {
        id: `g${gameNumber}`, status: 'finished', mode: 'lineup',
        home_user_id: 'creator', away_user_id: 'opponent',
        home_username: 'Alice', away_username: 'Bob',
        winner_user_id: winner, series_id: 's1', game_number: gameNumber,
        state: { score: winner === 'creator' ? { home: 4, away: 1 } : { home: 2, away: 6 } },
    } as GameRow;
}

describe('SeriesCard header', () => {
    it('gives the record in the same order as the names beside it', () => {
        // The creator (Alice) leads the opponent (Bob) two games to one.
        const { container } = render(
            <SeriesCard
                series={series({ home_wins: 2, away_wins: 1 })}
                games={[finishedGame(1, 'creator'), finishedGame(2, 'opponent'), finishedGame(3, 'creator')]}
                userId="creator"
            />,
        );

        const names = Array.from(container.querySelectorAll('.series-card-user')).map(el => el.textContent);
        expect(names).toEqual(['Bob', 'Alice']);
        expect(container.querySelector('.series-card-record')!.textContent).toBe('1–2');
    });

    it('marks the series winner on the name the larger number sits under', () => {
        const { container } = render(
            <SeriesCard
                series={series({ best_of: 3, home_wins: 0, away_wins: 2, status: 'finished', winner_user_id: 'opponent' })}
                games={[finishedGame(1, 'opponent'), finishedGame(2, 'opponent')]}
                userId="creator"
            />,
        );

        expect(container.querySelector('.series-card-user.winner')!.textContent).toBe('Bob');
        expect(container.querySelector('.series-card-record')!.textContent).toBe('2–0');
    });
});

describe('SeriesCard finished games', () => {
    it('sums each finished game up in one line in the lobby (phones show it instead of the rows)', () => {
        const { container } = render(
            <SeriesCard
                series={series({ home_wins: 1, away_wins: 1 })}
                games={[finishedGame(1, 'creator'), finishedGame(2, 'opponent')]}
                userId="creator"
            />,
        );

        const results = Array.from(container.querySelectorAll('.series-game.final .series-game-result'))
            .map(el => el.textContent);
        expect(results).toEqual(['Alice won 4–1', 'Bob won 6–2']);
    });

    it('keeps full rows only, without the summary, in the clickable history view', () => {
        const { container } = render(
            <SeriesCard
                series={series({ home_wins: 1, away_wins: 1 })}
                games={[finishedGame(1, 'creator'), finishedGame(2, 'opponent')]}
                userId="creator"
                onGameClick={() => {}}
            />,
        );

        expect(container.querySelector('.series-game.final')).toBeNull();
        expect(container.querySelector('.series-game-result')).toBeNull();
    });
});

describe('SeriesCard clickable games', () => {
    it('shows a View button on each game that opens, and none in the lobby', () => {
        const onGameClick = vi.fn();
        const { container, getAllByRole, rerender } = render(
            <SeriesCard series={series({ home_wins: 1 })} games={[finishedGame(1, 'creator')]} userId="creator" onGameClick={onGameClick} />,
        );

        const view = getAllByRole('button', { name: 'View' });
        expect(view).toHaveLength(1);
        fireEvent.click(view[0]);
        expect(onGameClick).toHaveBeenCalledWith(expect.objectContaining({ id: 'g1' }));

        rerender(<SeriesCard series={series({ home_wins: 1 })} games={[finishedGame(1, 'creator')]} userId="creator" />);
        expect(container.querySelector('.series-game-view')).toBeNull();
    });
});
