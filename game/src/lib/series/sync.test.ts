import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GameRow, SeriesRow } from '../../types/game';

vi.mock('./db', () => ({
    getSeries: vi.fn(),
    getSeriesGames: vi.fn(),
    getSeriesGameSummaries: vi.fn(),
    updateSeries: vi.fn(),
}));

import { getSeries, getSeriesGames, getSeriesGameSummaries, updateSeries } from './db';
import { syncSeriesWinsFromGames } from './sync';
import { finalizeSeriesGame } from './finalize';
import { isCreatorHomeInGame, tallySeriesWins, isSeriesDecided } from '../seriesSchedule';

const CREATOR = 'creator-id';
const OPPONENT = 'opponent-id';

/** A finished series game with the home/away sides the schedule assigns. */
function finishedGame(bestOf: number, gameNumber: number, winner: string): GameRow {
    const creatorHome = isCreatorHomeInGame(bestOf, gameNumber);
    return {
        id: `g${gameNumber}`,
        status: 'finished',
        game_number: gameNumber,
        home_user_id: creatorHome ? CREATOR : OPPONENT,
        away_user_id: creatorHome ? OPPONENT : CREATOR,
        winner_user_id: winner,
    } as GameRow;
}

function seriesRow(bestOf: number, overrides: Partial<SeriesRow> = {}): SeriesRow {
    return {
        id: 's1',
        home_user_id: CREATOR,
        away_user_id: OPPONENT,
        best_of: bestOf,
        home_wins: 0,
        away_wins: 0,
        status: 'waiting',
        winner_user_id: null,
        ...overrides,
    } as SeriesRow;
}

describe('tallySeriesWins', () => {
    it('credits the creator for a win in a game the opponent hosted', () => {
        // Best-of-5: the opponent hosts game 3, so the creator wins it as the AWAY side.
        const games = [1, 2, 3].map(n => finishedGame(5, n, CREATOR));
        expect(games[2].home_user_id).toBe(OPPONENT);
        expect(tallySeriesWins(games, CREATOR)).toEqual({ creatorWins: 3, opponentWins: 0 });
    });

    it('does not turn four home-side wins into a sweep', () => {
        // Best-of-7: creator hosts 1-2, opponent hosts 3-4. The home side
        // winning all four leaves the series tied 2-2.
        const games = [
            finishedGame(7, 1, CREATOR),
            finishedGame(7, 2, CREATOR),
            finishedGame(7, 3, OPPONENT),
            finishedGame(7, 4, OPPONENT),
        ];
        const tally = tallySeriesWins(games, CREATOR);
        expect(tally).toEqual({ creatorWins: 2, opponentWins: 2 });
        expect(isSeriesDecided(7, tally.creatorWins, tally.opponentWins)).toBe(false);
    });

    it('ignores games that are not finished or have no winner', () => {
        const games = [
            finishedGame(3, 1, CREATOR),
            { ...finishedGame(3, 2, OPPONENT), status: 'in_progress' } as GameRow,
            { ...finishedGame(3, 3, OPPONENT), winner_user_id: null } as GameRow,
        ];
        expect(tallySeriesWins(games, CREATOR)).toEqual({ creatorWins: 1, opponentWins: 0 });
    });
});

describe('isSeriesDecided', () => {
    it('needs a majority of best_of', () => {
        expect(isSeriesDecided(3, 1, 1)).toBe(false);
        expect(isSeriesDecided(3, 2, 0)).toBe(true);
        expect(isSeriesDecided(5, 2, 2)).toBe(false);
        expect(isSeriesDecided(5, 1, 3)).toBe(true);
        expect(isSeriesDecided(7, 3, 3)).toBe(false);
        expect(isSeriesDecided(7, 4, 3)).toBe(true);
    });
});

beforeEach(() => {
    vi.mocked(getSeries).mockReset();
    vi.mocked(getSeriesGames).mockReset();
    vi.mocked(getSeriesGameSummaries).mockReset();
    vi.mocked(updateSeries).mockReset().mockResolvedValue(undefined);
});

describe('syncSeriesWinsFromGames', () => {
    it('counts wins from the stateless game summaries', async () => {
        vi.mocked(getSeries).mockResolvedValue(seriesRow(3));
        vi.mocked(getSeriesGameSummaries).mockResolvedValue([finishedGame(3, 1, CREATOR)]);

        await syncSeriesWinsFromGames('s1');

        expect(getSeriesGames).not.toHaveBeenCalled();
    });

    it('finishes a best-of-5 when the creator wins games 1-3', async () => {
        vi.mocked(getSeries).mockResolvedValue(seriesRow(5));
        vi.mocked(getSeriesGameSummaries).mockResolvedValue([1, 2, 3].map(n => finishedGame(5, n, CREATOR)));

        const result = await syncSeriesWinsFromGames('s1');

        expect(updateSeries).toHaveBeenCalledWith('s1', {
            home_wins: 3,
            away_wins: 0,
            status: 'finished',
            winner_user_id: CREATOR,
        });
        expect(result.home_wins).toBe(3);
        expect(result.status).toBe('finished');
    });

    it('keeps a best-of-7 open at 2-2 when the home side won every game', async () => {
        vi.mocked(getSeries).mockResolvedValue(seriesRow(7));
        vi.mocked(getSeriesGameSummaries).mockResolvedValue([
            finishedGame(7, 1, CREATOR),
            finishedGame(7, 2, CREATOR),
            finishedGame(7, 3, OPPONENT),
            finishedGame(7, 4, OPPONENT),
        ]);

        const result = await syncSeriesWinsFromGames('s1');

        expect(updateSeries).toHaveBeenCalledWith('s1', { home_wins: 2, away_wins: 2 });
        expect(result.status).toBe('waiting');
        expect(result.winner_user_id).toBeNull();
    });

    it('names the opponent as winner when they take the series on the road', async () => {
        vi.mocked(getSeries).mockResolvedValue(seriesRow(3));
        // Best-of-3 is played entirely at the creator's park.
        vi.mocked(getSeriesGameSummaries).mockResolvedValue([
            finishedGame(3, 1, OPPONENT),
            finishedGame(3, 2, OPPONENT),
        ]);

        await syncSeriesWinsFromGames('s1');

        expect(updateSeries).toHaveBeenCalledWith('s1', {
            home_wins: 0,
            away_wins: 2,
            status: 'finished',
            winner_user_id: OPPONENT,
        });
    });

    it('does not write when the stored tally is already correct', async () => {
        vi.mocked(getSeries).mockResolvedValue(seriesRow(3, { home_wins: 1, away_wins: 0 }));
        vi.mocked(getSeriesGameSummaries).mockResolvedValue([finishedGame(3, 1, CREATOR)]);

        await syncSeriesWinsFromGames('s1');

        expect(updateSeries).not.toHaveBeenCalled();
    });
});

describe('finalizeSeriesGame', () => {
    /** Game 1, won by the creator at home: Starter-3 started, reliever R1 came in. */
    function playedGame1(): GameRow {
        const starter = { cardId: 'sp3', role: 'Starter', assignedPosition: 'Starter-3', type: 'pitcher' };
        const reliever = { cardId: 'r1', role: 'Reliever', assignedPosition: 'Reliever', type: 'pitcher' };
        return {
            ...finishedGame(3, 1, CREATOR),
            state: {
                homeTeam: {
                    pitcher: reliever,
                    bullpen: [],
                    archivedPlayers: { sp3: starter },
                    pitcherStats: { sp3: { bf: 20 }, r1: { bf: 4 } },
                },
                awayTeam: {
                    pitcher: { cardId: 'osp', role: 'Starter', assignedPosition: 'Starter-3', type: 'pitcher' },
                    bullpen: [],
                    pitcherStats: { osp: { bf: 30 } },
                },
            },
        } as GameRow;
    }

    it('loads the series and its games once for all three syncs', async () => {
        vi.mocked(getSeries).mockResolvedValue(seriesRow(3));
        vi.mocked(getSeriesGames).mockResolvedValue([playedGame1()]);

        const result = await finalizeSeriesGame('s1');

        expect(getSeriesGames).toHaveBeenCalledTimes(1);
        expect(getSeries).toHaveBeenCalledTimes(1);
        expect(getSeriesGameSummaries).not.toHaveBeenCalled();
        // The returned row reflects everything the syncs wrote.
        expect(result).toMatchObject({
            starter_offset: 3,
            reliever_history: { creator: { r1: [1] }, opponent: {} },
            home_wins: 1,
            away_wins: 0,
        });
    });

    it('writes nothing when the stored aggregates already match the games', async () => {
        vi.mocked(getSeries).mockResolvedValue(seriesRow(3, {
            starter_offset: 3,
            reliever_history: { opponent: {}, creator: { r1: [1] } },
            home_wins: 1,
        }));
        vi.mocked(getSeriesGames).mockResolvedValue([playedGame1()]);

        await finalizeSeriesGame('s1');

        expect(updateSeries).not.toHaveBeenCalled();
    });
});
