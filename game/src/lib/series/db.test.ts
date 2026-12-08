import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GameRow, SeriesRow } from '../../types/game';

/**
 * Minimal stand-in for the Supabase query builder: every filter method
 * returns the same thenable, which resolves to whatever rows the test queued
 * for that table (filters are ignored — each test holds a single series).
 * Inserts are recorded so tests can assert none happened. A delete empties
 * the table and returns the removed rows, unless the table is listed in
 * `deletesFiltered`, which mimics row-level security: no error, nothing
 * removed.
 */
const db = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, any[]>,
        inserts: [] as Array<{ table: string; values: any }>,
        deletesFiltered: new Set<string>(),
    };
    function query(result: () => { data: any; error: any }) {
        const q: any = {};
        for (const m of ['select', 'eq', 'neq', 'in', 'is', 'or', 'not', 'order']) q[m] = () => q;
        q.single = () => query(() => {
            const r = result();
            const list = Array.isArray(r.data) ? r.data : [r.data];
            return { data: list[0] ?? null, error: r.error };
        });
        q.maybeSingle = q.single;
        q.then = (ok: any, fail: any) => Promise.resolve(result()).then(ok, fail);
        return q;
    }
    const supabase = {
        from(table: string) {
            return {
                select: () => query(() => ({ data: state.rows[table] ?? [], error: null })),
                insert: (values: any) => {
                    state.inserts.push({ table, values });
                    return query(() => ({ data: [{ id: 'new-game', ...values }], error: null }));
                },
                update: () => query(() => ({ data: [], error: null })),
                delete: () => {
                    let removed: any[] | null = null;
                    return query(() => {
                        if (state.deletesFiltered.has(table)) return { data: [], error: null };
                        if (!removed) {
                            removed = state.rows[table] ?? [];
                            state.rows[table] = [];
                        }
                        return { data: removed, error: null };
                    });
                },
            };
        },
    };
    return { state, supabase };
});

vi.mock('../supabase', () => ({ supabase: db.supabase }));

import { ensureNextSeriesGame, nextSeriesGameBlocker, deleteSeries } from './db';

const CREATOR = 'creator-id';
const OPPONENT = 'opponent-id';

function game(gameNumber: number, overrides: Partial<GameRow> = {}): GameRow {
    return {
        id: `g${gameNumber}`,
        status: 'finished',
        game_number: gameNumber,
        home_user_id: CREATOR,
        away_user_id: OPPONENT,
        winner_user_id: CREATOR,
        state: { homeLineup: { slots: [] }, awayLineup: { slots: [] } },
        ...overrides,
    } as GameRow;
}

function series(bestOf: number, overrides: Partial<SeriesRow> = {}): SeriesRow {
    return {
        id: 's1',
        home_user_id: CREATOR,
        away_user_id: OPPONENT,
        home_username: 'creator',
        away_username: 'opponent',
        best_of: bestOf,
        home_wins: 0,
        away_wins: 0,
        status: 'waiting',
        ...overrides,
    } as SeriesRow;
}

describe('nextSeriesGameBlocker', () => {
    it('allows the next game of an undecided series', () => {
        expect(nextSeriesGameBlocker(series(3), [game(1)], 2)).toBeNull();
        expect(nextSeriesGameBlocker(
            series(3),
            [game(1), game(2, { winner_user_id: OPPONENT })],
            3,
        )).toBeNull();
    });

    it('refuses once the games themselves decide the series, whatever the series row says', () => {
        // The stored tally still reads 1-0 (stale) but both games are won.
        const stale = series(3, { home_wins: 1, away_wins: 0 });
        expect(nextSeriesGameBlocker(stale, [game(1), game(2)], 3)).toMatch(/already decided/);
    });

    it('refuses a game number beyond best_of', () => {
        const games = [game(1), game(2, { winner_user_id: OPPONENT }), game(3, { status: 'in_progress', winner_user_id: null })];
        expect(nextSeriesGameBlocker(series(3), games, 4)).toMatch(/no game 4/);
    });

    it('refuses while the previous game is unfinished or missing', () => {
        expect(nextSeriesGameBlocker(series(5), [game(1, { status: 'in_progress', winner_user_id: null })], 2))
            .toMatch(/game 1 has not finished/);
        expect(nextSeriesGameBlocker(series(5), [game(1)], 3)).toMatch(/game 2 has not finished/);
    });
});

describe('deleteSeries', () => {
    beforeEach(() => {
        db.state.rows = { games: [game(1)], series: [series(3)] };
        db.state.inserts = [];
        db.state.deletesFiltered = new Set();
    });

    it('deletes the games and the series row', async () => {
        await expect(deleteSeries('s1')).resolves.toBeUndefined();
        expect(db.state.rows.games).toEqual([]);
        expect(db.state.rows.series).toEqual([]);
    });

    it('fails when the series row is still there after a delete that reported no error', async () => {
        db.state.deletesFiltered.add('series');

        await expect(deleteSeries('s1')).rejects.toThrow(/only the user who created the series/);
    });

    it('names the games as the reason when they could not be removed', async () => {
        db.state.deletesFiltered.add('games');
        db.state.deletesFiltered.add('series');

        await expect(deleteSeries('s1')).rejects.toThrow(/1 game could not be removed/);
    });
});

describe('ensureNextSeriesGame', () => {
    beforeEach(() => {
        db.state.rows = {};
        db.state.inserts = [];
        db.state.deletesFiltered = new Set();
    });

    it('does not create game 3 of a best-of-3 that is already 2-0', async () => {
        db.state.rows.games = [game(1), game(2)];
        db.state.rows.series = [series(3, { home_wins: 1 })];

        await expect(ensureNextSeriesGame('s1', 3)).rejects.toThrow(/already decided/);
        expect(db.state.inserts).toHaveLength(0);
    });

    it('does not create the next game before the previous one is recorded as finished', async () => {
        db.state.rows.games = [game(1, { status: 'in_progress', winner_user_id: null })];
        db.state.rows.series = [series(3)];

        await expect(ensureNextSeriesGame('s1', 2)).rejects.toThrow(/game 1 has not finished/);
        expect(db.state.inserts).toHaveLength(0);
    });

    it('returns the existing row when the other client already created the game', async () => {
        const g2 = game(2, { status: 'lineup_select', winner_user_id: null });
        db.state.rows.games = [game(1), g2];
        db.state.rows.series = [series(3)];

        await expect(ensureNextSeriesGame('s1', 2)).resolves.toBe(g2);
        expect(db.state.inserts).toHaveLength(0);
    });

    it('creates the next game with sides swapped per the schedule', async () => {
        // Best-of-5 game 3 is hosted by the opponent.
        db.state.rows.games = [game(1), game(2, { winner_user_id: OPPONENT })];
        db.state.rows.series = [series(5)];

        const created = await ensureNextSeriesGame('s1', 3);

        expect(db.state.inserts).toHaveLength(1);
        expect(db.state.inserts[0].table).toBe('games');
        expect(created.home_user_id).toBe(OPPONENT);
        expect(created.away_user_id).toBe(CREATOR);
        expect(created.game_number).toBe(3);
    });
});
