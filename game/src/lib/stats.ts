import { supabase } from './supabase';
import { getUser } from './auth';
import type { GameRow } from '../types/game';

/**
 * The pitcher on the winning team who earns the save, or null when nobody
 * does. He finished the game, is not the winning pitcher, recorded at least
 * one out, and either came in with a lead of one to three runs or pitched
 * three innings (`ip` counts outs).
 *
 * The lead that matters is the one he inherited, which the final score does
 * not show: a closer who enters up five and gives up three has not saved
 * anything, and one who enters up one before his team adds four has. Game
 * states from before the server recorded `pitcherEntryLead` are judged by
 * the final margin, as they were when they were played.
 */
export function findSavePitcherId(gameState: any, winPitcherId: string | null): string | null {
    const homeWon = gameState.score.home > gameState.score.away;
    const winningTeam = homeWon ? gameState.homeTeam : gameState.awayTeam;
    const finalPitcherId: string = winningTeam.pitcher.cardId;
    if (finalPitcherId === winPitcherId) return null;
    const outsRecorded: number = winningTeam.pitcherStats?.[finalPitcherId]?.ip || 0;
    if (outsRecorded <= 0) return null;
    const entryLead: unknown = winningTeam.pitcherEntryLead;
    const protectedLead = typeof entryLead === 'number'
        ? entryLead >= 1 && entryLead <= 3
        : Math.abs(gameState.score.home - gameState.score.away) <= 3;
    return protectedLead || outsRecorded >= 9 ? finalPitcherId : null;
}

export async function saveGameStats(gameId: string, seriesId: string | null, gameState: any) {
    const user = await getUser();
    if (!user) return;

    // Determine which team is ours
    const myTeam = gameState.homeTeam.userId === user.id ? gameState.homeTeam : gameState.awayTeam;
    const won = gameState.winnerId === user.id;

    // Determine pitcher W/L/SV
    const homeWon = gameState.score.home > gameState.score.away;
    const wl = gameState.wlTracker || {};
    const winPitcherId = homeWon ? (wl.homeWP || gameState.homeTeam.pitcher.cardId) : (wl.awayWP || gameState.awayTeam.pitcher.cardId);
    const lossPitcherId = homeWon ? (wl.awayLP || gameState.awayTeam.pitcher.cardId) : (wl.homeLP || gameState.homeTeam.pitcher.cardId);
    const savePitcherId = findSavePitcherId(gameState, winPitcherId);
    // Determine if MY team's pitcher gets W/L/SV
    const myTeamIsHome = myTeam === gameState.homeTeam;
    const myTeamWon = (myTeamIsHome && homeWon) || (!myTeamIsHome && !homeWon);
    const myWinPitcher = myTeamWon ? winPitcherId : null;
    const myLossPitcher = !myTeamWon ? lossPitcherId : null;
    const mySavePitcher = myTeamWon ? savePitcherId : null;

    const rows: any[] = [];

    // Build display name with card metadata: "Name (Year Set #Num)"
    const cardDisplayName = (p: any) => {
        const parts = [p.name];
        const meta = [p.year, p.edition, p.cardNumber ? `#${p.cardNumber}` : ''].filter(Boolean);
        if (meta.length > 0) parts.push(`(${meta.join(' ')})`);
        return parts.join(' ');
    };

    // Resolve a cardId to its PlayerSlot across current + archived pools.
    // Critical for subbed-out players: a pinch-hit batter or subbed-out
    // pitcher is no longer in lineup/bench/bullpen — their full data lives
    // in archivedPlayers. Without this lookup, stats get saved with the
    // raw cardId as the name and career aggregation breaks.
    const findPlayer = (cardId: string): any => {
        return myTeam.lineup.find((p: any) => p.cardId === cardId)
            || myTeam.bench?.find((p: any) => p.cardId === cardId)
            || (myTeam.pitcher?.cardId === cardId ? myTeam.pitcher : null)
            || myTeam.bullpen?.find((p: any) => p.cardId === cardId)
            || myTeam.archivedPlayers?.[cardId]
            || null;
    };

    // Batter stats — iterate every cardId with a batterStats entry (covers
    // current lineup AND subbed-out hitters whose PAs happened earlier in
    // the game). Skip phantoms with no plate appearances.
    for (const [cardId, bs] of Object.entries(myTeam.batterStats || {})) {
        const b = bs as any;
        if (!b || !b.pa) continue;
        const player = findPlayer(cardId);
        if (!player) continue;
        rows.push({
            game_id: gameId, series_id: seriesId, user_id: user.id,
            card_id: cardId, card_name: cardDisplayName(player), card_type: 'hitter',
            pa: b.pa || 0, ab: b.ab || 0, h: b.h || 0, r: b.r || 0, rbi: b.rbi || 0,
            bb: b.bb || 0, ibb: b.ibb || 0, so: b.so || 0, hr: b.hr || 0,
            db: b.db || 0, tr: b.tr || 0, tb: b.tb || 0,
            sb: b.sb || 0, cs: b.cs || 0,
            gidp: b.gidp || 0, sh: b.sh || 0, sf: b.sf || 0,
            win: won,
        });
    }

    // Pitcher stats — only pitchers who faced at least 1 batter. Lookup
    // falls through to archivedPlayers so a starter pulled mid-game still
    // gets their real card name saved (not the raw cardId).
    for (const [cardId, ps] of Object.entries(myTeam.pitcherStats || {})) {
        const s = ps as any;
        if (!s.bf || s.bf === 0) continue; // skip pitchers who never entered the game
        const pitcher = findPlayer(cardId);
        const name = pitcher ? cardDisplayName(pitcher) : cardId;
        const pWin = cardId === myWinPitcher;
        const pLoss = cardId === myLossPitcher;
        const pSave = cardId === mySavePitcher;
        rows.push({
            game_id: gameId, series_id: seriesId, user_id: user.id,
            card_id: cardId, card_name: name, card_type: 'pitcher',
            ip: s.ip || 0, p_h: s.h || 0, p_r: s.r || 0, p_bb: s.bb || 0,
            p_ibb: s.ibb || 0, p_so: s.so || 0, p_hr: s.hr || 0, bf: s.bf || 0,
            win: pWin, loss: pLoss, save: pSave,
        });
    }

    if (rows.length > 0) {
        // Stats are immutable after game-over, so on conflict we just skip
        // rather than update. This dodges an RLS corner case where the
        // UPDATE path on `game_player_stats` could fail its USING check
        // during rejoin-after-finish, and more importantly matches the
        // actual semantic — a repeat save (both players online, one
        // reconnects post-game, user navigates back from the lobby, the
        // useEffect fires twice, etc.) has identical rows, so ignoring
        // the conflict is the correct outcome.
        const { error } = await supabase
            .from('game_player_stats')
            .upsert(rows, { onConflict: 'game_id,user_id,card_id', ignoreDuplicates: true });
        if (error) throw error;
    }
}

/**
 * What the history list reads from a finished game. `state` is the whole
 * game (both rosters, every stat line, the full log), so instead of the
 * column itself the query pulls the final score and the two pitchers of
 * record out of it; the box score / log view loads the full row on demand.
 */
const HISTORY_COLUMNS = [
    'id', 'status', 'mode',
    'home_user_id', 'away_user_id', 'home_username', 'away_username',
    'home_lineup_name', 'away_lineup_name',
    'winner_user_id', 'series_id', 'game_number', 'created_at', 'updated_at',
    'score:state->score',
    'home_pitcher:state->homeTeam->pitcher->>name',
    'away_pitcher:state->awayTeam->pitcher->>name',
].join(',');

/** Rebuild the slice of `state` that list code reads from a history row. */
export function toHistoryGame(row: any): GameRow {
    const { score, home_pitcher, away_pitcher, ...columns } = row;
    return {
        ...columns,
        state: {
            score: score ?? undefined,
            homeTeam: home_pitcher ? { pitcher: { name: home_pitcher } } : undefined,
            awayTeam: away_pitcher ? { pitcher: { name: away_pitcher } } : undefined,
        },
    } as GameRow;
}

/**
 * Finished games for the current user, newest first. Each row's `state` is
 * a summary (see HISTORY_COLUMNS): score plus each side's final pitcher.
 * Use getGame(id) for the complete state.
 */
export async function getGameHistory(): Promise<GameRow[]> {
    const user = await getUser();
    if (!user) return [];

    const { data, error } = await supabase
        .from('games')
        .select(HISTORY_COLUMNS)
        .or(`home_user_id.eq.${user.id},away_user_id.eq.${user.id}`)
        .eq('status', 'finished')
        .order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(toHistoryGame);
}

/** The two locked lineups a game was played with, as its play state carries them. */
export interface GameLineups {
    homeLineup: any;
    awayLineup: any;
}

/**
 * The lineups of the given games, by game id. History rows leave them out
 * (see HISTORY_COLUMNS: they hold every card's full data), but a series
 * card projects the starters of the games still to come from them, so an
 * undecided series needs one game's worth.
 */
export async function getGameLineups(gameIds: string[]): Promise<Record<string, GameLineups>> {
    if (gameIds.length === 0) return {};
    const { data, error } = await supabase
        .from('games')
        .select('id,home_lineup:state->homeLineup,away_lineup:state->awayLineup')
        .in('id', gameIds);
    if (error) throw error;
    const lineups: Record<string, GameLineups> = {};
    for (const row of (data || []) as any[]) {
        lineups[row.id] = { homeLineup: row.home_lineup ?? null, awayLineup: row.away_lineup ?? null };
    }
    return lineups;
}

/** Rows asked for per request when reading a whole result set (see fetchAllRows). */
const STATS_PAGE_SIZE = 1000;

/**
 * Every row of a query, read a page at a time. The API caps a response
 * (1000 rows unless the project says otherwise) and gives no sign when it
 * cuts one short, and a player collects about a dozen stat rows per game,
 * so a single request would quietly total up only part of a long career.
 *
 * `fetchPage` must apply the same filters and a total order on every call,
 * so the pages do not overlap, and ask for the exact count: reading stops
 * when that many rows are in, whatever size the pages turn out to be.
 */
async function fetchAllRows(
    fetchPage: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any; count: number | null }>,
): Promise<any[]> {
    const rows: any[] = [];
    for (;;) {
        const { data, error, count } = await fetchPage(rows.length, rows.length + STATS_PAGE_SIZE - 1);
        if (error) throw error;
        const page = data || [];
        rows.push(...page);
        const complete = count != null ? rows.length >= count : page.length < STATS_PAGE_SIZE;
        if (complete || page.length === 0) return rows;
    }
}

// Get career batting stats aggregated by card
export async function getCareerBattingStats() {
    const user = await getUser();
    if (!user) return [];

    const data = await fetchAllRows((from, to) => supabase
        .from('game_player_stats')
        .select('card_id, card_name, pa, ab, h, r, rbi, bb, ibb, so, hr, db, tr, tb, sb, cs, gidp, sh, sf, win', { count: 'exact' })
        .eq('user_id', user.id)
        .eq('card_type', 'hitter')
        .order('id')
        .range(from, to));

    // Aggregate by card_id
    const map = new Map<string, any>();
    for (const row of data) {
        if (!map.has(row.card_id)) {
            map.set(row.card_id, { card_id: row.card_id, card_name: row.card_name, games: 0, pa: 0, ab: 0, h: 0, r: 0, rbi: 0, bb: 0, ibb: 0, so: 0, hr: 0, db: 0, tr: 0, tb: 0, sb: 0, cs: 0, gidp: 0, sh: 0, sf: 0, wins: 0 });
        }
        const agg = map.get(row.card_id)!;
        agg.games++; agg.pa += (row.pa || 0); agg.ab += row.ab; agg.h += row.h; agg.r += row.r; agg.rbi += row.rbi;
        agg.bb += row.bb; agg.ibb += (row.ibb || 0); agg.so += row.so; agg.hr += row.hr;
        agg.db += (row.db || 0); agg.tr += (row.tr || 0); agg.tb += (row.tb || 0);
        agg.sb += row.sb; agg.cs += row.cs;
        agg.gidp += (row.gidp || 0); agg.sh += (row.sh || 0); agg.sf += (row.sf || 0);
        if (row.win) agg.wins++;
    }
    return Array.from(map.values());
}

/**
 * The number a career pitching row sorts by for a column. ERA and WHIP are
 * derived — the aggregate has no such fields — and a pitcher who has not
 * recorded an out has neither, which is reported as null.
 */
export function pitchingSortValue(row: any, key: string): number | null {
    if (key === 'era') return row.ip > 0 ? (row.r * 9) / (row.ip / 3) : null;
    if (key === 'whip') return row.ip > 0 ? ((row.h || 0) + (row.bb || 0)) / (row.ip / 3) : null;
    return row[key] ?? 0;
}

/**
 * Order two career pitching rows by a column. Rows with no value for the
 * column (see pitchingSortValue) go last in either direction, so a pitcher
 * with no innings never tops the ERA or WHIP list. Ties fall back to card id
 * to keep the order stable.
 */
export function comparePitchingRows(a: any, b: any, key: string, dir: 'asc' | 'desc'): number {
    const av = pitchingSortValue(a, key);
    const bv = pitchingSortValue(b, key);
    if (av === null || bv === null) {
        if (av !== bv) return av === null ? 1 : -1;
    } else {
        const primary = dir === 'desc' ? bv - av : av - bv;
        if (primary !== 0) return primary;
    }
    return (a.card_id || '').localeCompare(b.card_id || '');
}

// Get career pitching stats aggregated by card
export async function getCareerPitchingStats() {
    const user = await getUser();
    if (!user) return [];

    const data = await fetchAllRows((from, to) => supabase
        .from('game_player_stats')
        .select('card_id, card_name, ip, p_h, p_r, p_bb, p_ibb, p_so, p_hr, bf, win, loss, save', { count: 'exact' })
        .eq('user_id', user.id)
        .eq('card_type', 'pitcher')
        .order('id')
        .range(from, to));

    const map = new Map<string, any>();
    for (const row of data) {
        // Skip phantom rows: pitcher never faced a batter (BF=0). Old games saved
        // before the bf-filter could insert these, polluting W/L for unused starters.
        if (!row.bf || row.bf === 0) continue;
        if (!map.has(row.card_id)) {
            map.set(row.card_id, { card_id: row.card_id, card_name: row.card_name, games: 0, ip: 0, h: 0, r: 0, bb: 0, ibb: 0, so: 0, hr: 0, bf: 0, wins: 0, losses: 0, saves: 0 });
        }
        const agg = map.get(row.card_id)!;
        agg.games++; agg.ip += row.ip; agg.h += row.p_h; agg.r += row.p_r;
        agg.bb += row.p_bb; agg.ibb += row.p_ibb; agg.so += row.p_so; agg.hr += row.p_hr;
        agg.bf += row.bf;
        if (row.win) agg.wins++;
        if (row.loss) agg.losses++;
        if (row.save) agg.saves++;
    }
    return Array.from(map.values());
}
