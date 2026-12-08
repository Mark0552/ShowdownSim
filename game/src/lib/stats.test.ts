import { describe, it, expect, vi, beforeEach } from 'vitest';

// The real Supabase client pointed at a stub fetch, so the tests see the
// exact request PostgREST would receive.
const http = vi.hoisted(() => ({
    requests: [] as string[],
    /** Parsed JSON bodies of the requests that had one (inserts / upserts). */
    bodies: [] as any[],
    rows: [] as any[],
    /** When set, answers each request from its URL instead of with `rows`. */
    respond: null as ((url: URL) => { rows: any[]; contentRange: string }) | null,
}));

vi.mock('./supabase', async () => {
    const { createClient } = await import('@supabase/supabase-js');
    const fetchStub = async (input: any, init?: { body?: unknown }) => {
        const url = String(typeof input === 'string' ? input : input.url ?? input);
        http.requests.push(url);
        if (typeof init?.body === 'string') http.bodies.push(JSON.parse(init.body));
        const answer = http.respond?.(new URL(url));
        return new Response(JSON.stringify(answer ? answer.rows : http.rows), {
            status: 200,
            headers: {
                'Content-Type': 'application/json',
                ...(answer ? { 'Content-Range': answer.contentRange } : {}),
            },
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

import {
    getGameHistory, getGameLineups, toHistoryGame, comparePitchingRows, pitchingSortValue, findSavePitcherId,
    getCareerBattingStats, getCareerPitchingStats, saveGameStats,
} from './stats';

beforeEach(() => {
    http.requests = [];
    http.bodies = [];
    http.rows = [];
    http.respond = null;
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

describe('getGameLineups', () => {
    it('asks only for the two lineups out of the named games\' state', async () => {
        http.rows = [{ id: 'g2', home_lineup: { slots: ['h'] }, away_lineup: null }];

        const lineups = await getGameLineups(['g2', 'g5']);

        expect(http.requests).toHaveLength(1);
        const url = new URL(http.requests[0]);
        expect(url.searchParams.get('select')!.split(',')).toEqual([
            'id', 'home_lineup:state->homeLineup', 'away_lineup:state->awayLineup',
        ]);
        expect(url.searchParams.get('id')).toBe('in.(g2,g5)');
        expect(lineups).toEqual({ g2: { homeLineup: { slots: ['h'] }, awayLineup: null } });
    });

    it('asks nothing for no games', async () => {
        expect(await getGameLineups([])).toEqual({});
        expect(http.requests).toHaveLength(0);
    });
});

describe('career totals', () => {
    /** Answer like PostgREST over a table of `all` rows, never more than `cap` rows at a time. */
    const serveCapped = (all: any[], cap = 1000) => {
        http.respond = (url) => {
            const offset = Number(url.searchParams.get('offset') ?? 0);
            const limit = Math.min(Number(url.searchParams.get('limit') ?? cap), cap);
            const rows = all.slice(offset, offset + limit);
            return { rows, contentRange: `${offset}-${offset + rows.length - 1}/${all.length}` };
        };
    };

    it('adds up every batting row of a career longer than one response', async () => {
        // 2,300 game rows for one card: three requests' worth.
        serveCapped(Array.from({ length: 2300 }, () => ({
            card_id: 'c1', card_name: 'Slugger', pa: 4, ab: 4, h: 1, r: 0, rbi: 0, bb: 0, so: 1, hr: 0, sb: 0, cs: 0, win: true,
        })));

        const [slugger] = await getCareerBattingStats();

        expect(slugger).toMatchObject({ card_id: 'c1', games: 2300, ab: 9200, h: 2300, wins: 2300 });
        expect(http.requests).toHaveLength(3);
        const offsets = http.requests.map(r => new URL(r).searchParams.get('offset') ?? '0');
        expect(offsets).toEqual(['0', '1000', '2000']);
        // Pages only line up when every request sorts the same way.
        for (const request of http.requests) {
            expect(new URL(request).searchParams.get('order')).toBe('id.asc');
        }
    });

    it('adds up every pitching row of a career longer than one response', async () => {
        serveCapped(Array.from({ length: 1000 }, () => ({
            card_id: 'p1', card_name: 'Ace', ip: 21, p_h: 5, p_r: 2, p_bb: 1, p_ibb: 0, p_so: 7, p_hr: 0, bf: 26, win: true, loss: false, save: false,
        })).concat([{
            card_id: 'p1', card_name: 'Ace', ip: 27, p_h: 3, p_r: 0, p_bb: 0, p_ibb: 0, p_so: 9, p_hr: 0, bf: 30, win: false, loss: true, save: false,
        }]));

        const [ace] = await getCareerPitchingStats();

        expect(ace).toMatchObject({ card_id: 'p1', games: 1001, ip: 21027, wins: 1000, losses: 1 });
    });

    it('keeps reading when the project caps a response below the page it asked for', async () => {
        serveCapped(Array.from({ length: 950 }, () => ({
            card_id: 'c1', card_name: 'Slugger', pa: 4, ab: 4, h: 2, r: 0, rbi: 0, bb: 0, so: 0, hr: 0, sb: 0, cs: 0, win: false,
        })), 400);

        const [slugger] = await getCareerBattingStats();

        expect(slugger).toMatchObject({ games: 950, h: 1900 });
        expect(http.requests.map(r => new URL(r).searchParams.get('offset') ?? '0')).toEqual(['0', '400', '800']);
    });

    it('makes a single request for a short career', async () => {
        http.rows = [{ card_id: 'c1', card_name: 'Rookie', pa: 4, ab: 3, h: 2, r: 1, rbi: 1, bb: 1, so: 0, hr: 0, sb: 0, cs: 0, win: false }];

        const [rookie] = await getCareerBattingStats();

        expect(rookie).toMatchObject({ games: 1, ab: 3, h: 2, bb: 1, wins: 0 });
        expect(http.requests).toHaveLength(1);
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

describe('findSavePitcherId', () => {
    /** Home wins `home`-`away`; its last pitcher is 'closer', with `outs` outs. */
    const finished = (
        { home, away, outs, entryLead }: { home: number; away: number; outs: number; entryLead?: number },
    ) => ({
        score: { home, away },
        homeTeam: {
            pitcher: { cardId: 'closer' },
            pitcherStats: { starter: { ip: 27 - outs }, closer: { ip: outs } },
            ...(entryLead === undefined ? {} : { pitcherEntryLead: entryLead }),
        },
        awayTeam: { pitcher: { cardId: 'their-ace' }, pitcherStats: { 'their-ace': { ip: 24 } } },
    });

    it('credits a reliever who came in with a lead of one to three runs', () => {
        expect(findSavePitcherId(finished({ home: 4, away: 3, outs: 3, entryLead: 1 }), 'starter')).toBe('closer');
        expect(findSavePitcherId(finished({ home: 5, away: 2, outs: 3, entryLead: 3 }), 'starter')).toBe('closer');
    });

    it('goes by the lead he inherited, not the final margin', () => {
        // Entered up one; his team then pulled away.
        expect(findSavePitcherId(finished({ home: 9, away: 3, outs: 6, entryLead: 1 }), 'starter')).toBe('closer');
        // Entered up five and let it get close.
        expect(findSavePitcherId(finished({ home: 6, away: 4, outs: 3, entryLead: 5 }), 'starter')).toBeNull();
    });

    it('gives no save for entering tied or behind', () => {
        expect(findSavePitcherId(finished({ home: 4, away: 3, outs: 3, entryLead: 0 }), 'starter')).toBeNull();
        expect(findSavePitcherId(finished({ home: 4, away: 3, outs: 6, entryLead: -2 }), 'starter')).toBeNull();
    });

    it('credits three innings of relief whatever the lead was', () => {
        expect(findSavePitcherId(finished({ home: 12, away: 2, outs: 9, entryLead: 8 }), 'starter')).toBe('closer');
        expect(findSavePitcherId(finished({ home: 12, away: 2, outs: 8, entryLead: 8 }), 'starter')).toBeNull();
    });

    it('needs at least one out', () => {
        expect(findSavePitcherId(finished({ home: 4, away: 3, outs: 0, entryLead: 1 }), 'starter')).toBeNull();
    });

    it('never goes to the winning pitcher', () => {
        expect(findSavePitcherId(finished({ home: 4, away: 3, outs: 3, entryLead: 1 }), 'closer')).toBeNull();
    });

    it('looks at the road team when it won', () => {
        const state = {
            score: { home: 1, away: 3 },
            homeTeam: { pitcher: { cardId: 'home-arm' }, pitcherStats: { 'home-arm': { ip: 27 } }, pitcherEntryLead: 0 },
            awayTeam: {
                pitcher: { cardId: 'road-closer' },
                pitcherStats: { 'road-starter': { ip: 24 }, 'road-closer': { ip: 3 } },
                pitcherEntryLead: 2,
            },
        };
        expect(findSavePitcherId(state, 'road-starter')).toBe('road-closer');
    });

    it('falls back to the final margin for a game saved without the entry lead', () => {
        expect(findSavePitcherId(finished({ home: 5, away: 3, outs: 3 }), 'starter')).toBe('closer');
        expect(findSavePitcherId(finished({ home: 9, away: 3, outs: 3 }), 'starter')).toBeNull();
        expect(findSavePitcherId(finished({ home: 9, away: 3, outs: 9 }), 'starter')).toBe('closer');
    });
});

describe('saveGameStats pitching decisions', () => {
    it('charges the loss to the pitcher the server\'s tracker names, even after he left the game', async () => {
        // My starter put the go-ahead run on base and was pulled; the
        // reliever on the mound let it score. The run, and so the loss, is
        // the starter's (server/engine/stats.js updateWLTracker).
        const pitcherLine = { ip: 9, bf: 12, h: 3, r: 2, bb: 1, so: 2 };
        const state = {
            score: { home: 2, away: 3 },
            winnerId: 'them',
            wlTracker: { homeWP: null, awayWP: 'their-ace', homeLP: 'my-starter', awayLP: null },
            homeTeam: {
                userId: 'me',
                lineup: [],
                pitcher: { cardId: 'my-reliever', name: 'Reliever' },
                bullpen: [],
                archivedPlayers: { 'my-starter': { cardId: 'my-starter', name: 'Starter' } },
                batterStats: {},
                pitcherStats: { 'my-starter': pitcherLine, 'my-reliever': { ...pitcherLine, ip: 6, r: 1 } },
            },
            awayTeam: {
                userId: 'them',
                lineup: [],
                pitcher: { cardId: 'their-ace', name: 'Ace' },
                batterStats: {},
                pitcherStats: { 'their-ace': { ...pitcherLine, ip: 27 } },
            },
        };

        await saveGameStats('g1', null, state);

        const rows: any[] = http.bodies.flat();
        const decision = (id: string) => rows.find(r => r.card_id === id);
        expect(decision('my-starter')).toMatchObject({ loss: true, win: false });
        expect(decision('my-reliever')).toMatchObject({ loss: false, win: false });
    });
});
