import type { SeriesRow } from '../../types/game';
import { getSeries, getSeriesGames } from './db';
import {
    syncSeriesStarterOffsetFromGames,
    syncSeriesRelieverHistoryFromGames,
    syncSeriesWinsFromGames,
} from './sync';
import type { SeriesSnapshot } from './sync';

/**
 * Run every series-level aggregation sync against a single series and
 * return the latest series row.
 *
 * Callers:
 *  - On game-over: updates the scoreboard's win count + ensures reliever
 *    history and starter offset are in Supabase for the UI to consume.
 *  - Right before ensureNextSeriesGame in the auto-advance flow: guarantees
 *    the next game's server-side init sees fully-synced aggregates. Before
 *    this, each sync fired fire-and-forget and a 2-second countdown could
 *    race ahead of the commits — the server has derivation fallbacks to
 *    compensate, but calling finalize first avoids triggering them.
 *
 * All three syncs are idempotent, so this function is safe to call
 * multiple times (e.g. on game-over AND before advance).
 *
 * The series' games carry every game's full play state, so they are read
 * once here and shared by the three syncs rather than fetched by each.
 *
 * Sequence matters only weakly: starter_offset comes from game 1's state
 * (not the just-finished game), reliever_history scans every finished
 * game, and wins scans every finished game with winner_user_id set.
 * Running sequentially keeps error handling simple — any failure bubbles
 * up immediately.
 */
export async function finalizeSeriesGame(seriesId: string): Promise<SeriesRow> {
    const [games, series] = await Promise.all([getSeriesGames(seriesId), getSeries(seriesId)]);
    const snapshot: SeriesSnapshot = { games, series };
    const starter = await syncSeriesStarterOffsetFromGames(seriesId, snapshot);
    const relievers = await syncSeriesRelieverHistoryFromGames(seriesId, snapshot);
    const withWins = await syncSeriesWinsFromGames(seriesId, snapshot);
    return { ...withWins, ...starter, ...relievers };
}
