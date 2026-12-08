import { supabase } from './supabase';
import { getUsername, getUser } from './auth';
import type { GameMode, GameRow, PlayerRole } from '../types/game';
import type { RealtimeChannel } from '@supabase/supabase-js';

/**
 * WebSocket endpoint of the game server (server/index.js). Defaults to the
 * production deployment; set VITE_WS_URL (e.g. ws://localhost:3001 in
 * game/.env.local) to play against a locally running server.
 */
export const GAME_SERVER_URL: string = import.meta.env.VITE_WS_URL
    || 'wss://showdownsim-production.up.railway.app';

export async function createGame(password?: string, mode: GameMode = 'lineup'): Promise<GameRow> {
    const user = await getUser();
    if (!user) throw new Error('Not logged in');

    const insert: any = {
        home_user_id: user.id,
        home_username: getUsername(user),
        status: 'waiting',
        mode,
    };
    if (password) insert.password = password;

    const { data, error } = await supabase
        .from('games')
        .insert(insert)
        .select()
        .single();
    if (error) throw error;
    return data;
}

export async function getOpenGames(): Promise<GameRow[]> {
    const user = await getUser();
    if (!user) throw new Error('Not logged in');

    const { data, error } = await supabase
        .from('games')
        .select('*')
        .eq('status', 'waiting')
        .neq('home_user_id', user.id)
        .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
}

export async function getMyGames(): Promise<GameRow[]> {
    const user = await getUser();
    if (!user) throw new Error('Not logged in');

    // Games I can act on: my own open game still waiting for an opponent
    // (getOpenGames hides it from me, so without it here a reload would
    // leave it joinable by others but unreachable and uncancellable by its
    // creator), plus lineup-select / drafting / setting-lineup / in-progress.
    const { data: active, error: e1 } = await supabase
        .from('games')
        .select('*')
        .or(`home_user_id.eq.${user.id},away_user_id.eq.${user.id}`)
        .in('status', ['waiting', 'lineup_select', 'drafting', 'setting_lineup', 'in_progress'])
        .order('updated_at', { ascending: false });
    if (e1) throw e1;

    // Finished SERIES games that are still "awaiting-next" — the series
    // isn't decided yet and no later game_number exists. These render in
    // My Games as a Ready-Up entry so both players can meet back up and
    // toggle ready for the next series game after exiting the end-screen.
    //
    // Every finished series game I have ever played matches this query, and
    // each row's `state` holds the whole game (lineups, stats, log), so the
    // scan reads three small columns and the full rows are fetched only for
    // the few games that turn out to be awaiting a next game.
    const { data: finished, error: e2 } = await supabase
        .from('games')
        .select('id, series_id, game_number')
        .or(`home_user_id.eq.${user.id},away_user_id.eq.${user.id}`)
        .eq('status', 'finished')
        .not('series_id', 'is', null);
    if (e2) throw e2;

    // Load each series's status (so we can skip decided series)
    const seriesIds = Array.from(new Set((finished || []).map(f => f.series_id).filter(Boolean) as string[]));
    const decidedSeries = new Set<string>();
    if (seriesIds.length > 0) {
        const { data: rows } = await supabase.from('series').select('id,status').in('id', seriesIds);
        for (const r of (rows || []) as Array<{ id: string; status: string }>) {
            if (r.status === 'finished') decidedSeries.add(r.id);
        }
    }

    const awaitingIds = pickAwaitingNextGameIds(finished || [], active || [], decidedSeries);
    let awaitingNext: GameRow[] = [];
    if (awaitingIds.length > 0) {
        const { data: rows, error: e3 } = await supabase
            .from('games')
            .select('*')
            .in('id', awaitingIds);
        if (e3) throw e3;
        awaitingNext = rows || [];
    }

    return [...(active || []), ...awaitingNext];
}

/**
 * Every finished game of the given series, in game order: the FINAL rows of
 * the lobby's series cards. getMyGames keeps only the latest finished game
 * of an undecided series (the one awaiting the next game), so without these
 * a card reading 1-1 would list no trace of games 1 and 2. A series has at
 * most best_of - 1 finished games while it is still in My Games.
 */
export async function getFinishedSeriesGames(seriesIds: string[]): Promise<GameRow[]> {
    if (seriesIds.length === 0) return [];
    const { data, error } = await supabase
        .from('games')
        .select('*')
        .in('series_id', seriesIds)
        .eq('status', 'finished')
        .order('game_number', { ascending: true });
    if (error) throw error;
    return data || [];
}

/**
 * Of a player's finished series games, the ids of those still waiting for
 * the series' next game: the series is undecided and the game is the latest
 * one in it (no active or later finished game exists).
 */
export function pickAwaitingNextGameIds(
    finished: Array<{ id: string; series_id: string | null; game_number: number | null }>,
    active: Array<{ series_id: string | null; game_number: number | null }>,
    decidedSeries: Set<string>,
): string[] {
    const latestInSeries = new Map<string, number>();
    for (const g of [...active, ...finished]) {
        if (!g.series_id) continue;
        latestInSeries.set(g.series_id, Math.max(latestInSeries.get(g.series_id) ?? 0, g.game_number || 0));
    }
    return finished
        .filter(f => !!f.series_id
            && !decidedSeries.has(f.series_id)
            && (f.game_number || 0) === latestInSeries.get(f.series_id))
        .map(f => f.id);
}

export async function joinGame(gameId: string): Promise<GameRow> {
    const user = await getUser();
    if (!user) throw new Error('Not logged in');

    // Update first
    const { error: updateError } = await supabase
        .from('games')
        .update({
            away_user_id: user.id,
            away_username: getUsername(user),
            status: 'lineup_select',
        })
        .eq('id', gameId)
        .eq('status', 'waiting');
    if (updateError) throw updateError;

    // Then fetch (now the user is a participant, so RLS allows it)
    const { data, error } = await supabase
        .from('games')
        .select('*')
        .eq('id', gameId)
        .single();
    // Row not found (PGRST116) means the game was deleted between our
    // render and the join click. Surface a clean message so the caller
    // can replace their stale lobby row instead of showing raw SQL errors.
    if (error?.code === 'PGRST116' || !data) {
        throw new Error('That game is no longer available.');
    }
    if (error) throw error;
    // The update reports no error when it changed nothing: someone else took
    // the seat first, or row-level security filtered the write out. The row
    // read back is the evidence. Without us in the away seat we have not
    // joined, and the caller must not open the lineup screen for it.
    if (data.away_user_id !== user.id) {
        throw new Error(data.status === 'waiting'
            ? 'Could not join that game. Please try again.'
            : 'That game is no longer available.');
    }

    // Mirror the opponent onto the series row when joining a series game.
    // ensureNextSeriesGame reads series.away_user_id to know who's playing
    // game 2+; without this write the series stays half-populated and
    // advancing throws "both players must be present". Best-effort — a
    // failure here doesn't block the join.
    if (data.series_id) {
        try {
            await supabase
                .from('series')
                .update({ away_user_id: user.id, away_username: getUsername(user) })
                .eq('id', data.series_id)
                .is('away_user_id', null);
        } catch { /* non-fatal */ }
    }

    return data;
}

/**
 * Mark a player ready for a draft-mode game. No lineup data is involved —
 * the draft will populate it. Once both home_ready and away_ready are true
 * the lobby routes both players to the draft page.
 */
export async function markReadyForDraft(gameId: string, role: PlayerRole): Promise<void> {
    const update = role === 'home'
        ? { home_ready: true }
        : { away_ready: true };
    // .select() returns the rows the update changed. A write that matched
    // nothing (the game was cancelled, or row-level security filtered it
    // out) is not an error, and would otherwise leave this player waiting
    // on a ready flag that was never set.
    const { data, error } = await supabase.from('games').update(update).eq('id', gameId).select('id');
    if (error) throw error;
    if (!data || data.length === 0) {
        throw new Error('Could not ready up: that game is no longer available.');
    }
}

export async function selectLineup(gameId: string, role: PlayerRole, lineupId: string, lineupName: string, lineupData: any): Promise<void> {
    // Both players store their lineup snapshot in the one shared `state`
    // JSON, so each write is a read-modify-write that the other player's
    // write can land in the middle of — and a plain UPDATE would then put
    // back a `state` without their lineup, with no error to retry on.
    //
    // The other player's write always flips their ready flag, exactly once
    // per game. Making our UPDATE conditional on that flag still holding the
    // value we read turns it into a compare-and-swap: if they got in first,
    // our update matches no row, and we merge again from a fresh read.
    const otherReadyColumn = role === 'home' ? 'away_ready' : 'home_ready';
    let lastError: { message?: string } | null = null;

    for (let attempt = 0; attempt < 5; attempt++) {
        const { data: current, error: readError } = await supabase
            .from('games')
            .select('state, home_ready, away_ready')
            .eq('id', gameId)
            .maybeSingle();
        if (readError) {
            lastError = readError;
            await new Promise(r => setTimeout(r, 500));
            continue;
        }
        if (!current) throw new Error('That game is no longer available.');

        const existingState = (typeof current.state === 'object' && current.state !== null) ? current.state : {};
        const newState = {
            ...existingState,
            [`${role}Lineup`]: lineupData,
        };

        const update = role === 'home'
            ? { home_lineup_id: lineupId, home_lineup_name: lineupName, home_ready: true, state: newState }
            : { away_lineup_id: lineupId, away_lineup_name: lineupName, away_ready: true, state: newState };

        const otherReady: boolean | null = current[otherReadyColumn] ?? null;
        const pending = supabase.from('games').update(update).eq('id', gameId);
        const { data: written, error } = await (otherReady === null
            ? pending.is(otherReadyColumn, null)
            : pending.eq(otherReadyColumn, otherReady)
        ).select('id');

        if (!error && written && written.length > 0) return;
        lastError = error;
        // A clean miss means the other player's write just landed, so the
        // next read already has it. Only back off after a real error.
        if (error) await new Promise(r => setTimeout(r, 500));
    }
    throw new Error(lastError?.message
        ? `Failed to save lineup: ${lastError.message}`
        : 'Failed to save lineup after retries');
}

export async function deleteGame(gameId: string): Promise<void> {
    // Capture series_id before deleting so we can clean up a now-orphaned
    // series row (the dangling-series case: solo lobby, game 1 cancelled).
    const { data: row } = await supabase
        .from('games')
        .select('series_id')
        .eq('id', gameId)
        .maybeSingle();

    // .select() makes the delete return the rows it removed. A delete that
    // row-level security filters out is not an error — it removes nothing
    // and reports success — so the returned rows are the only evidence that
    // it happened. A row that was already gone before we started is fine.
    const { data: deleted, error } = await supabase
        .from('games')
        .delete()
        .eq('id', gameId)
        .select('id');
    if (error) throw error;
    if (row && (!deleted || deleted.length === 0)) {
        throw new Error('This game could not be deleted: you do not have permission to delete it.');
    }

    const seriesId = row?.series_id;
    if (!seriesId) return;

    // Only delete the series if no sibling games remain. RLS further limits
    // this to the creator's still-waiting series, so mid-series or finished
    // series are naturally left alone.
    const { count } = await supabase
        .from('games')
        .select('id', { count: 'exact', head: true })
        .eq('series_id', seriesId);
    if ((count ?? 0) === 0) {
        await supabase.from('series').delete().eq('id', seriesId);
    }
}

export async function getGame(gameId: string): Promise<GameRow> {
    const { data, error } = await supabase
        .from('games')
        .select('*')
        .eq('id', gameId)
        .single();
    if (error?.code === 'PGRST116' || (!error && !data)) {
        throw new Error('This game no longer exists.');
    }
    if (error) throw error;
    return data;
}

export function getMyRole(game: GameRow, userId: string): PlayerRole | null {
    if (game.home_user_id === userId) return 'home';
    if (game.away_user_id === userId) return 'away';
    return null;
}

export function subscribeToGame(
    gameId: string,
    onUpdate: (game: GameRow) => void,
    onDelete?: () => void,
): RealtimeChannel {
    const channel = supabase.channel(`game-${gameId}`);
    channel.on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'games',
        filter: `id=eq.${gameId}`,
    }, (payload) => {
        onUpdate(payload.new as GameRow);
    });
    if (onDelete) {
        channel.on('postgres_changes', {
            event: 'DELETE',
            schema: 'public',
            table: 'games',
            filter: `id=eq.${gameId}`,
        }, (payload) => {
            // Realtime cannot be relied on to apply a row filter to DELETE
            // events, so check the id the event carries (the old record
            // always has the primary key). Otherwise a game deleted by
            // anyone, anywhere, could be taken for this one.
            if ((payload.old as { id?: string } | null)?.id !== gameId) return;
            onDelete();
        });
    }
    return channel.subscribe();
}

/** Fires `callback` on any change to the games table. Consumers should refetch
 *  their own filtered view (e.g. getMyGames) rather than inspect the payload —
 *  deletes keep the list fresh even when a different client removed the row. */
export function subscribeToMyGames(callback: () => void): RealtimeChannel {
    return supabase
        .channel('my-games')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'games' }, () => {
            callback();
        })
        .subscribe();
}

export function subscribeToLobby(callback: (games: GameRow[]) => void): RealtimeChannel {
    // A refetch that fails keeps the list the caller already has; the next
    // change event tries again.
    const refetch = () => { getOpenGames().then(callback).catch(() => { /* transient */ }); };

    // Initial fetch + subscribe to changes
    refetch();

    return supabase
        .channel('lobby')
        // Scope the trigger to rows where status=waiting so other chatty
        // mid-game writes don't refetch the entire lobby on every action.
        // That also means a game leaving the list is not reliably
        // announced: once joined it no longer matches, and a delete event
        // carries no status to match. Callers that show the list re-read
        // it on a timer as well (see LobbyPage).
        .on('postgres_changes', {
            event: '*',
            schema: 'public',
            table: 'games',
            filter: 'status=eq.waiting',
        }, refetch)
        .subscribe();
}

