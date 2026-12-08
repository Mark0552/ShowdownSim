import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Recording stand-in for the Supabase query builder. Every call made on a
 * query is recorded; when the query is awaited, the test's `respond` function
 * receives the finished query and returns the `{ data, error }` to resolve to.
 */
interface RecordedQuery {
    table: string;
    op: 'select' | 'insert' | 'update' | 'delete';
    /** Argument of insert()/update(), or the column list of a plain select(). */
    payload: any;
    /** Every chained call after the first, e.g. ['eq', ['id', 'g1']]. */
    chain: Array<[string, any[]]>;
}

const db = vi.hoisted(() => {
    const state = {
        queries: [] as any[],
        respond: (_q: any): { data?: any; error?: any; count?: number } => ({ data: [], error: null }),
        /** Realtime listeners registered through supabase.channel(...).on(...). */
        listeners: [] as Array<{ event: string; filter?: string; handler: (payload: any) => void }>,
    };
    function start(table: string, op: string, payload: any) {
        const recorded = { table, op, payload, chain: [] as Array<[string, any[]]> };
        state.queries.push(recorded);
        const q: any = {};
        for (const m of ['select', 'eq', 'neq', 'in', 'is', 'or', 'not', 'order', 'single', 'maybeSingle']) {
            q[m] = (...args: any[]) => { recorded.chain.push([m, args]); return q; };
        }
        q.then = (ok: any, fail: any) => Promise.resolve().then(() => state.respond(recorded)).then(ok, fail);
        return q;
    }
    const supabase = {
        channel: () => {
            const channel: any = {
                on: (_type: string, opts: { event: string; filter?: string }, handler: (payload: any) => void) => {
                    state.listeners.push({ event: opts.event, filter: opts.filter, handler });
                    return channel;
                },
                subscribe: () => channel,
            };
            return channel;
        },
        from: (table: string) => ({
            select: (...args: any[]) => start(table, 'select', args[0]),
            insert: (values: any) => start(table, 'insert', values),
            update: (values: any) => start(table, 'update', values),
            delete: () => start(table, 'delete', undefined),
        }),
    };
    return { state, supabase };
});

vi.mock('./supabase', () => ({ supabase: db.supabase }));
vi.mock('./auth', () => ({
    getUser: vi.fn().mockResolvedValue({ id: 'me' }),
    getUsername: () => 'me',
}));

import {
    getMyGames, getFinishedSeriesGames, deleteGame, selectLineup, joinGame, markReadyForDraft, pickAwaitingNextGameIds, subscribeToGame,
} from './games';

const queries = () => db.state.queries as RecordedQuery[];
/** The arguments of the first `method` call chained onto a query. */
const arg = (q: RecordedQuery, method: string) => q.chain.find(([m]) => m === method)?.[1];
const filtersOn = (q: RecordedQuery, column: string) =>
    q.chain.filter(([m, a]) => ['eq', 'neq', 'in', 'is'].includes(m) && a[0] === column);

beforeEach(() => {
    db.state.queries = [];
    db.state.respond = () => ({ data: [], error: null });
    db.state.listeners = [];
});

describe('GAME_SERVER_URL', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    it('defaults to the production game server', async () => {
        const { GAME_SERVER_URL } = await import('./games');
        expect(GAME_SERVER_URL).toBe('wss://showdownsim-production.up.railway.app');
    });

    it('can be pointed at another server with VITE_WS_URL', async () => {
        vi.stubEnv('VITE_WS_URL', 'ws://localhost:3001');
        vi.resetModules();
        const { GAME_SERVER_URL } = await import('./games');
        expect(GAME_SERVER_URL).toBe('ws://localhost:3001');
    });
});

describe('getMyGames', () => {
    it('includes my own game that is still waiting for an opponent', async () => {
        const waiting = { id: 'g1', status: 'waiting', home_user_id: 'me', away_user_id: null, series_id: null };
        db.state.respond = (q: RecordedQuery) => {
            const statuses = arg(q, 'in');
            if (q.table === 'games' && statuses?.[0] === 'status' && statuses[1].includes('waiting')) {
                return { data: [waiting], error: null };
            }
            return { data: [], error: null };
        };

        const mine = await getMyGames();

        expect(mine).toEqual([waiting]);
        // Scoped to games I am part of, so other people's open games stay out.
        const active = queries().find(q => filtersOn(q, 'status').some(([m]) => m === 'in'))!;
        expect(arg(active, 'or')?.[0]).toBe('home_user_id.eq.me,away_user_id.eq.me');
    });
});

describe('getFinishedSeriesGames', () => {
    it('reads every finished game of the given series, in game order', async () => {
        const rows = [{ id: 'g1', series_id: 's1', game_number: 1 }, { id: 'g2', series_id: 's1', game_number: 2 }];
        db.state.respond = () => ({ data: rows, error: null });

        expect(await getFinishedSeriesGames(['s1', 's2'])).toEqual(rows);

        const [q] = queries();
        expect(q.table).toBe('games');
        expect(arg(q, 'in')).toEqual(['series_id', ['s1', 's2']]);
        expect(filtersOn(q, 'status')).toEqual([['eq', ['status', 'finished']]]);
        expect(arg(q, 'order')).toEqual(['game_number', { ascending: true }]);
    });

    it('asks nothing when there is no series to show', async () => {
        expect(await getFinishedSeriesGames([])).toEqual([]);
        expect(queries()).toHaveLength(0);
    });
});

describe('getMyGames: finished series games', () => {
    it('scans finished games without their state and loads only the awaiting-next rows in full', async () => {
        const fullG2 = { id: 's1-g2', status: 'finished', series_id: 's1', game_number: 2, state: { big: true } };
        db.state.respond = (q: RecordedQuery) => {
            if (q.table === 'series') return { data: [{ id: 's1', status: 'waiting' }, { id: 's2', status: 'finished' }], error: null };
            if (q.table !== 'games') return { data: [], error: null };
            if (filtersOn(q, 'status').some(([m, a]) => m === 'eq' && a[1] === 'finished')) {
                return {
                    data: [
                        { id: 's1-g1', series_id: 's1', game_number: 1 },
                        { id: 's1-g2', series_id: 's1', game_number: 2 },
                        { id: 's2-g1', series_id: 's2', game_number: 1 },
                        { id: 's2-g2', series_id: 's2', game_number: 2 },
                    ],
                    error: null,
                };
            }
            if (filtersOn(q, 'id').some(([m]) => m === 'in')) return { data: [fullG2], error: null };
            return { data: [], error: null };
        };

        const mine = await getMyGames();

        expect(mine).toEqual([fullG2]);
        const scan = queries().find(q => filtersOn(q, 'status').some(([m, a]) => m === 'eq' && a[1] === 'finished'))!;
        expect(scan.payload).toBe('id, series_id, game_number');
        const detail = queries().find(q => q.table === 'games' && filtersOn(q, 'id').some(([m]) => m === 'in'))!;
        expect(detail.payload).toBe('*');
        expect(arg(detail, 'in')).toEqual(['id', ['s1-g2']]);
    });

    it('makes no detail request when nothing is awaiting a next game', async () => {
        await getMyGames();

        expect(queries().some(q => q.table === 'games' && filtersOn(q, 'id').some(([m]) => m === 'in'))).toBe(false);
    });
});

describe('pickAwaitingNextGameIds', () => {
    const none = new Set<string>();

    it('picks the latest finished game of an undecided series', () => {
        const finished = [
            { id: 'a', series_id: 's1', game_number: 1 },
            { id: 'b', series_id: 's1', game_number: 2 },
        ];
        expect(pickAwaitingNextGameIds(finished, [], none)).toEqual(['b']);
    });

    it('picks nothing when a later game of the series is already under way', () => {
        const finished = [{ id: 'a', series_id: 's1', game_number: 1 }];
        const active = [{ series_id: 's1', game_number: 2 }];
        expect(pickAwaitingNextGameIds(finished, active, none)).toEqual([]);
    });

    it('skips decided series and keeps series separate', () => {
        const finished = [
            { id: 'a', series_id: 's1', game_number: 3 },
            { id: 'b', series_id: 's2', game_number: 1 },
        ];
        expect(pickAwaitingNextGameIds(finished, [], new Set(['s1']))).toEqual(['b']);
    });
});

describe('selectLineup', () => {
    /**
     * Respond as a single games row that honours the filters on an UPDATE.
     * `beforeNextUpdate` runs once, after this client's read and before its
     * write lands — the window in which the other player's write can arrive.
     */
    function gameTable(initial: Record<string, any>) {
        const row: Record<string, any> = { id: 'g1', state: {}, home_ready: false, away_ready: false, ...initial };
        const hooks = { beforeNextUpdate: null as (() => void) | null, updates: 0 };
        db.state.respond = (q: RecordedQuery) => {
            if (q.op === 'select') return { data: structuredClone(row), error: null };
            if (q.op === 'update') {
                hooks.beforeNextUpdate?.();
                hooks.beforeNextUpdate = null;
                hooks.updates++;
                const matches = q.chain
                    .filter(([m]) => m === 'eq' || m === 'is')
                    .every(([, [column, value]]) => (row[column] ?? null) === value);
                if (!matches) return { data: [], error: null };
                Object.assign(row, structuredClone(q.payload));
                return { data: [{ id: row.id }], error: null };
            }
            return { data: [], error: null };
        };
        return { row, hooks };
    }

    it('saves the lineup snapshot and marks the player ready', async () => {
        const { row } = gameTable({});

        await selectLineup('g1', 'home', 'L1', 'My Team', { slots: ['mine'] });

        expect(row).toMatchObject({
            home_lineup_id: 'L1',
            home_lineup_name: 'My Team',
            home_ready: true,
            away_ready: false,
            state: { homeLineup: { slots: ['mine'] } },
        });
    });

    it('keeps the opponent\'s lineup when both players ready up at the same moment', async () => {
        const { row, hooks } = gameTable({});
        // The opponent's write lands between our read (state: {}) and our write.
        hooks.beforeNextUpdate = () => {
            row.state = { awayLineup: { slots: ['theirs'] } };
            row.away_lineup_id = 'L2';
            row.away_ready = true;
        };

        await selectLineup('g1', 'home', 'L1', 'My Team', { slots: ['mine'] });

        expect(row.state).toEqual({
            homeLineup: { slots: ['mine'] },
            awayLineup: { slots: ['theirs'] },
        });
        expect(row).toMatchObject({ home_ready: true, away_ready: true, away_lineup_id: 'L2' });
        expect(hooks.updates).toBe(2);
    });

    it('merges into the opponent\'s lineup when they were ready first', async () => {
        const { row } = gameTable({ state: { awayLineup: { slots: ['theirs'] } }, away_ready: true });

        await selectLineup('g1', 'home', 'L1', 'My Team', { slots: ['mine'] });

        expect(row.state).toEqual({
            homeLineup: { slots: ['mine'] },
            awayLineup: { slots: ['theirs'] },
        });
    });

    it('reports a game that no longer exists', async () => {
        db.state.respond = () => ({ data: null, error: null });

        await expect(selectLineup('g1', 'away', 'L1', 'My Team', {})).rejects.toThrow(/no longer available/);
    });
});

describe('joinGame', () => {
    /** Respond as a games table whose row reads back as `rowAfter` once the join's update has run. */
    function tableReadingBack(rowAfter: Record<string, any> | null) {
        db.state.respond = (q: RecordedQuery) => {
            if (q.table === 'games' && q.op === 'select') {
                return rowAfter
                    ? { data: rowAfter, error: null }
                    : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
            }
            return { data: null, error: null };
        };
    }
    const waitingRow = { id: 'g1', status: 'waiting', home_user_id: 'host', away_user_id: null, series_id: null };

    it('returns the game once the row shows me in the away seat', async () => {
        const joined = { ...waitingRow, status: 'lineup_select', away_user_id: 'me' };
        tableReadingBack(joined);

        await expect(joinGame('g1')).resolves.toEqual(joined);

        const update = queries().find(q => q.op === 'update')!;
        expect(update.payload).toMatchObject({ away_user_id: 'me', status: 'lineup_select' });
        expect(filtersOn(update, 'status').map(([, a]) => a[1])).toEqual(['waiting']);
    });

    it('fails when the write was filtered out and the game is still waiting without me', async () => {
        tableReadingBack(waitingRow);

        await expect(joinGame('g1')).rejects.toThrow(/Could not join that game/);
    });

    it('fails when someone else holds the seat', async () => {
        tableReadingBack({ ...waitingRow, status: 'lineup_select', away_user_id: 'someone-else' });

        await expect(joinGame('g1')).rejects.toThrow(/no longer available/);
    });

    it('fails when the game can no longer be read at all', async () => {
        tableReadingBack(null);

        await expect(joinGame('g1')).rejects.toThrow(/no longer available/);
    });

    it('records the joiner on the series row of a series game', async () => {
        tableReadingBack({ ...waitingRow, status: 'lineup_select', away_user_id: 'me', series_id: 's1' });

        await joinGame('g1');

        const seriesUpdate = queries().find(q => q.table === 'series' && q.op === 'update')!;
        expect(seriesUpdate.payload).toMatchObject({ away_user_id: 'me' });
        expect(arg(seriesUpdate, 'eq')).toEqual(['id', 's1']);
    });
});

describe('markReadyForDraft', () => {
    it('sets only my own ready flag and asks for the changed rows back', async () => {
        db.state.respond = () => ({ data: [{ id: 'g1' }], error: null });

        await markReadyForDraft('g1', 'away');

        const update = queries().find(q => q.op === 'update')!;
        expect(update.payload).toEqual({ away_ready: true });
        expect(arg(update, 'select')).toEqual(['id']);
    });

    it('fails when the write changed no row', async () => {
        db.state.respond = () => ({ data: [], error: null });

        await expect(markReadyForDraft('g1', 'home')).rejects.toThrow(/Could not ready up/);
    });
});

describe('subscribeToGame', () => {
    const deliver = (event: string, payload: any) =>
        db.state.listeners.filter(l => l.event === event).forEach(l => l.handler(payload));

    it('reports the game gone when its own row is deleted', () => {
        const onDelete = vi.fn();
        subscribeToGame('g1', vi.fn(), onDelete);

        deliver('DELETE', { old: { id: 'g1' } });

        expect(onDelete).toHaveBeenCalledTimes(1);
    });

    it('ignores the deletion of some other game, which the server may deliver unfiltered', () => {
        const onDelete = vi.fn();
        subscribeToGame('g1', vi.fn(), onDelete);

        deliver('DELETE', { old: { id: 'someone-elses-game' } });
        deliver('DELETE', { old: {} });

        expect(onDelete).not.toHaveBeenCalled();
    });

    it('passes updates of the game on', () => {
        const onUpdate = vi.fn();
        subscribeToGame('g1', onUpdate);

        deliver('UPDATE', { new: { id: 'g1', status: 'lineup_select' } });

        expect(onUpdate).toHaveBeenCalledWith({ id: 'g1', status: 'lineup_select' });
    });
});

describe('deleteGame', () => {
    /** Respond as a table holding `row`, where the delete removes `deletedRows`. */
    function tableWith(row: any, deletedRows: any[]) {
        db.state.respond = (q: RecordedQuery) => {
            if (q.table === 'games' && q.op === 'select' && q.payload === 'series_id') return { data: row, error: null };
            if (q.table === 'games' && q.op === 'delete') return { data: deletedRows, error: null };
            if (q.table === 'games' && q.op === 'select') return { data: null, error: null, count: 0 };
            return { data: [], error: null };
        };
    }

    it('fails when row-level security lets the delete through with nothing removed', async () => {
        tableWith({ series_id: null }, []);

        await expect(deleteGame('g1')).rejects.toThrow(/could not be deleted/);
    });

    it('asks the delete to return the removed rows', async () => {
        tableWith({ series_id: null }, [{ id: 'g1' }]);

        await expect(deleteGame('g1')).resolves.toBeUndefined();

        const del = queries().find(q => q.op === 'delete')!;
        expect(arg(del, 'select')).toEqual(['id']);
    });

    it('treats a game that is already gone as deleted', async () => {
        tableWith(null, []);

        await expect(deleteGame('g1')).resolves.toBeUndefined();
    });

    it('removes the series along with its last game', async () => {
        tableWith({ series_id: 's1' }, [{ id: 'g1' }]);

        await deleteGame('g1');

        const seriesDelete = queries().find(q => q.table === 'series' && q.op === 'delete');
        expect(seriesDelete && arg(seriesDelete, 'eq')).toEqual(['id', 's1']);
    });
});
