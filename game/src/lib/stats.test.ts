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

import { getGameHistory, toHistoryGame, comparePitchingRows, pitchingSortValue } from './stats';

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

describe('career pitching sort', () => {
    // ip is in outs. WHIP = (h + bb) / innings.
    const ace = { card_id: 'ace', ip: 27, r: 2, h: 5, bb: 1, wins: 3 };      // ERA 2.00, WHIP 0.67
    const mid = { card_id: 'mid', ip: 18, r: 4, h: 8, bb: 4, wins: 1 };      // ERA 6.00, WHIP 2.00
    const wild = { card_id: 'wild', ip: 9, r: 1, h: 2, bb: 7, wins: 0 };     // ERA 3.00, WHIP 3.00
    const noOuts = { card_id: 'noouts', ip: 0, r: 3, h: 2, bb: 1, wins: 0 }; // neither
    const rows = [mid, noOuts, wild, ace];
    const order = (key: string, dir: 'asc' | 'desc') =>
        [...rows].sort((a, b) => comparePitchingRows(a, b, key, dir)).map(r => r.card_id);

    it('derives WHIP, which the aggregate rows do not carry', () => {
        expect(pitchingSortValue(mid, 'whip')).toBeCloseTo(2);
        expect(pitchingSortValue(wild, 'whip')).toBeCloseTo(3);
        expect(pitchingSortValue(noOuts, 'whip')).toBeNull();
    });

    it('sorts by WHIP in both directions', () => {
        expect(order('whip', 'asc')).toEqual(['ace', 'mid', 'wild', 'noouts']);
        expect(order('whip', 'desc')).toEqual(['wild', 'mid', 'ace', 'noouts']);
    });

    it('sorts by ERA and keeps pitchers without an out at the bottom either way', () => {
        expect(order('era', 'asc')).toEqual(['ace', 'wild', 'mid', 'noouts']);
        expect(order('era', 'desc')).toEqual(['mid', 'wild', 'ace', 'noouts']);
    });

    it('sorts plain columns and breaks ties by card id', () => {
        expect(order('wins', 'desc')).toEqual(['ace', 'mid', 'noouts', 'wild']);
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
