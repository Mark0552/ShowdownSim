import { Component, useState, useEffect, useRef, useCallback } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import type { GameState, GameAction } from '../engine/gameEngine';
import { computeRunnerMovements } from '../engine/movements';
import { getGame, getMyRole, GAME_SERVER_URL } from '../lib/games';
import {
    getSeries,
    ensureNextSeriesGame,
    syncSeriesWinsFromGames,
    findGame1StarterNumber,
    updateSeries,
    subscribeToSeriesGames,
    setReadyForNextGame,
    finalizeSeriesGame,
    isSeriesDecided,
} from '../lib/series';
import { getLineups } from '../lib/lineups';
import { saveGameStats } from '../lib/stats';
import { getUser } from '../lib/auth';
import { playSound } from '../lib/sounds';
import { supabase } from '../lib/supabase';
import type { GameRow, PlayerRole, SeriesRow } from '../types/game';
import GameBoard from '../components/game/GameBoard';
import './GamePage.css';

const MAX_RECONNECT_ATTEMPTS = 10;
const RECONNECT_BASE_DELAY = 1000; // 1 second
/** How long a sent action blocks further actions when the server never answers. */
const ACTION_LOCK_MS = 2000;
/** Minimum gap between self-healing re-joins on the same socket. */
const REJOIN_COOLDOWN_MS = 10000;
/** Liveness ping interval, and how long the server has to answer one. */
const HEARTBEAT_MS = 20000;
const PONG_TIMEOUT_MS = 8000;

interface Props {
    gameId: string;
    onBack: () => void;
}

export default function GamePage({ gameId, onBack }: Props) {
    const [gameState, setGameState] = useState<GameState | null>(null);
    const [seriesRow, setSeriesRow] = useState<SeriesRow | null>(null);
    /** Last gameState we processed — used as the diff base for client-side
     *  movement computation when the server-supplied runnerMovements field
     *  is missing (e.g. after a brief reconnect). */
    const prevGameStateRef = useRef<GameState | null>(null);
    const [myRole, setMyRole] = useState<PlayerRole | null>(null);
    const [myTurn, setMyTurn] = useState<string | null>(null);
    const [homeName, setHomeName] = useState('Home');
    const [awayName, setAwayName] = useState('Away');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const [status, setStatus] = useState('Connecting...');
    const [opponentDisconnected, setOpponentDisconnectedState] = useState(false);
    // Same value, readable from socket handlers without a stale closure.
    const opponentAwayRef = useRef(false);
    const setOpponentDisconnected = useCallback((away: boolean) => {
        opponentAwayRef.current = away;
        setOpponentDisconnectedState(away);
    }, []);
    const lastRejoinRef = useRef(0);
    const [pendingMovements, setPendingMovements] = useState<any[]>([]);
    const wsRef = useRef<WebSocket | null>(null);
    // Whether the game has ended, for the socket's onclose handler. A ref
    // rather than a connectWs dependency: the init effect depends on
    // connectWs, so a callback that changed identity at the final out would
    // close the socket and re-run the whole join on both clients.
    const isOverRef = useRef(false);
    const [gameRow, setGameRow] = useState<GameRow | null>(null);
    const statsSavedRef = useRef(false);
    const mountedRef = useRef(true);
    const reconnectAttemptRef = useRef(0);
    const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pumpedUpPlayedRef = useRef(false);
    const starterOffsetSyncedRef = useRef(false);
    // Ready-for-next-game flags live on dedicated boolean columns
    // (home_ready_next / away_ready_next). Each role writes only its own
    // column, so there's no jsonb merge race; both clients poll + subscribe
    // and auto-advance when both are true.
    const [readyNext, setReadyNext] = useState<{ home: boolean; away: boolean }>({ home: false, away: false });
    // Grace window after a local ready-up click. During this window, reconciles
    // (realtime / poll) keep the local role's optimistic value — only the
    // opponent's value is pulled from the DB. Prevents the classic bounce where
    // a fetch already in flight when we clicked overwrites our optimistic value
    // with the pre-write DB row.
    const readyWriteDeadlineRef = useRef(0);
    const advancingRef = useRef(false);
    // No opponent socket was in the room when this client last joined, and
    // none has been announced since. Lets the join echo tell "the state we
    // were just sent is a rejoin snapshot, the opponent is away" apart from
    // "the state was broadcast because the opponent is here".
    const aloneAtJoinRef = useRef(false);
    // An action has been sent and the server has not answered yet.
    const actionInFlightRef = useRef(false);
    const actionLockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // The current socket's join has been accepted ('joined'). Until then the
    // server has not seated it and would refuse an action sent on it.
    const seatedRef = useRef(false);
    // The server ended this session with a fatal 'error' (a join that can
    // never succeed, or this seat taken by another tab). Nothing may
    // reconnect after that: a new socket would take the seat back from the
    // other tab, which would then do the same, in a loop.
    const sessionEndedRef = useRef(false);

    const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);
    const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    /** Show a toast. Without `ms` it stays until another toast replaces it. */
    const showToast = useCallback((text: string, kind: 'ok' | 'err', ms?: number) => {
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = ms ? setTimeout(() => setToast(null), ms) : null;
        setToast({ text, kind });
    }, []);

    const releaseActionLock = useCallback(() => {
        actionInFlightRef.current = false;
        if (actionLockTimerRef.current) clearTimeout(actionLockTimerRef.current);
        actionLockTimerRef.current = null;
    }, []);

    // State of this client's own socket. Shown over the board, because a
    // dropped connection otherwise looks like a turn that ignores taps.
    const [conn, setConn] = useState<'connecting' | 'open' | 'reconnecting' | 'failed' | 'closed'>('connecting');
    // Pending "no pong yet" timer for the liveness ping.
    const pongTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const clearPongTimer = useCallback(() => {
        if (pongTimerRef.current) clearTimeout(pongTimerRef.current);
        pongTimerRef.current = null;
    }, []);

    // Play "I'm pumped up" once when the game first finishes loading
    useEffect(() => {
        if (!loading && !pumpedUpPlayedRef.current) {
            pumpedUpPlayedRef.current = true;
            playSound('pumped-up');
        }
    }, [loading]);

    // Cached connection data for reconnects
    const connDataRef = useRef<{
        userId: string;
        role: PlayerRole;
        lineupData: any;
    } | null>(null);

    const connectWs = useCallback(() => {
        if (!connDataRef.current || !mountedRef.current || sessionEndedRef.current) return;
        const { userId, role, lineupData } = connDataRef.current;

        // Close existing connection if any
        if (wsRef.current) {
            wsRef.current.onclose = null; // prevent reconnect loop
            wsRef.current.close();
        }
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
        clearPongTimer();

        const ws = new WebSocket(GAME_SERVER_URL);
        wsRef.current = ws;
        seatedRef.current = false;

        /** The server has ended the session: show why, and stay off the socket. */
        const endSession = (message: string) => {
            sessionEndedRef.current = true;
            releaseActionLock();
            clearPongTimer();
            if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
            ws.onclose = null;
            ws.close();
            setConn('closed');
            setError(message || 'The game server ended this session.');
        };

        /**
         * This socket is finished without a seat: try again after a backoff
         * delay, and give up (leaving the Reconnect button) after
         * MAX_RECONNECT_ATTEMPTS tries in a row. The count is reset only by
         * a successful join, so a server that takes the socket but keeps
         * failing the join cannot keep this client retrying forever.
         */
        const scheduleReconnect = (lead: string, gaveUp: string) => {
            releaseActionLock();
            clearPongTimer();
            seatedRef.current = false;
            const attempt = reconnectAttemptRef.current;
            if (attempt < MAX_RECONNECT_ATTEMPTS && !isOverRef.current) {
                const delay = Math.min(RECONNECT_BASE_DELAY * Math.pow(2, attempt), 15000);
                reconnectAttemptRef.current = attempt + 1;
                setConn('reconnecting');
                setStatus(`${lead} Reconnecting in ${Math.round(delay / 1000)}s... (attempt ${attempt + 1}/${MAX_RECONNECT_ATTEMPTS})`);
                reconnectTimerRef.current = setTimeout(() => {
                    if (mountedRef.current) connectWs();
                }, delay);
            } else if (isOverRef.current) {
                setConn('closed');
                setStatus('Game over. Connection closed.');
            } else {
                setConn('failed');
                setStatus(gaveUp);
            }
        };

        /**
         * One action was refused and the game carries on: no state follows,
         * so free the buttons now. An empty message means the action was
         * merely stale (a double tap, a phase that has moved on), which is
         * not worth a word.
         */
        const onRejected = (message: string) => {
            releaseActionLock();
            if (!message) return;
            showToast(message, 'err', 4000);
            // The server says this only when it counts fewer than two
            // sockets in the room. If we were never told the opponent
            // left, its view and ours have diverged — the missing
            // socket may even be ours. Joining again re-registers
            // this socket and re-reads who is there (at most once in
            // a while: if the opponent really is away, the join
            // itself marks them so and this does not repeat).
            if (!opponentAwayRef.current
                && /opponent to reconnect/i.test(message)
                && Date.now() - lastRejoinRef.current > REJOIN_COOLDOWN_MS) {
                lastRejoinRef.current = Date.now();
                ws.send(JSON.stringify({ type: 'join_game', gameId, userId, role, lineupData }));
            }
        };

        ws.onopen = () => {
            if (!mountedRef.current || wsRef.current !== ws) return;
            setStatus('Connected. Joining game...');
            ws.send(JSON.stringify({ type: 'join_game', gameId, userId, role, lineupData }));
        };

        ws.onmessage = (event) => {
            if (!mountedRef.current || wsRef.current !== ws) return;
            // Anything the server sends proves the socket is alive.
            clearPongTimer();
            const msg = JSON.parse(event.data);
            switch (msg.type) {
                case 'game_state': {
                    const prev = prevGameStateRef.current;
                    const next = msg.state as GameState;
                    isOverRef.current = !!next.isOver;
                    setGameState(next);
                    setMyTurn(msg.turn);
                    // A state an action produced carries runnerMovements, and
                    // that list is the whole answer even when it is empty (a
                    // pinch runner taking a base moves nobody). Only a state
                    // sent on join or rejoin lacks the field; then diff it
                    // against the last state shown, so a play made while
                    // this client was away still animates.
                    const movements = 'runnerMovements' in msg && Array.isArray(msg.runnerMovements)
                        ? msg.runnerMovements
                        : computeRunnerMovements(prev, next);
                    if (movements.length > 0) setPendingMovements(movements);
                    prevGameStateRef.current = next;
                    releaseActionLock();
                    setLoading(false);
                    setStatus('');
                    // States are broadcast when the room's game is set up
                    // (both players have arrived) and after every action
                    // (which the server refuses unless both are connected).
                    // The one exception is undone by the join echo below.
                    setOpponentDisconnected(false);
                    break;
                }
                case 'joined':
                    // Seated: the turn can be offered again on this socket.
                    seatedRef.current = true;
                    reconnectAttemptRef.current = 0;
                    setConn('open');
                    setMyRole(msg.role as PlayerRole);
                    setStatus(`Joined as ${msg.role}. ${msg.players < 2 ? 'Waiting for opponent...' : 'Starting...'}`);
                    // `players` counts this socket too.
                    aloneAtJoinRef.current = msg.players < 2;
                    setOpponentDisconnected(msg.players < 2);
                    break;
                case 'waiting':
                    setStatus(msg.message);
                    setOpponentDisconnected(true);
                    break;
                case 'player_left':
                    aloneAtJoinRef.current = true;
                    setOpponentDisconnected(true);
                    setStatus('Opponent disconnected — waiting for them to reconnect...');
                    break;
                case 'player_joined':
                    if (msg.userId && msg.userId === userId) {
                        // The server echoes a join to the joiner only when
                        // the room already had its game, in which case it
                        // also sent that game's state straight to us — the
                        // exception above. If nobody else was in the room
                        // then and nobody has arrived since, we are alone.
                        if (aloneAtJoinRef.current) setOpponentDisconnected(true);
                        break;
                    }
                    aloneAtJoinRef.current = false;
                    setOpponentDisconnected(false);
                    setStatus('');
                    break;
                case 'action_rejected':
                    onRejected(String(msg.message || ''));
                    break;
                case 'error': {
                    // See the protocol notes in server/index.js.
                    const message = String(msg.message || '');
                    if (msg.fatal === true) {
                        endSession(message);
                    } else if (msg.retryable === true) {
                        // The join failed for a reason that passes (the
                        // database is down or slow). The socket was not
                        // seated: drop it and join again after a delay.
                        ws.onclose = null;
                        ws.close();
                        scheduleReconnect('Could not load the game.', 'Could not load the game.');
                    } else if (msg.fatal === false) {
                        // A notice the session survives.
                        releaseActionLock();
                        if (message) showToast(message, 'err', 4000);
                    } else if (!prevGameStateRef.current) {
                        // A server from before the `fatal` field: before
                        // the first state, an error was a failed join.
                        endSession(message);
                    } else {
                        // ...and once the board was up, it refused one
                        // action ("Not your turn", "Waiting for opponent
                        // to reconnect"), as action_rejected does now.
                        onRejected(message || 'That action is not available right now.');
                    }
                    break;
                }
            }
        };

        ws.onclose = () => {
            if (!mountedRef.current || wsRef.current !== ws) return;
            scheduleReconnect('Connection lost.', 'Unable to reconnect.');
        };

        ws.onerror = () => {
            // onclose will fire after onerror, which handles reconnection
        };
    }, [gameId, showToast, releaseActionLock, clearPongTimer, setOpponentDisconnected]);

    /** Drop whatever socket we have and start a fresh run of reconnect attempts. */
    const reconnectNow = useCallback(() => {
        if (!mountedRef.current || !connDataRef.current || sessionEndedRef.current) return;
        reconnectAttemptRef.current = 0;
        setConn('reconnecting');
        setStatus('Reconnecting...');
        connectWs();
    }, [connectWs]);

    // A socket can die without the browser noticing (phone asleep, Wi-Fi to
    // cellular hand-off): no close event fires and sends vanish. Ping an open
    // socket and replace it if the server does not answer.
    const probeConnection = useCallback(() => {
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN || pongTimerRef.current) return;
        ws.send(JSON.stringify({ type: 'ping' }));
        pongTimerRef.current = setTimeout(() => {
            pongTimerRef.current = null;
            if (mountedRef.current && wsRef.current === ws && !isOverRef.current) reconnectNow();
        }, PONG_TIMEOUT_MS);
    }, [reconnectNow]);

    // The network coming back or the page returning to the foreground is the
    // moment a reconnect is most likely to work, including after the backoff
    // attempts have run out.
    const recoverConnection = useCallback(() => {
        if (!connDataRef.current || isOverRef.current) return;
        const ws = wsRef.current;
        if (!ws || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
            reconnectNow();
        } else {
            probeConnection();
        }
    }, [reconnectNow, probeConnection]);

    useEffect(() => {
        const heartbeat = setInterval(probeConnection, HEARTBEAT_MS);
        const onVisible = () => { if (document.visibilityState === 'visible') recoverConnection(); };
        window.addEventListener('online', recoverConnection);
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            clearInterval(heartbeat);
            window.removeEventListener('online', recoverConnection);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [probeConnection, recoverConnection]);

    useEffect(() => {
        mountedRef.current = true;

        async function init() {
            try {
                const user = await getUser();
                if (!user) throw new Error('Not logged in');

                const game = await getGame(gameId);
                setGameRow(game);
                // Hydrate readyNext from the row's dedicated boolean columns
                setReadyNext({
                    home: !!game.home_ready_next,
                    away: !!game.away_ready_next,
                });
                const role = getMyRole(game, user.id);
                if (!role) throw new Error('Not a participant');

                setMyRole(role);
                setHomeName(game.home_username || 'Home');
                setAwayName(game.away_username || 'Away');

                const lineupId = role === 'home' ? game.home_lineup_id : game.away_lineup_id;
                let lineupData = null;
                if (game.state && game.state[`${role}Lineup`]) {
                    lineupData = game.state[`${role}Lineup`];
                } else if (lineupId) {
                    const lineups = await getLineups();
                    const lineup = lineups.find(l => l.id === lineupId);
                    if (lineup) lineupData = lineup.data;
                }

                if (game.series_id) {
                    try {
                        const seriesId = game.series_id;
                        // For games 2+ in a series, re-sync wins from the finished
                        // games on mount. If the previous game's game-over effect
                        // hasn't committed yet (race), this catches up the stored
                        // home_wins / away_wins so the scoreboard doesn't show 0-0.
                        const series = game.game_number > 1
                            ? await syncSeriesWinsFromGames(seriesId).catch(() => getSeries(seriesId))
                            : await getSeries(seriesId);
                        setSeriesRow(series);
                    } catch (e) { /* series row optional for UI */ }
                }

                // No seriesContext is sent with the join: the server builds
                // its own authoritative one from the game + series rows. Any
                // client-side race (e.g. starter_offset not yet synced) would
                // be harder to recover from there than in the server's
                // DB-read path, which has its own fallbacks.

                // Cache connection data for reconnects
                connDataRef.current = { userId: user.id, role, lineupData };
                connectWs();

            } catch (err: any) {
                if (mountedRef.current) { setError(err.message); setLoading(false); }
            }
        }

        init();

        return () => {
            mountedRef.current = false;
            if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
            if (actionLockTimerRef.current) clearTimeout(actionLockTimerRef.current);
            if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
            if (pongTimerRef.current) clearTimeout(pongTimerRef.current);
            if (wsRef.current) {
                wsRef.current.onclose = null;
                wsRef.current.close();
            }
        };
    }, [gameId, connectWs]);

    // The game has really ended. The extra guards (a winnerId, a lineup)
    // keep a transient state during series game-2 init, where a flag might
    // briefly look over-ish, from counting as a finished game.
    const gameFinished = !!gameState?.isOver && !!gameState.winnerId
        && (gameState.homeTeam?.lineup?.length || 0) > 0;

    // Save stats once the game ends. Stats upsert on (game_id, user_id,
    // card_id) so a repeat save (both players online, reconnect after over,
    // etc.) doesn't duplicate. Small retry on transient errors so a flaky
    // connection at game-end doesn't silently lose stats. Toast the result
    // either way. statsSavedRef makes later states (a rejoin re-sends the
    // final one) a no-op.
    useEffect(() => {
        if (!gameFinished || !gameState || statsSavedRef.current) return;
        statsSavedRef.current = true;
        const finalState = gameState;
        const seriesId = gameRow?.series_id || null;
        (async () => {
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    await saveGameStats(gameId, seriesId, finalState);
                    showToast('Stats saved', 'ok', 2500);
                    return;
                } catch (e: any) {
                    if (attempt === 2) {
                        console.error('Failed to save stats after retries', e);
                        showToast(`Stats save failed: ${e?.message || 'unknown error'}`, 'err');
                    }
                    await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
                }
            }
        })();
    }, [gameFinished, gameState, gameId, gameRow?.series_id, showToast]);

    // Sync the series when a series game ends: wins + reliever history +
    // starter offset in a single call. The server broadcasts the final state
    // before its DB write lands, so the first read can miss this game's
    // result: retry until the tally accounts for every game played so far,
    // otherwise the board keeps offering READY UP on a decided series.
    const finishedSeriesId = gameRow?.series_id;
    const finishedGameNumber = gameRow?.game_number || 1;
    useEffect(() => {
        if (!gameFinished || !finishedSeriesId) return;
        let cancelled = false;
        (async () => {
            for (let attempt = 0; attempt < 5 && !cancelled; attempt++) {
                try {
                    const fresh = await finalizeSeriesGame(finishedSeriesId);
                    if (cancelled) return;
                    setSeriesRow(fresh);
                    if ((fresh.home_wins || 0) + (fresh.away_wins || 0) >= finishedGameNumber) return;
                } catch (e) {
                    console.error(e);
                }
                await new Promise(r => setTimeout(r, 1500));
            }
        })();
        return () => { cancelled = true; };
    }, [gameFinished, finishedSeriesId, finishedGameNumber]);

    // Keep readyNext in sync with the DB's home_ready_next / away_ready_next
    // columns via both realtime AND a 3s poll. The poll is the authoritative
    // source of truth; realtime is a latency optimization that we can't fully
    // trust here (missed events have happened in practice).
    //
    // Only between series games: the flags mean nothing until a series game
    // has ended, and during play the server rewrites this row on every
    // action, so a subscription would re-deliver the whole game state that
    // already arrives over the WebSocket.
    const awaitingNextGame = !!gameState?.isOver && !!gameRow?.series_id;
    useEffect(() => {
        if (!gameId || !awaitingNextGame) return;

        const applyFromDb = (home: boolean, away: boolean) => {
            setReadyNext(prev => {
                const next = { home, away };
                // During a local write, preserve my optimistic value so a
                // reconcile that raced the UPDATE can't flip the button back.
                // Opponent's value is always pulled from the DB.
                if (myRole && Date.now() < readyWriteDeadlineRef.current) {
                    next[myRole] = prev[myRole];
                }
                if (prev.home === next.home && prev.away === next.away) return prev;
                return next;
            });
        };

        const fetchAndApply = async () => {
            const { data, error } = await supabase
                .from('games')
                .select('home_ready_next, away_ready_next')
                .eq('id', gameId)
                .maybeSingle();
            if (!mountedRef.current) return;
            // A failed poll says nothing about the flags. Treating it as
            // "nobody is ready" would un-ready both players and cancel a
            // running advance countdown.
            if (error || !data) return;
            applyFromDb(!!data.home_ready_next, !!data.away_ready_next);
        };

        fetchAndApply();
        const poll = setInterval(fetchAndApply, 3000);

        const ch = supabase
            .channel(`game-row-${gameId}`)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'games', filter: `id=eq.${gameId}` }, () => {
                // Re-fetch rather than read the payload: one small round
                // trip that goes through the same reconcile as the poll.
                fetchAndApply();
            })
            .subscribe();

        return () => { clearInterval(poll); ch.unsubscribe(); };
    }, [gameId, myRole, awaitingNextGame]);

    // Auto-advance when both players are ready for the next game in the series.
    // Hold the advance for 2.5s with a visible countdown so the game-over
    // card stays readable when the other player readies last.
    const [advanceCountdown, setAdvanceCountdown] = useState<number | null>(null);
    // Bumped to re-run the effect below after a failed advance attempt.
    const [advanceRetry, setAdvanceRetry] = useState(0);
    const advanceFailuresRef = useRef(0);
    useEffect(() => {
        if (!readyNext.home || !readyNext.away) {
            setAdvanceCountdown(null);
            advanceFailuresRef.current = 0;
            return;
        }
        if (advancingRef.current) return;
        if (!gameRow?.series_id) return;
        if (!gameState?.isOver) return;
        // Series already decided — nothing to advance to
        if (isSeriesDecided(seriesRow?.best_of || 1, seriesRow?.home_wins || 0, seriesRow?.away_wins || 0)) return;
        if (!gameRow.away_user_id) return; // guarded at ensureNextSeriesGame too; short-circuit

        advancingRef.current = true;
        let n = 2;
        let fired = false;
        setAdvanceCountdown(n);
        const tick = setInterval(() => {
            n -= 1;
            if (n <= 0) {
                clearInterval(tick);
                fired = true;
                setAdvanceCountdown(0);
                (async () => {
                    try {
                        // Finalize series aggregates BEFORE creating the next
                        // game so the server's authoritative init sees fully-
                        // synced starter_offset / reliever_history / wins.
                        // Idempotent — also called on game-over, so this is
                        // a belt-and-suspenders await that closes the race
                        // that otherwise relied on server-side derivation
                        // fallbacks.
                        const fresh = await finalizeSeriesGame(gameRow.series_id!)
                            .catch((e) => { console.error(e); return null; });
                        if (fresh) {
                            setSeriesRow(fresh);
                            // The countdown was started from seriesRow, which
                            // can predate the game that just ended. The
                            // re-synced row is the one to trust.
                            if (isSeriesDecided(fresh.best_of, fresh.home_wins || 0, fresh.away_wins || 0)) {
                                advancingRef.current = false;
                                setAdvanceCountdown(null);
                                return;
                            }
                        }
                        const next = await ensureNextSeriesGame(
                            gameRow.series_id!,
                            (gameRow.game_number || 1) + 1,
                        );
                        window.location.hash = `game/${next.id}`;
                    } catch (e) {
                        // Swallow the "series already advanced by the
                        // other client" path; only log unexpected failures.
                        console.warn('Auto-advance hiccup', e);
                        advancingRef.current = false;
                        setAdvanceCountdown(null);
                        // The usual cause is the finished game's final write
                        // not having reached the DB yet (ensureNextSeriesGame
                        // refuses until it has). Run the countdown again
                        // shortly instead of leaving both players on READY
                        // with nothing happening.
                        if (advanceFailuresRef.current < 3) {
                            advanceFailuresRef.current += 1;
                            setTimeout(() => {
                                if (mountedRef.current) setAdvanceRetry(r => r + 1);
                            }, 2000);
                        } else if (mountedRef.current) {
                            // Out of retries: say so, or both players just
                            // see two READY ticks and nothing happening.
                            // Un-readying and readying again starts over.
                            const reason = e instanceof Error ? e.message : '';
                            showToast(`Could not start the next game. ${reason}`.trim(), 'err');
                        }
                    }
                })();
            } else {
                setAdvanceCountdown(n);
            }
        }, 1000);
        return () => {
            clearInterval(tick);
            // A countdown interrupted before it fired (a player un-readied,
            // or the series row changed underneath it) has not started an
            // advance, so the next run of this effect must be free to start
            // a new one. Once fired, the in-flight advance owns the flag.
            if (!fired) advancingRef.current = false;
        };
    }, [readyNext.home, readyNext.away, gameState?.isOver, gameRow?.series_id, seriesRow?.best_of, seriesRow?.home_wins, seriesRow?.away_wins, advanceRetry]); // eslint-disable-line

    const toggleReadyForNext = useCallback(async () => {
        if (!gameId || !myRole) return;
        const newValue = !readyNext[myRole];
        // Open a grace window BEFORE the optimistic flip so any reconcile
        // fetch that's already in flight honors the optimistic value when
        // its response lands. 3s covers UPDATE round trip + realtime event
        // delivery comfortably; extended again at success so a slow poll
        // response doesn't clobber immediately after.
        readyWriteDeadlineRef.current = Date.now() + 3000;
        setReadyNext(prev => ({ ...prev, [myRole]: newValue }));
        try {
            await setReadyForNextGame(gameId, myRole, newValue);
            // Brief tail so a poll that raced the write can't overwrite.
            readyWriteDeadlineRef.current = Date.now() + 1500;
        } catch (e) {
            console.error('Failed to toggle ready', e);
            readyWriteDeadlineRef.current = 0;
            setReadyNext(prev => ({ ...prev, [myRole]: !newValue }));
        }
    }, [gameId, myRole, readyNext]);

    // Write series.starter_offset as soon as game 1's SP roll has resolved.
    // Reads the Starter-N from the LIVE in-memory state (not Supabase) to
    // avoid racing with the server's saveState, and scans bullpen +
    // archivedPlayers so a mid-game pitching change doesn't lose the
    // originally-rolled starter's number.
    useEffect(() => {
        if (starterOffsetSyncedRef.current) return;
        if (!gameRow?.series_id) return;
        if ((gameRow?.game_number || 1) !== 1) return;
        if (!gameState || gameState.phase === 'sp_roll') return;
        const offset = findGame1StarterNumber(gameState);
        if (!offset) return;
        starterOffsetSyncedRef.current = true;
        updateSeries(gameRow.series_id, { starter_offset: offset }).catch(console.error);
    }, [gameState, gameRow?.series_id, gameRow?.game_number]);

    // Subscribe to series-game inserts so when the opponent creates the next
    // game, this client auto-navigates to it without requiring a click.
    useEffect(() => {
        if (!gameRow?.series_id || !gameState?.isOver) return;
        const myGameNumber = gameRow.game_number || 1;
        const unsub = subscribeToSeriesGames(gameRow.series_id, (newGame) => {
            if (newGame.game_number === myGameNumber + 1) {
                // Just update the hash — App.tsx's hashchange listener picks it
                // up and sets activeGameId, which remounts GamePage via its
                // key= binding. No full page reload, so the music keeps going.
                window.location.hash = `game/${newGame.id}`;
            }
        });
        return unsub;
    }, [gameRow?.series_id, gameRow?.game_number, gameState?.isOver]);

    const handleAction = useCallback((action: GameAction) => {
        const ws = wsRef.current;
        if (ws?.readyState !== WebSocket.OPEN || !seatedRef.current) return;
        // One action per server reply. A second tap inside the round trip
        // would reach the server after the first one has passed the turn and
        // come back as "Not your turn". The lock is released by the next
        // state or rejection; the timer covers actions the server drops
        // without replying (wrong action for the phase).
        if (actionInFlightRef.current) return;
        actionInFlightRef.current = true;
        actionLockTimerRef.current = setTimeout(releaseActionLock, ACTION_LOCK_MS);
        ws.send(JSON.stringify({ type: 'action', action }));
    }, [releaseActionLock]);

    if (error) {
        return (
            <div className="game-page loading">
                <div className="game-error">{error}</div>
                <button onClick={onBack} className="back-btn-simple">Back to Lobby</button>
            </div>
        );
    }

    if (loading || !gameState || !myRole) {
        // Always offer a Back to Lobby escape hatch — easy to get stuck on
        // this screen when waiting for an opponent who isn't coming, or
        // when the WS is still connecting.
        return (
            <div className="game-page loading">
                <div>{status || 'Loading game...'}</div>
                {conn === 'failed' && (
                    <button onClick={reconnectNow} className="back-btn-simple">Try Again</button>
                )}
                <button onClick={onBack} className="back-btn-simple" style={{ marginTop: 20 }}>
                    &larr; Back to Lobby
                </button>
            </div>
        );
    }

    // The server only accepts actions over a live socket, so don't offer the
    // turn while this client is disconnected.
    const connectionLost = !gameState.isOver && (conn === 'reconnecting' || conn === 'failed');
    const isMyTurn = myTurn === myRole && !opponentDisconnected && !connectionLost;

    // series.home_wins / away_wins are the creator's / opponent's wins, but
    // the board labels the record with THIS game's home and away names, and
    // the schedule swaps who is home from game to game.
    const creatorIsHome = !gameRow || !seriesRow || gameRow.home_user_id === seriesRow.home_user_id;
    const creatorWins = seriesRow?.home_wins || 0;
    const opponentWins = seriesRow?.away_wins || 0;

    return (
        <div className="game-page">
            <BoardErrorBoundary onBack={onBack} onReload={() => window.location.reload()}>
                <GameBoard
                    state={gameState}
                    myRole={myRole}
                    isMyTurn={isMyTurn}
                    onAction={handleAction}
                    pendingMovements={pendingMovements}
                    onMovementsConsumed={() => setPendingMovements([])}
                    homeName={homeName}
                    awayName={awayName}
                    seriesInfo={seriesRow ? {
                        gameNumber: gameRow?.game_number || 1,
                        bestOf: seriesRow.best_of,
                        homeWins: creatorIsHome ? creatorWins : opponentWins,
                        awayWins: creatorIsHome ? opponentWins : creatorWins,
                    } : undefined}
                    onExit={onBack}
                    myReadyForNext={myRole ? readyNext[myRole] : false}
                    oppReadyForNext={myRole ? readyNext[myRole === 'home' ? 'away' : 'home'] : false}
                    onToggleReadyForNext={toggleReadyForNext}
                    opponentDisconnected={opponentDisconnected && !gameState.isOver}
                />
            </BoardErrorBoundary>
            {connectionLost && (
                <div className="game-conn-banner" role="status">
                    {conn === 'failed' ? (
                        <>
                            <span>Connection lost.</span>
                            <button onClick={reconnectNow}>RECONNECT</button>
                        </>
                    ) : (
                        <span>Connection lost — reconnecting&hellip;</span>
                    )}
                </div>
            )}
            {/* While this client is offline it cannot know whether the
                opponent is there, so its own connection banner takes over. */}
            {opponentDisconnected && !connectionLost && !gameState.isOver && (
                <DisconnectModal onExit={onBack} />
            )}
            {advanceCountdown !== null && advanceCountdown > 0 && (
                <div style={{
                    position: 'absolute', top: 80, left: '50%', transform: 'translateX(-50%)',
                    background: 'rgba(10,20,40,0.95)', border: '1px solid #d4a018', borderRadius: 8,
                    padding: '8px 16px', zIndex: 2500, color: '#d4a018', fontSize: 13, fontWeight: 600,
                    letterSpacing: 1,
                }}>
                    NEXT GAME IN {advanceCountdown}…
                </div>
            )}
            {toast && (
                <div style={{
                    position: 'fixed', bottom: 16, right: 16, zIndex: 3000,
                    background: toast.kind === 'ok' ? 'rgba(34,197,94,0.95)' : 'rgba(239,68,68,0.95)',
                    color: '#fff', padding: '10px 16px', borderRadius: 6,
                    fontFamily: 'Arial, sans-serif', fontSize: 13, fontWeight: 600,
                    boxShadow: '0 6px 16px rgba(0,0,0,0.5)',
                    // It sits over the action bar on phones: never swallow a tap.
                    maxWidth: 'calc(100vw - 32px)', pointerEvents: 'none',
                }}>
                    {toast.text}
                </div>
            )}
        </div>
    );
}

/** Catches a render error in the board. Without it React unmounts the whole
 *  app and leaves a blank page with no way out; this keeps the page (and its
 *  socket, toasts and banners) and offers a reload, which rejoins the game
 *  from the server's state, or the way back to the lobby. */
class BoardErrorBoundary extends Component<
    { children: ReactNode; onBack: () => void; onReload: () => void },
    { crashed: boolean }
> {
    state = { crashed: false };

    static getDerivedStateFromError() {
        return { crashed: true };
    }

    componentDidCatch(error: Error, info: ErrorInfo) {
        console.error('Game board failed to render', error, info.componentStack);
    }

    render() {
        if (!this.state.crashed) return this.props.children;
        return (
            <div className="game-board-crash" role="alert">
                <div className="game-error">Something went wrong showing the game board.</div>
                <button onClick={this.props.onReload} className="back-btn-simple">Reload</button>
                <button onClick={this.props.onBack} className="back-btn-simple">Back to Lobby</button>
            </div>
        );
    }
}

/** Opponent-disconnect modal that counts up and offers an explicit
 *  "Back to Lobby" after 60s so the game doesn't become a dead-end if
 *  the opponent rage-quits or otherwise never returns. */
function DisconnectModal({ onExit }: { onExit: () => void }) {
    const [elapsed, setElapsed] = useState(0);
    useEffect(() => {
        const t = setInterval(() => setElapsed(e => e + 1), 1000);
        return () => clearInterval(t);
    }, []);
    const canBail = elapsed >= 60;
    return (
        <div style={{
            position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
            // Opaque: the result box behind it showed through at 95%.
            background: '#0a1428', border: '2px solid #d4a018', borderRadius: '10px',
            padding: '20px 30px', zIndex: 2600, textAlign: 'center', minWidth: 280,
        }}>
            <div style={{ color: '#d4a018', fontSize: '16px', fontWeight: 'bold', marginBottom: '8px' }}>Opponent Disconnected</div>
            <div style={{ color: '#8aade0', fontSize: '13px' }}>
                Waiting for them to reconnect&hellip; ({Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')})
            </div>
            <div style={{ color: '#8aade0', fontSize: '13px', marginTop: '8px' }}>
                The game will resume when they return.
            </div>
            {canBail && (
                <button
                    onClick={onExit}
                    style={{
                        marginTop: 14, background: '#3a0a0a', border: '1px solid #e94560',
                        color: '#e94560', padding: '8px 16px', borderRadius: 4, cursor: 'pointer',
                        fontFamily: 'Arial, sans-serif', fontSize: 12, fontWeight: 600, letterSpacing: 1,
                    }}>
                    BACK TO LOBBY
                </button>
            )}
        </div>
    );
}
