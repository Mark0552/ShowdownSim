import { describe, it, expect, vi, beforeEach } from 'vitest';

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

import { getMyGames, deleteGame } from './games';

const queries = () => db.state.queries as RecordedQuery[];
/** The arguments of the first `method` call chained onto a query. */
const arg = (q: RecordedQuery, method: string) => q.chain.find(([m]) => m === method)?.[1];
const filtersOn = (q: RecordedQuery, column: string) =>
    q.chain.filter(([m, a]) => ['eq', 'neq', 'in', 'is'].includes(m) && a[0] === column);

beforeEach(() => {
    db.state.queries = [];
    db.state.respond = () => ({ data: [], error: null });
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
