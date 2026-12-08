import { describe, it, expect, vi, beforeEach } from 'vitest';

// The real Supabase client pointed at a stub fetch, so the tests see the
// exact request PostgREST would receive.
const http = vi.hoisted(() => ({
    requests: [] as string[],
    rows: [] as any[],
}));

vi.mock('./supabase', async () => {
    const { createClient } = await import('@supabase/supabase-js');
    const fetchStub = async (input: any) => {
        http.requests.push(String(typeof input === 'string' ? input : input.url ?? input));
        return new Response(JSON.stringify(http.rows), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    };
    return {
        supabase: createClient('http://db.test', 'anon-key', {
            global: { fetch: fetchStub as typeof fetch },
            auth: { persistSession: false, autoRefreshToken: false },
        }),
    };
});
vi.mock('./auth', () => ({ getUser: vi.fn().mockResolvedValue({ id: 'me' }) }));

import { getGameHistory, toHistoryGame } from './stats';

beforeEach(() => {
    http.requests = [];
    http.rows = [];
});

describe('getGameHistory', () => {
    it('asks for the score and pitchers out of state instead of the whole state', async () => {
        await getGameHistory();

        expect(http.requests).toHaveLength(1);
        const url = new URL(http.requests[0]);
        const columns = url.searchParams.get('select')!.split(',');
        expect(columns).not.toContain('*');
        expect(columns).not.toContain('state');
        expect(columns).toContain('score:state->score');
        expect(columns).toContain('home_pitcher:state->homeTeam->pitcher->>name');
        expect(columns).toContain('away_pitcher:state->awayTeam->pitcher->>name');
        // Everything the history list and SeriesCard read off a game row.
        for (const column of ['id', 'status', 'home_user_id', 'away_user_id', 'home_username',
            'away_username', 'winner_user_id', 'series_id', 'game_number', 'created_at']) {
            expect(columns).toContain(column);
        }
        expect(url.searchParams.get('status')).toBe('eq.finished');
    });

    it('returns rows shaped like games, with a summary state', async () => {
        http.rows = [{
            id: 'g1', status: 'finished', home_user_id: 'me', away_user_id: 'them',
            winner_user_id: 'me', series_id: null, game_number: 1, created_at: '2026-01-01T00:00:00Z',
            score: { home: 5, away: 2 }, home_pitcher: 'Santana', away_pitcher: 'Halladay',
        }];

        const [game] = await getGameHistory();

        expect(game.id).toBe('g1');
        expect(game.state).toEqual({
            score: { home: 5, away: 2 },
            homeTeam: { pitcher: { name: 'Santana' } },
            awayTeam: { pitcher: { name: 'Halladay' } },
        });
        expect(game).not.toHaveProperty('home_pitcher');
        expect(game).not.toHaveProperty('score');
    });
});

describe('toHistoryGame', () => {
    it('leaves the teams out when the game never got a play state', () => {
        const game = toHistoryGame({ id: 'g1', score: null, home_pitcher: null, away_pitcher: null });

        expect(game.state.homeTeam).toBeUndefined();
        expect(game.state.awayTeam).toBeUndefined();
        expect(game.state.score).toBeUndefined();
    });
});
