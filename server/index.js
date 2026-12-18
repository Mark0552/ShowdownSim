/**
 * MLB Showdown Game Server
 *
 * Express + WebSocket server that:
 * - Manages game rooms (create, join, start)
 * - Runs the game engine server-side (dice rolls happen here)
 * - Validates whose turn it is
 * - Pushes state to both players via WebSocket
 * - Persists game state to Supabase
 *
 * WebSocket protocol (JSON text frames)
 *   client -> server
 *     join_game { gameId, userId, role, lineupData? }  first message on a socket
 *     action    { action: { type, ... } }              a game or draft action
 *     ping                                             answered with pong
 *   server -> client
 *     joined, waiting                  the join was accepted; no game yet
 *     game_state { state, turn, runnerMovements? }
 *                                      runnerMovements is sent with every
 *                                      state an action produced and is the
 *                                      whole list to animate, even when
 *                                      empty; a state sent on (re)join has
 *                                      no such field
 *     draft_waiting, draft_ready_update, draft_state, draft_complete,
 *     set_lineup_update                the draft-mode counterparts
 *     player_left, player_joined       the opponent's connection came or went
 *     action_rejected { message }      an action was refused; the session
 *                                      carries on. Every action the server
 *                                      does not apply gets one (or an
 *                                      error). An empty message means the
 *                                      action was merely stale (a duplicate,
 *                                      or sent for a phase or seat the game
 *                                      has left): nothing to show
 *     error { message, fatal, retryable? }
 *                                      something went wrong. fatal: true
 *                                      means this session is over: the
 *                                      client stops and shows the message
 *                                      (a join that can never succeed, the
 *                                      seat taken by another tab, a game
 *                                      that cannot start). fatal: false
 *                                      means the session carries on and the
 *                                      message is only a notice. A join that
 *                                      failed for a temporary reason (the
 *                                      database still failing after the
 *                                      server's own retries) also carries
 *                                      retryable: true: the socket is not
 *                                      seated, and the client should send
 *                                      join_game again after a delay.
 *                                      Servers before this field sent no
 *                                      `fatal` at all.
 *
 * Environment: PORT, SUPABASE_URL, SUPABASE_SERVICE_KEY (required when
 * NODE_ENV=production), and the tuning knobs ROOM_IDLE_MS, WS_HEARTBEAT_MS,
 * WS_MAX_MESSAGES_PER_SECOND, DB_TIMEOUT_MS and SUPABASE_KEEPALIVE_MS.
 */

import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import cors from 'cors';
import { createClient } from '@supabase/supabase-js';
import { initializeGame, applyAction, whoseTurn } from './engine/index.js';
import { computeRunnerMovements } from './engine/movements.js';
import {
    initializeDraft, applyDraftPick, isDraftComplete, whoseDraftTurn,
    buildLineupFromDraftedTeam, validateSubmittedLineup,
} from './engine/draft.js';
import { getAllCards } from './cards.js';

// Try to pre-load the card pool. If the data files aren't present (e.g. a
// deploy that didn't ship server/data/*.json), don't crash the server —
// lineup-mode games still work without it. Draft-mode games will surface
// the error per-action when getAllCards() is called.
try {
    const n = getAllCards().length;
    console.log(`Card pool loaded: ${n} cards`);
} catch (err) {
    console.warn('Card pool not available — draft mode will fail:', err.message);
}

const PORT = process.env.PORT || 3001;
// How long a room with nobody connected keeps its in-memory state.
const ROOM_IDLE_MS = Number(process.env.ROOM_IDLE_MS) || 60000;
// Interval between liveness pings; a silent connection is dropped after two.
const HEARTBEAT_MS = Number(process.env.WS_HEARTBEAT_MS) || 30000;
// The largest legitimate message is a join_game or SUBMIT_LINEUP carrying one
// 20-card lineup, about 10 KB. ws's default limit is 100 MiB.
const MAX_PAYLOAD_BYTES = 256 * 1024;
// A player sends one message per click; anything near this rate is a flood.
const MAX_MESSAGES_PER_SECOND = Number(process.env.WS_MAX_MESSAGES_PER_SECOND) || 50;
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://jdvgjiklswargnqrqiet.supabase.co';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || '';

const supabase = SUPABASE_SERVICE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)
    : null;

// Without the service key nothing is saved or restored and draft mode cannot
// be detected. Handy for local development; in a deployment it would only
// show up later, as lost games, so refuse to start instead.
if (!supabase && process.env.NODE_ENV === 'production') {
    console.error('SUPABASE_SERVICE_KEY is not set. Refusing to start in production without persistence.');
    process.exit(1);
}

// Per-request limit on Supabase calls; fetch has no timeout of its own.
const DB_TIMEOUT_MS = Number(process.env.DB_TIMEOUT_MS) || 8000;

// Supabase's free plan pauses a project after a week of low activity (its
// guide: "a few user requests to the database each day"), and a paused
// project stays down until someone restores it by hand; in December 2026 the
// first restore failed. The server only touches the database while games are
// played, so a quiet week was enough. It runs around the clock, so it reads
// one row at start-up and then on this interval.
// SUPABASE_KEEPALIVE_MS is a whole number of milliseconds. 0 turns the
// keep-alive off. Any other value under DB_KEEPALIVE_MIN_MS, or anything that
// is not a whole number, falls back to the default with a warning: a typo
// such as 12 (meant as hours) would otherwise read every 12 ms. setInterval
// cannot wait longer than 2^31-1 ms, so larger values are capped there.
const DB_KEEPALIVE_DEFAULT_MS = 60 * 60 * 1000;
const DB_KEEPALIVE_MIN_MS = 1000;
const DB_KEEPALIVE_MS = (() => {
    const raw = (process.env.SUPABASE_KEEPALIVE_MS ?? '').trim();
    if (raw === '') return DB_KEEPALIVE_DEFAULT_MS;
    const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (value === 0) return 0;
    if (!(value >= DB_KEEPALIVE_MIN_MS)) {
        console.warn(`SUPABASE_KEEPALIVE_MS=${JSON.stringify(raw)} is not 0 or a whole number of milliseconds `
            + `of at least ${DB_KEEPALIVE_MIN_MS}; using the default (${DB_KEEPALIVE_DEFAULT_MS} ms).`);
        return DB_KEEPALIVE_DEFAULT_MS;
    }
    return Math.min(value, 2 ** 31 - 1);
})();
// How much later than two intervals the last good read may be before
// /health/db reports the keep-alive as stalled (one read can take ~25s).
const DB_KEEPALIVE_SLACK_MS = 60 * 1000;

// Waits before the second and third attempt of a failed read.
const DB_READ_RETRY_DELAYS_MS = [200, 600];

// Waits between attempts to write a snapshot. The write that marks a game
// finished gets a longer tail: no later action will save that game again.
const SAVE_RETRY_DELAYS_MS = [500, 2000, 5000];
const FINAL_SAVE_RETRY_DELAYS_MS = [500, 2000, 5000, 15000, 30000];
// How long shutdown waits for saves still going out before exiting anyway.
const SHUTDOWN_FLUSH_MS = 8000;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * A Supabase read that failed for good, as far as dbRead is concerned.
 * `transient` is true when the cause was the network, a timeout or the
 * database being unavailable, so the same read may well work a little
 * later; false when the request itself was refused (a 4xx).
 */
class DbReadError extends Error {
    constructor(message, transient) {
        super(message);
        this.transient = transient;
    }
}

/**
 * Run a Supabase read and return its data, or throw.
 *
 * supabase-js resolves to { data, error } instead of throwing, so an
 * unchecked failed read is indistinguishable from "no such row" or "no saved
 * state" - and acting on that can replace a game in progress with a new one.
 * Transient failures (network, timeout, 5xx) are retried; whatever still
 * fails is thrown so no caller can mistake it for an empty result.
 *
 * @param what        short label for the logs
 * @param buildQuery  returns a fresh query builder; called once per attempt
 */
async function dbRead(what, buildQuery) {
    for (let attempt = 0; ; attempt++) {
        let error;
        let status = 0;
        try {
            const result = await buildQuery().abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
            if (!result.error) return result.data;
            ({ error, status } = result);
        } catch (err) {
            error = err;
        }
        console.warn(`Supabase read failed (${what}, attempt ${attempt + 1}): ${error.message}`);
        // A 4xx means the request itself is wrong (an id that is not a uuid,
        // say); asking again cannot help.
        const retryable = !(status >= 400 && status < 500) || status === 408 || status === 429;
        if (!retryable || attempt >= DB_READ_RETRY_DELAYS_MS.length) {
            throw new DbReadError(`Supabase read failed (${what}): ${error.message}`, retryable);
        }
        await sleep(DB_READ_RETRY_DELAYS_MS[attempt]);
    }
}

/** When the keep-alive last reached the database and whether it worked; null before the first try. */
let lastDbPing = null;
// The keep-alive timer, set once the server is listening when it is on.
let keepAlive = null;

// True while a keep-alive read is out, so a slow database never stacks them.
let pingInFlight = false;

/** One keep-alive read (see DB_KEEPALIVE_MS). Never throws: a failure is logged and shown on /health. */
async function pingDatabase() {
    if (pingInFlight) return;
    pingInFlight = true;
    try {
        await dbRead('keep-alive', () => supabase.from('games').select('id').limit(1));
        lastDbPing = { at: new Date().toISOString(), ok: true };
    } catch (err) {
        lastDbPing = { at: new Date().toISOString(), ok: false };
        console.error(`Supabase keep-alive failed: ${err.message}`);
    } finally {
        pingInFlight = false;
    }
}

/**
 * Write one snapshot to a game's row, retrying on failure. Never throws:
 * the game goes on in memory either way, so a failure is logged, not raised.
 *
 * @param superseded  returns true once a newer snapshot is waiting; a failed
 *                    write is then dropped in its favour instead of retried
 */
async function writeGameRow(gameId, update, superseded) {
    const delays = update.status === 'finished' ? FINAL_SAVE_RETRY_DELAYS_MS : SAVE_RETRY_DELAYS_MS;
    for (let attempt = 0; ; attempt++) {
        let error;
        try {
            ({ error } = await supabase
                .from('games')
                .update(update)
                .eq('id', gameId)
                .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS)));
        } catch (err) {
            error = err;
        }
        if (!error) return;
        console.error(`Failed to save game ${gameId} (status '${update.status}', attempt ${attempt + 1}): ${error.message}`);
        if (superseded()) return;
        if (attempt >= delays.length) {
            console.error(`Giving up on saving game ${gameId} (status '${update.status}'): its row is now behind the game`);
            return;
        }
        await sleep(delays[attempt]);
        if (superseded()) return;
    }
}

/**
 * Which relievers pitched in which games of a series, for seriesContext.
 * Scans every finished game's bullpen + archivedPlayers for non-starter
 * pitchers with bf > 0 and attributes them to the creator or opponent bucket
 * based on each game's home_user_id. Mirrors the client's
 * syncSeriesRelieverHistoryFromGames. Takes an array of games and the
 * creator's user_id.
 */
function deriveRelieverHistoryFromGames(games, creatorUserId) {
    const history = { creator: {}, opponent: {} };
    const finished = games
        .filter(g => g.status === 'finished' && g.state)
        .sort((a, b) => a.game_number - b.game_number);
    for (const game of finished) {
        for (const side of ['home', 'away']) {
            const team = game.state && game.state[`${side}Team`];
            if (!team) continue;
            const sideUserId = side === 'home' ? game.home_user_id : game.away_user_id;
            const bucket = sideUserId === creatorUserId ? 'creator' : 'opponent';
            const pitcherStats = team.pitcherStats || {};
            const pool = [];
            if (team.pitcher) pool.push(team.pitcher);
            for (const p of team.bullpen || []) pool.push(p);
            if (team.archivedPlayers) {
                for (const id of Object.keys(team.archivedPlayers)) {
                    if (team.archivedPlayers[id].type === 'pitcher') pool.push(team.archivedPlayers[id]);
                }
            }
            for (const p of pool) {
                if (!p || !p.cardId) continue;
                if (p.role === 'Starter') continue;
                const stats = pitcherStats[p.cardId];
                if (!stats || (stats.bf || 0) === 0) continue;
                const list = history[bucket][p.cardId] = history[bucket][p.cardId] || [];
                if (!list.includes(game.game_number)) list.push(game.game_number);
            }
        }
    }
    return history;
}

/**
 * Which rotation slot started game 1 of a series, for seriesContext. Scans
 * game 1's home team for the Starter-N assignment (active pitcher + bullpen
 * + archivedPlayers, so a mid-game pitching change doesn't hide the original
 * starter). Returns 1-4 or null. Mirror of the client's
 * findGame1StarterNumber in game/src/lib/series/sync.ts.
 */
function deriveStarterOffsetFromGame1(state) {
    const home = state?.homeTeam;
    if (!home) return null;
    const stats = home.pitcherStats || {};
    const pool = [home.pitcher, ...(home.bullpen || [])];
    if (home.archivedPlayers) {
        for (const id of Object.keys(home.archivedPlayers)) {
            if (!pool.find(p => p && p.cardId === id)) pool.push(home.archivedPlayers[id]);
        }
    }
    let best = null;
    for (const p of pool) {
        if (!p) continue;
        const m = String(p.assignedPosition || '').match(/^Starter-(\d+)$/);
        if (!m) continue;
        const num = parseInt(m[1], 10);
        if (!num || num < 1 || num > 4) continue;
        const bf = (stats[p.cardId] && stats[p.cardId].bf) || 0;
        if (!best || bf > best.bf) best = { num, bf };
    }
    return best ? best.num : null;
}

// ============================================================================
// EXPRESS
// ============================================================================

const app = express();
app.use(cors());

app.get('/', (req, res) => {
    res.json({ status: 'MLB Showdown Game Server', rooms: rooms.size });
});

app.get('/health', (req, res) => {
    // `persistence` is false when the server runs without the Supabase
    // service key: it answers, but saves and restores nothing. `dbPing` is
    // the last keep-alive ({ at, ok }, null before the first or when it is
    // off). A failed ping does not make the server unhealthy: restarting it
    // would not bring the database back.
    res.json({ ok: true, rooms: rooms.size, uptime: process.uptime(), persistence: !!supabase, dbPing: lastDbPing });
});

// For an outside uptime monitor: 200 while the keep-alive is working; 503
// when there is no database, the keep-alive is off, it has not succeeded
// yet, its last read failed, or its last read is more than two intervals old.
// Railway's deploy healthcheck stays on /health, which ignores the database.
app.get('/health/db', (req, res) => {
    const keepAliveMs = supabase ? DB_KEEPALIVE_MS : 0;
    const fresh = !!lastDbPing
        && Date.now() - Date.parse(lastDbPing.at) <= 2 * keepAliveMs + DB_KEEPALIVE_SLACK_MS;
    const ok = keepAliveMs > 0 && !!lastDbPing?.ok && fresh;
    res.status(ok ? 200 : 503).json({ ok, keepAliveMs, dbPing: lastDbPing });
});

const server = createServer(app);

// ============================================================================
// GAME ROOMS
// ============================================================================

// Map<gameId, Room>
const rooms = new Map();

class Room {
    constructor(gameId) {
        this.gameId = gameId;
        this.players = new Map(); // userId -> { ws, role }
        this.state = null;       // play state OR draft state (state.type==='draft')
        this.homeUserId = null;
        this.awayUserId = null;
        // Raw lineup data from each player's join; only used to initialise
        // a game that has no saved state.
        this.homeLineup = null;
        this.awayLineup = null;
        this.mode = 'lineup';    // 'lineup' | 'draft' — set from games.mode on first join
        // { home, away } user ids from the games row; null when running
        // without Supabase, where there is no row to check a join against.
        this.participants = null;
        // For draft mode: each player must signal READY_FOR_DRAFT before the
        // draft state is initialized. Both must be present + ready to start.
        this.draftReady = { home: false, away: false };
        this.cleanupTimer = null;
        this.pendingJoins = 0;   // joins still loading; the room must outlive them
        this.joinQueue = Promise.resolve();
        this.pendingSave = null; // newest snapshot not yet handed to Supabase
        this.saving = null;      // promise for the writes in progress, if any
    }

    /**
     * Persist `update`, a full snapshot of this game's row (state plus the
     * status it implies). Writes for a room go out one at a time and only
     * the newest waiting snapshot is kept, so a slow request can never land
     * after, and overwrite, a later state.
     */
    queueSave(update) {
        this.pendingSave = update;
        if (!this.saving) {
            this.saving = this.drainSaves().finally(() => { this.saving = null; });
        }
    }

    async drainSaves() {
        while (this.pendingSave) {
            const update = this.pendingSave;
            this.pendingSave = null;
            await writeGameRow(this.gameId, update, () => this.pendingSave !== null);
        }
    }

    /** Resolves once every snapshot queued so far has been written or given up on. */
    flushSaves() {
        return this.saving || Promise.resolve();
    }

    /** Run async join work for this room one call at a time, in arrival order. */
    exclusive(fn) {
        const run = this.joinQueue.then(fn);
        this.joinQueue = run.catch(() => {});
        return run;
    }

    /**
     * Seat a player on this socket. Returns the socket that held the seat
     * before, if it was a different one, so the caller can tell it.
     */
    addPlayer(userId, role, ws) {
        const previous = this.players.get(userId);
        this.players.set(userId, { ws, role });
        if (role === 'home') this.homeUserId = userId;
        if (role === 'away') this.awayUserId = userId;
        return previous && previous.ws !== ws ? previous.ws : null;
    }

    /** True while `ws` is the connection currently seated for `userId`. */
    isSeated(userId, ws) {
        return this.players.get(userId)?.ws === ws;
    }

    removePlayer(userId) {
        this.players.delete(userId);
    }

    /** Send to every seated player, or to everyone but `exceptUserId`. */
    broadcast(message, exceptUserId = null) {
        const data = JSON.stringify(message);
        for (const [userId, { ws }] of this.players) {
            if (userId !== exceptUserId && ws.readyState === WebSocket.OPEN) {
                ws.send(data);
            }
        }
    }

    /** True while some connection is seated as `role`. */
    hasRole(role) {
        for (const player of this.players.values()) {
            if (player.role === role) return true;
        }
        return false;
    }

    getRole(userId) {
        return this.players.get(userId)?.role || null;
    }
}

// ============================================================================
// WEBSOCKET
// ============================================================================

const wss = new WebSocketServer({ server, maxPayload: MAX_PAYLOAD_BYTES });

// With `{ server }`, ws re-emits the HTTP server's errors here; an 'error'
// event nobody listens for is thrown.
wss.on('error', (err) => {
    console.error('WebSocket server error:', err.message);
});

function send(ws, message) {
    if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(message));
    }
}

/**
 * End this connection's session: the client drops the board for an error
 * page and stops reconnecting. Only for a connection that cannot go on.
 */
function sendFatal(ws, message) {
    send(ws, { type: 'error', message, fatal: true });
}

/** Report a problem the session survives; the client shows it as a notice. */
function sendNotice(ws, message) {
    send(ws, { type: 'error', message, fatal: false });
}

/**
 * Refuse an action without ending the session.
 *
 * An action that merely arrived at the wrong moment (double tap, the turn
 * just changed, the opponent just dropped) is no fault at all, and older
 * clients end the session on any `error`. Those get this separate message
 * type instead, which a client is free to ignore.
 */
function rejectAction(ws, message) {
    send(ws, { type: 'action_rejected', message });
}

/**
 * Answer an action that is simply stale: a duplicate, or one sent for a
 * phase or seat the game has since left. There is nothing to tell the
 * player, so the message is empty and the clients release their action lock
 * without a notice; the state that made the action stale reaches them (or
 * has already) as usual.
 */
function ignoreAction(ws) {
    rejectAction(ws, '');
}

// A connection that dies without a FIN (phone asleep, signal lost) still
// looks open from here. Ping every socket each round and terminate the ones
// that did not answer the previous ping; that runs the normal close path, so
// the opponent learns the player is gone and the seat is freed.
const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
        if (!ws.isAlive) {
            ws.terminate();
            continue;
        }
        ws.isAlive = false;
        ws.ping();
    }
}, HEARTBEAT_MS);
wss.on('close', () => clearInterval(heartbeat));

wss.on('connection', (ws) => {
    if (shuttingDown) {
        ws.close(1001, 'Server restarting');
        return;
    }

    // What this socket has joined; filled in by handleJoinGame.
    const conn = { ws, userId: null, room: null, joining: false, windowStart: 0, messagesInWindow: 0 };

    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    // A bad frame (invalid opcode or UTF-8, oversized payload) surfaces as an
    // 'error' event on the socket. ws closes the connection itself; the
    // listener only has to exist so the event is not thrown.
    ws.on('error', (err) => {
        console.warn('WebSocket error:', err.message);
    });

    ws.on('message', (raw) => {
        // Nothing may change a game once its final save has been flushed.
        if (shuttingDown) return;

        // Fixed one-second window per socket. Once over the limit the socket
        // is closed and whatever it still sends is dropped unparsed.
        const now = Date.now();
        if (now - conn.windowStart >= 1000) {
            conn.windowStart = now;
            conn.messagesInWindow = 0;
        }
        if (++conn.messagesInWindow > MAX_MESSAGES_PER_SECOND) {
            ws.close(1008, 'Too many messages');
            return;
        }

        let msg;
        try {
            msg = JSON.parse(raw.toString());
        } catch {
            sendNotice(ws, 'Invalid JSON');
            return;
        }
        // JSON.parse also accepts null, numbers, strings and arrays.
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
            sendNotice(ws, 'Invalid message');
            return;
        }

        // Every live game shares this process, so nothing a client sends may
        // escape as an exception.
        try {
            switch (msg.type) {
                case 'join_game':
                    handleJoinGame(conn, msg).catch((err) => {
                        console.error('join_game failed:', err);
                        sendFatal(ws, 'Could not join the game. Please try again.');
                    });
                    break;

                case 'action':
                    handleAction(conn, msg);
                    break;

                // Application-level echo. Liveness is the heartbeat's job
                // (protocol pings); this stays for clients that want to
                // measure a round trip or know their earlier messages were
                // handled, since messages on one socket are processed in order.
                case 'ping':
                    send(ws, { type: 'pong' });
                    break;

                default:
                    sendNotice(ws, `Unknown type: ${String(msg.type)}`);
            }
        } catch (err) {
            console.error(`Handling '${String(msg.type)}' failed:`, err);
            sendNotice(ws, 'The server could not process that message.');
        }
    });

    ws.on('close', () => leaveRoom(conn));
});

/**
 * Give up whatever seat this socket holds (it closed, or is joining
 * somewhere else).
 */
function leaveRoom(conn) {
    const { ws, room, userId } = conn;
    conn.room = null;
    conn.userId = null;
    if (!room || !userId) return;
    // The player may already be seated on a newer connection (reconnect
    // after a silent network drop, second tab). That seat is theirs: this
    // older socket going away must not remove it or announce a departure.
    if (!room.isSeated(userId, ws)) return;
    room.removePlayer(userId);
    room.broadcast({ type: 'player_left', userId });
    scheduleRoomCleanup(room);
}

function getOrCreateRoom(gameId) {
    let room = rooms.get(gameId);
    if (!room) {
        room = new Room(gameId);
        rooms.set(gameId, room);
    }
    // Someone is arriving, so any pending cleanup no longer applies.
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
    return room;
}

/**
 * Drop an empty room: at once when it holds no game (lineups and ready flags
 * are sent again on the next join, so there is nothing to keep), otherwise
 * after ROOM_IDLE_MS so a quick reconnect finds its state still in memory.
 * One timer per room, cancelled by the next join, and it only ever removes
 * the room it was armed for: a timer left over from an earlier disconnect
 * must not delete a room the players have since come back to.
 */
function scheduleRoomCleanup(room) {
    // A join still loading will call this again when it settles.
    if (room.players.size > 0 || room.pendingJoins > 0) return;
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
    const drop = () => {
        if (room.players.size === 0 && room.pendingJoins === 0 && rooms.get(room.gameId) === room) {
            rooms.delete(room.gameId);
        }
    };
    if (!room.state) {
        drop();
        return;
    }
    room.cleanupTimer = setTimeout(() => {
        room.cleanupTimer = null;
        // While its last save is still going out, the room is the only
        // up-to-date copy of the game: a rejoin must find it, not the row.
        if (room.saving) {
            scheduleRoomCleanup(room);
            return;
        }
        drop();
    }, ROOM_IDLE_MS);
}

// ============================================================================
// MESSAGE HANDLERS
// ============================================================================

const ROLES = new Set(['home', 'away']);
// games.status values in which a draft-mode game has not started play yet.
const DRAFT_PHASES = new Set(['waiting', 'lineup_select', 'drafting', 'setting_lineup']);

function isId(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 64;
}

/**
 * Structural check only: enough that initializeGame can read every slot
 * without throwing. Whether the cards and their stats are legitimate is a
 * separate question this does not answer.
 */
function isLineupShaped(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.slots)) return false;
    if (data.slots.length === 0 || data.slots.length > 60) return false;
    return data.slots.every(slot =>
        slot && typeof slot === 'object'
        && slot.card && typeof slot.card === 'object'
        && (slot.card.type === 'hitter' || slot.card.type === 'pitcher')
        && (slot.card.positions == null || Array.isArray(slot.card.positions))
        && (slot.assignedPosition == null || typeof slot.assignedPosition === 'string'));
}

async function handleJoinGame(conn, msg) {
    const { ws } = conn;
    const { gameId, userId, role, lineupData } = msg;

    if (!isId(gameId) || !isId(userId) || !ROLES.has(role)) {
        sendFatal(ws, 'Missing or invalid gameId, userId, or role');
        return;
    }
    // A join can cost several database reads, so one at a time per socket.
    if (conn.joining) {
        // The join already under way still answers; this one is dropped.
        sendNotice(ws, 'A join is already in progress on this connection');
        return;
    }

    // One socket holds one seat: joining another game (or as someone else)
    // gives up the seat it had, so the old room is not left with a ghost.
    if (conn.room && (conn.room.gameId !== gameId || conn.userId !== userId)) {
        leaveRoom(conn);
    }

    const room = getOrCreateRoom(gameId);
    conn.joining = true;
    room.pendingJoins++;
    try {
        await room.exclusive(() => joinRoom(conn, room, { userId, role, lineupData }));
    } catch (err) {
        // Nothing was restored or initialised. The player has to come back
        // in, so they must not be left looking seated to their opponent.
        console.error(`Join failed for game ${gameId}: ${err.message}`);
        if (conn.room === room) leaveRoom(conn);
        if (err instanceof DbReadError && err.transient) {
            // The database is down or slow for now. The client keeps its
            // session and joins again after a delay.
            send(ws, { type: 'error', message: 'Could not load the game. Please try again.', fatal: false, retryable: true });
        } else {
            sendFatal(ws, 'Could not load the game. Please try again.');
        }
    } finally {
        conn.joining = false;
        room.pendingJoins--;
        scheduleRoomCleanup(room);
    }
}

/**
 * The body of a join. Runs under the room's lock (Room.exclusive): two
 * players (re)joining at the same moment must not both restore or
 * initialise the game, or the slower one overwrites whatever happened after
 * the faster one finished.
 */
async function joinRoom(conn, room, { userId, role, lineupData }) {
    const { ws } = conn;

    // The games row matters only while the room holds no state. Once it
    // does, memory is ahead of the database (saves are asynchronous), so a
    // reconnect neither waits on the row nor is routed by its status.
    let row = null;
    if (supabase && !room.state) {
        row = await fetchGameRow(room.gameId);
        if (!row) {
            sendFatal(ws, 'Game not found');
            return;
        }
        // Drafted games take the draft path only before play starts. Once
        // they are in progress or finished they hold an ordinary play state
        // and are restored like any other game.
        room.mode = row.mode === 'draft' && DRAFT_PHASES.has(row.status) ? 'draft' : 'lineup';
        room.participants = { home: row.home_user_id || null, away: row.away_user_id || null };
    }

    // The claimed seat must be the one the games row gives this user. This
    // is a consistency check, not authentication: the user id itself is
    // still whatever the client says it is.
    if (room.participants && room.participants[role] !== userId) {
        sendFatal(ws, 'You are not a participant in this game');
        return;
    }
    // The socket may have closed while the row was loading; seating it now
    // would leave a seat with nobody behind it.
    if (ws.readyState !== WebSocket.OPEN) return;

    const replaced = room.addPlayer(userId, role, ws);
    conn.userId = userId;
    conn.room = room;
    if (replaced) {
        // Left open on purpose: the clients reconnect whenever their socket
        // closes, so closing it would make two tabs of the same player take
        // the seat from each other in a loop. Fatal for the same reason: the
        // old tab must stop, not join again.
        sendFatal(replaced, 'This game was opened in another tab or device.');
    }
    send(ws, { type: 'joined', gameId: room.gameId, role, players: room.players.size });

    // Lineups only feed initializeGame.
    if (!room.state && isLineupShaped(lineupData)) {
        if (role === 'home') room.homeLineup = lineupData;
        if (role === 'away') room.awayLineup = lineupData;
    }

    // True when this join is the one that produced the state, in which case
    // players who joined earlier are still waiting for it.
    let stateJustSet = false;
    if (!room.state && row) {
        // Restoring needs nobody else: a player returning alone gets their
        // game (or its final board) back. Only starting a new game waits for
        // both players.
        stateJustSet = room.mode === 'draft' ? restoreDraftState(room, row) : restorePlayState(room, row);
    }
    if (!room.state && room.mode !== 'draft') {
        stateJustSet = await initializeIfReady(room, row);
    }

    if (!room.state) {
        if (room.mode === 'draft') {
            // Pre-draft: waiting for both players to mark ready. Whoever is
            // already waiting learns the opponent is here now, not only once
            // they ready up.
            send(ws, { type: 'draft_waiting', ready: room.draftReady, players: room.players.size });
            room.broadcast({ type: 'player_joined', userId }, userId);
        } else {
            send(ws, { type: 'waiting', message: 'Waiting for opponent...' });
        }
        return;
    }
    const recipients = stateJustSet ? [...room.players.values()] : [{ ws, role }];
    for (const player of recipients) {
        send(player.ws, stateMessage(room, player.role));
    }
    if (!stateJustSet) {
        room.broadcast({ type: 'player_joined', userId }, userId);
    }

    // The clients take a state message to mean the opponent is connected,
    // and unblock their controls. Where that is not so, say it, after the
    // state so it is the last word. Usually that is the joiner returning to
    // an empty room; it can also be the player who was waiting, when the
    // joiner dropped while the new game's series data was loading.
    for (const player of recipients) {
        const opponent = player.role === 'home' ? 'away' : 'home';
        if (room.hasRole(opponent)) continue;
        const opponentId = room.participants?.[opponent]
            || (opponent === 'home' ? room.homeUserId : room.awayUserId);
        send(player.ws, { type: 'player_left', userId: opponentId });
    }
}

/**
 * The room's state as the message a client expects for that kind of state,
 * limited to what the player in `role` may see.
 */
function stateMessage(room, role) {
    const state = room.state;
    if (state.type === 'draft') {
        return { type: 'draft_state', state, turn: whoseDraftTurn(state) };
    }
    if (state.type === 'setting_lineup') {
        return { type: 'draft_complete', state: settingLineupView(state, role) };
    }
    return { type: 'game_state', state, turn: whoseTurn(state) };
}

/**
 * The set-lineup state as one player may see it. A submitted lineup is
 * kept off the socket until play starts: its rotation order decides which
 * starter the shared starting-pitcher roll gives each team, so the player
 * who submits second must not be able to read it and line up against it.
 * Before submission a lineup is only the default built from the public
 * draft picks.
 *
 * Known gap: persistRoom saves the whole set-lineup state, submitted
 * lineups included, to games.state, which both participants may select
 * from the database. Closing that needs somewhere clients cannot read,
 * which is a schema change.
 */
function settingLineupView(state, role) {
    const opponent = role === 'home' ? 'away' : 'home';
    if (!state[`${opponent}Submitted`]) return state;
    const view = { ...state };
    delete view[`${opponent}Lineup`];
    return view;
}

function fetchGameRow(gameId) {
    return dbRead(`game ${gameId}`, () => supabase
        .from('games')
        .select('mode, status, state, series_id, game_number, home_user_id, away_user_id')
        .eq('id', gameId)
        .maybeSingle());
}

/**
 * Adopt the play state saved on the games row, if it has one. Also picks up
 * lineups stored on the row: a freshly created next-series-game row holds
 * nothing else, and drafted teams exist nowhere else, so a client may have
 * had no lineup data to send.
 *
 * Finished games are restored like any other. Actions on them are refused,
 * and treating them as "no saved state" would start a new game over the
 * final result.
 */
function restorePlayState(room, row) {
    const saved = row.state;
    if (!saved || typeof saved !== 'object') return false;
    if (!room.homeLineup && isLineupShaped(saved.homeLineup)) room.homeLineup = saved.homeLineup;
    if (!room.awayLineup && isLineupShaped(saved.awayLineup)) room.awayLineup = saved.awayLineup;
    if (!saved.homeTeam?.lineup || !saved.awayTeam?.lineup) return false;

    // Series games 2+ get their starters from the rotation and never pass
    // through sp_roll. A saved sp_roll state there was initialised without
    // its series context; start the game again with it.
    if ((row.game_number || 1) > 1 && saved.phase === 'sp_roll') {
        console.warn(`Discarding corrupt sp_roll state for series game ${row.game_number} (${room.gameId})`);
        return false;
    }

    room.state = saved;
    console.log(`Restored game ${room.gameId} from Supabase`);
    return true;
}

/** Resume a draft (or its set-lineup step) saved on the games row. */
function restoreDraftState(room, row) {
    const saved = row.state;
    const resumable = saved && (
        (row.status === 'drafting' && saved.type === 'draft')
        || (row.status === 'setting_lineup' && saved.type === 'setting_lineup'));
    if (!resumable) return false;
    room.state = saved;
    room.draftReady = { home: true, away: true };
    return true;
}

/**
 * Start a new game once both players have joined and both lineups are
 * known. Only reached when there was no saved play state to restore.
 */
async function initializeIfReady(room, row) {
    if (!room.homeUserId || !room.awayUserId || !room.homeLineup || !room.awayLineup) return false;

    // Never taken from a join message: it picks each side's starter and
    // sets reliever fatigue, so it comes from the database or not at all.
    const seriesContext = row ? await buildSeriesContext(row) : null;
    if (room.state) return false;

    let state;
    try {
        state = initializeGame(room.homeLineup, room.awayLineup, room.homeUserId, room.awayUserId, seriesContext);
    } catch (err) {
        console.error(`Could not initialise game ${room.gameId}:`, err);
        // Drop the lineups so a rejoin with good data can start the game.
        room.homeLineup = null;
        room.awayLineup = null;
        room.broadcast({ type: 'error', message: 'Could not start the game: a lineup is invalid.', fatal: true });
        return false;
    }
    // Keep the raw lineups on the play state. Drafted teams are stored
    // nowhere else and a saved lineup can be edited or deleted mid-series,
    // so this is what reconnects after a restart and the next series game
    // are built from.
    state.homeLineup = room.homeLineup;
    state.awayLineup = room.awayLineup;
    room.state = state;
    persistRoom(room);
    return true;
}

/**
 * Series context for games 2+ (which starter is up, which relievers are
 * tired), built from the database so it never depends on what a client
 * sends. Returns null for single games and for game 1.
 *
 * The finished games are the record. series.starter_offset and
 * series.reliever_history are copies the clients write after each game; they
 * can be missing, or one game behind when a client's sync did not land, and
 * a history that is one game behind erases exactly the appearance fatigue
 * depends on. They are used only when the games cannot answer.
 */
async function buildSeriesContext(row) {
    const seriesId = row.series_id;
    const gameNumber = row.game_number || 1;
    if (!seriesId || gameNumber <= 1) return null;

    const series = await dbRead(`series ${seriesId}`, () => supabase
        .from('series')
        .select('home_user_id, starter_offset, reliever_history')
        .eq('id', seriesId)
        .maybeSingle());
    const games = await dbRead(`games of series ${seriesId}`, () => supabase
        .from('games')
        .select('game_number, status, state, home_user_id, away_user_id')
        .eq('series_id', seriesId)) || [];

    const game1 = games.find(game => game.game_number === 1);
    const offset = deriveStarterOffsetFromGame1(game1?.state) || series?.starter_offset || 1;

    // Without the creator's id the games cannot be split into the two
    // buckets, so the stored history is the best there is.
    const creatorUserId = series?.home_user_id || null;
    const relieverHistory = creatorUserId
        ? deriveRelieverHistoryFromGames(games, creatorUserId)
        : (series?.reliever_history || { creator: {}, opponent: {} });

    return {
        gameNumber,
        homeStarterOffset: offset,
        awayStarterOffset: offset,
        relieverHistory,
        creatorUserId,
    };
}

// ============================================================================
// DRAFT MODE
// ============================================================================

/**
 * Start the draft once both players are seated and have both signalled
 * READY_FOR_DRAFT: build the initial draft state, broadcast, and persist.
 */
function startDraftIfReady(room) {
    if (room.state) return; // already started
    if (!room.hasRole('home') || !room.hasRole('away')) return;
    if (!room.draftReady.home || !room.draftReady.away) return;

    room.state = initializeDraft();
    room.broadcast({
        type: 'draft_state',
        state: room.state,
        turn: whoseDraftTurn(room.state),
    });
    persistRoom(room);
}

function handleDraftAction(ws, action, userId, room) {
    const role = room.getRole(userId);
    const actionType = action.type;

    // Readying up is each player's own step and is accepted from whoever
    // arrives first: the clients send it once, right after joining, and the
    // two never connect at the same instant. The draft itself still waits
    // for both (startDraftIfReady).
    if (actionType === 'READY_FOR_DRAFT') {
        if (room.state) {
            ignoreAction(ws); // already started
            return;
        }
        room.draftReady[role] = true;
        room.broadcast({ type: 'draft_ready_update', ready: room.draftReady });
        startDraftIfReady(room);
        return;
    }

    // Both players must be present for picks and lineup submission. The
    // user wants the draft paused if either side leaves — same posture as
    // in-game.
    if (room.players.size < 2) {
        rejectAction(ws, 'Draft is paused — waiting for opponent');
        return;
    }

    if (actionType === 'SUBMIT_LINEUP') {
        if (room.state?.type !== 'setting_lineup') {
            rejectAction(ws, 'Not in setting-lineup phase');
            return;
        }
        const lineupKey = `${role}Lineup`;
        const submittedKey = `${role}Submitted`;
        // A submission is final: the opponent may already be arranging their
        // own lineup knowing this one is in. (Also what a double-clicked
        // submit button runs into.)
        if (room.state[submittedKey]) {
            rejectAction(ws, 'Lineup already submitted');
            return;
        }
        // The validator returns the lineup rebuilt from the server's own
        // data: cards from the pool, starter or bench from the draft. Only
        // positions, batting order and rotation order are the submission's.
        let lineup;
        try {
            lineup = validateSubmittedLineup(action.lineup, room.state.draft[role], getAllCards());
        } catch (e) {
            // The seat stays open for a corrected lineup, so this is a
            // refusal, not the end of the connection.
            rejectAction(ws, e.message);
            return;
        }
        room.state = {
            ...room.state,
            [lineupKey]: lineup,
            [submittedKey]: true,
        };
        for (const player of room.players.values()) {
            send(player.ws, { type: 'set_lineup_update', state: settingLineupView(room.state, player.role) });
        }

        // Both submitted? Initialize the play state.
        if (room.state.homeSubmitted && room.state.awaySubmitted) {
            startPlayFromSubmittedLineups(room);
        } else {
            persistRoom(room);
        }
        return;
    }

    if (actionType === 'DRAFT_PICK') {
        // These refusals are the draft's version of a mistimed click (a
        // double-clicked confirm, a pick sent as the turn changed).
        if (room.state?.type !== 'draft') {
            rejectAction(ws, 'The draft is not in progress');
            return;
        }
        const expected = whoseDraftTurn(room.state);
        if (role !== expected) {
            rejectAction(ws, `Not your pick — waiting for ${expected}`);
            return;
        }
        try {
            const next = applyDraftPick(
                room.state,
                { type: 'DRAFT_PICK', actor: role, cardId: action.cardId, bucket: action.bucket },
                getAllCards(),
            );
            room.state = next;

            // Draft complete? Convert to lineup data + transition to setting_lineup.
            if (isDraftComplete(next)) {
                completeDraft(room);
                return;
            }

            // Otherwise broadcast updated draft state + persist.
            room.broadcast({
                type: 'draft_state',
                state: room.state,
                turn: whoseDraftTurn(room.state),
            });
            persistRoom(room);
        } catch (e) {
            rejectAction(ws, e.message);
        }
        return;
    }

    sendNotice(ws, `Unknown draft action: ${actionType}`);
}

/**
 * Called when the 40th pick completes. Builds a default Team-shaped lineup
 * for each drafted roster and moves the game to the set-lineup step
 * (status='setting_lineup'), where each player arranges positions, batting
 * order and rotation and sends SUBMIT_LINEUP. The lineups live in the
 * setting_lineup state itself, so they survive a restart with it.
 */
function completeDraft(room) {
    const cards = getAllCards();
    const homeLineup = buildLineupFromDraftedTeam(room.state.home, cards, 'Home');
    const awayLineup = buildLineupFromDraftedTeam(room.state.away, cards, 'Away');

    room.state = {
        type: 'setting_lineup',
        draft: room.state,
        homeLineup, awayLineup,
        homeSubmitted: false, awaySubmitted: false,
    };
    room.broadcast({
        type: 'draft_complete',
        state: room.state,
    });
    persistRoom(room);
}

/**
 * Both players have submitted their final lineups. Convert to play state via
 * the same path lineup-mode games take, then transition the room + DB to
 * status='in_progress' and broadcast game_state.
 *
 * Synchronous on purpose: with no await between the second submission and
 * the new state, nothing can start the game twice. A drafted game is always
 * game 1 (later series games reuse the drafted teams through the lineup
 * path), so there is no series context to load.
 */
function startPlayFromSubmittedLineups(room) {
    const { homeLineup, awayLineup } = room.state;

    let playState;
    try {
        playState = initializeGame(homeLineup, awayLineup, room.homeUserId, room.awayUserId, null);
    } catch (err) {
        console.error(`Could not start play from drafted lineups (game ${room.gameId}):`, err);
        // Reopen both lineups rather than leave the players on "Starting
        // game..." with nothing coming.
        room.state = { ...room.state, homeSubmitted: false, awaySubmitted: false };
        persistRoom(room);
        room.broadcast({
            type: 'error',
            message: 'Could not start the game from the submitted lineups. Rejoin and submit them again.',
            fatal: true,
        });
        return;
    }
    // Preserve the drafted lineups in the play state. Lineup-mode series
    // games carry the lineup forward through home/away_lineup_id (FK to the
    // lineups table); drafted teams aren't saved there, so we have to keep
    // the data in state.homeLineup / state.awayLineup for ensureNextSeriesGame
    // to pick up when creating game 2+. Engine handlers spread state on each
    // mutation so these extra fields propagate through play.
    playState.homeLineup = homeLineup;
    playState.awayLineup = awayLineup;

    room.state = playState;
    persistRoom(room);

    // Broadcast game_state (the same shape lineup-mode sends).
    room.broadcast({
        type: 'game_state',
        state: playState,
        turn: whoseTurn(playState),
    });
}

// Valid actions per game phase. The sender is always the side whoseTurn()
// names for the phase, so each list holds only that side's actions:
// pre_atbat belongs to the offence and therefore has no defensive change.
const VALID_ACTIONS = {
    'sp_roll':           ['ROLL_STARTERS'],
    'defense_setup':     ['DEFENSE_SETUP_COMMIT'],
    'pre_atbat':         ['PINCH_HIT', 'PINCH_RUN', 'SKIP_SUB', 'USE_ICON', 'STEAL'],
    'defense_sub':       ['PITCHING_CHANGE', 'DEFENSE_SETUP_COMMIT', 'SKIP_SUB', 'USE_ICON', 'INTENTIONAL_WALK', 'ROLL_PITCH'],
    'bunt_decision':     ['SAC_BUNT', 'SKIP_BUNT'],
    'pitch':             ['ROLL_PITCH', 'USE_ICON'],
    'swing':             ['ROLL_SWING'],
    'result_icons':      ['USE_ICON', 'SKIP_ICONS'],
    'gb_decision':       ['GB_DECISION'],
    'steal_sb':                  ['STEAL_SB_DECISION'],
    'steal_trailing_decision':   ['STEAL_TRAILING_DECISION'],
    'steal_resolve':             ['STEAL_G_DECISION'],
    'extra_base_offer':  ['SEND_RUNNERS', 'HOLD_RUNNERS'],
    'extra_base':        ['EXTRA_BASE_THROW'],
};

// Which icons USE_ICON may spend in each pre-pitch phase: the stolen-base
// icon in the offence's step, RP in the defence's. The 20 icon is absent on
// purpose. It is spent with ROLL_PITCH { useIcon20 }, the path that checks
// the pitcher has the icon and has not used it this inning; through USE_ICON
// it would be granted to any pitcher, any number of times. result_icons is
// not listed because there the engine accepts only the icons it offered.
// handleAction also requires the named card to be the sender's and to carry
// the icon.
const USE_ICON_BY_PHASE = {
    'pre_atbat':    ['SB'],
    'defense_sub':  ['RP'],
    'pitch':        ['RP'],
};

function handleAction(conn, msg) {
    const { ws, userId, room } = conn;
    if (!room) {
        // Not fatal: the socket can still join, and a client retrying a
        // join must not have that cut short by a stray click.
        sendNotice(ws, 'Not in a game');
        return;
    }
    // A socket whose seat was taken over by a newer connection has already
    // been told; it no longer acts for the player.
    if (!room.isSeated(userId, ws)) {
        ignoreAction(ws);
        return;
    }

    const action = msg.action;
    if (!action || typeof action !== 'object' || Array.isArray(action) || typeof action.type !== 'string') {
        sendNotice(ws, 'Invalid action');
        return;
    }

    // Route draft / pre-draft actions through the draft handler. We allow
    // READY_FOR_DRAFT before room.state exists, so don't gate on state here.
    if (room.mode === 'draft' && (
        !room.state ||
        room.state.type === 'draft' ||
        room.state.type === 'setting_lineup'
    )) {
        handleDraftAction(ws, action, userId, room);
        return;
    }

    if (!room.state) {
        // Seated, with the game still to start.
        sendNotice(ws, 'Not in a game');
        return;
    }

    if (room.state.isOver) {
        rejectAction(ws, 'Game is over');
        return;
    }

    // Block actions if opponent is disconnected
    if (room.players.size < 2) {
        rejectAction(ws, 'Waiting for opponent to reconnect');
        return;
    }

    // Validate it's this player's turn
    const expectedTurn = whoseTurn(room.state);
    const playerRole = room.getRole(userId);

    if (playerRole !== expectedTurn) {
        rejectAction(ws, `Not your turn. Waiting for ${expectedTurn} team.`);
        return;
    }

    // Validate action is valid for current phase. Usually a race: a click
    // left over from the phase before, with the turn still on this side.
    const actionType = action.type;
    const allowed = VALID_ACTIONS[room.state.phase] || [];
    if (!allowed.includes(actionType)) {
        console.log(`Ignored invalid action '${actionType}' for phase '${room.state.phase}' (likely race condition)`);
        ignoreAction(ws);
        return;
    }
    const iconsHere = USE_ICON_BY_PHASE[room.state.phase];
    if (actionType === 'USE_ICON' && iconsHere) {
        // A pre-pitch icon is spent by the sender's pitcher or one of their
        // batters, and that card must carry it. Usage is counted per card
        // id, so a made-up id would otherwise be a fresh icon every time.
        // Here, where the sender is known, the card has to be their own.
        const ownTeam = playerRole === 'home' ? room.state.homeTeam : room.state.awayTeam;
        const holder = [ownTeam?.pitcher, ...(ownTeam?.lineup || [])].find(p => p && p.cardId === action.cardId);
        if (!iconsHere.includes(action.icon) || !holder?.icons?.includes(action.icon)) {
            console.log(`Ignored USE_ICON '${String(action.icon)}' in phase '${room.state.phase}' (game ${room.gameId})`);
            ignoreAction(ws);
            return;
        }
    }

    // Process the action (server rolls the dice). Engine handlers return a
    // new state and room.state is only replaced on success, so a handler
    // that throws leaves the game where it was.
    const oldState = room.state;
    let result;
    try {
        result = applyAction(oldState, action);
    } catch (err) {
        console.error(`Action '${actionType}' failed in phase '${oldState.phase}' (game ${room.gameId}):`, err);
        sendNotice(ws, 'That action could not be processed.');
        return;
    }
    // The engine refused it (a substitute who may not enter yet, a runner
    // who cannot go, a stale click). The game has not moved, so there is
    // nothing to broadcast or save: only the sender hears about it.
    if (result.refusal !== null) {
        rejectAction(ws, result.refusal || 'That action is not available right now.');
        return;
    }
    const newState = result.state;
    room.state = newState;

    // Compute runner movements for client animation
    const runnerMovements = computeRunnerMovements(oldState, newState);

    // Broadcast new state to both players
    room.broadcast({
        type: 'game_state',
        state: newState,
        turn: whoseTurn(newState),
        runnerMovements,
    });

    // Persist on every action so a mid-at-bat reconnect doesn't restore a
    // stale state from the previous batter. The save is queued, not awaited,
    // so it never holds up the reply to the clients.
    persistRoom(room);
}

// ============================================================================
// SUPABASE PERSISTENCE
// ============================================================================

/**
 * Queue a save of the room's current state. The row's status follows from
 * the kind of state being saved, so the two cannot drift apart.
 */
function persistRoom(room) {
    const state = room.state;
    if (!supabase || !state) return;
    if (state.type === 'draft') {
        room.queueSave({ status: 'drafting', state });
    } else if (state.type === 'setting_lineup') {
        room.queueSave({ status: 'setting_lineup', state });
    } else if (state.isOver) {
        room.queueSave({ status: 'finished', winner_user_id: state.winnerId, state });
    } else {
        room.queueSave({ status: 'in_progress', state });
    }
}

// ============================================================================
// SHUTDOWN
// ============================================================================

let shuttingDown = false;

/**
 * The host replaces the process on every deploy. Stop taking input, let the
 * queued saves finish, and only then drop the sockets: the clients reconnect
 * at once, and the next instance restores each game from its row, so a row
 * that is behind would replay (and re-roll) the last action.
 */
async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received: saving games before exit`);
    clearInterval(heartbeat);
    clearInterval(keepAlive);
    await Promise.race([
        Promise.all([...rooms.values()].map(room => room.flushSaves())),
        sleep(SHUTDOWN_FLUSH_MS),
    ]);
    for (const ws of wss.clients) ws.close(1001, 'Server restarting');
    server.close();
    // Leave a moment for the close frames to go out. Exiting explicitly also
    // keeps an idle keep-alive HTTP connection from holding the process open.
    setTimeout(() => process.exit(0), 200);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// ============================================================================
// START
// ============================================================================

// Last resort. Every handler above deals with its own failures; if one is
// missed, logging it beats dropping every live game by exiting.
process.on('uncaughtException', (err) => {
    console.error('Uncaught exception:', err);
});
process.on('unhandledRejection', (reason) => {
    console.error('Unhandled rejection:', reason);
});

// A server that cannot listen is of no use, and with the handlers above it
// would otherwise stay up doing nothing.
server.on('error', (err) => {
    console.error('HTTP server error:', err);
    process.exit(1);
});

server.listen(PORT, () => {
    // Log the bound port, not the requested one: PORT=0 asks the OS for a free port.
    console.log(`MLB Showdown Game Server running on port ${server.address().port}`);
    if (supabase) {
        console.log(`Supabase: configured (${SUPABASE_URL})`);
        if (DB_KEEPALIVE_MS > 0) {
            console.log(`Supabase keep-alive: every ${DB_KEEPALIVE_MS / 1000} s`);
            pingDatabase();
            // unref: the keep-alive alone never keeps the process running.
            keepAlive = setInterval(pingDatabase, DB_KEEPALIVE_MS).unref();
        } else {
            console.log('Supabase keep-alive: off');
        }
    } else {
        console.warn('Supabase: not configured (no SUPABASE_SERVICE_KEY). Games are NOT saved and draft mode is unavailable.');
    }
});
