import { useState, useEffect, useRef, useCallback } from 'react';
import type { GameRow, SeriesRow } from '../types/game';
import type { SavedLineup } from '../lib/lineups';
import { createGame, getOpenGames, getMyGames, getFinishedSeriesGames, joinGame, selectLineup, markReadyForDraft, deleteGame, subscribeToGame, subscribeToLobby, subscribeToMyGames, getMyRole } from '../lib/games';
import type { GameMode } from '../types/game';
import { createSeries, getSeriesByIds, deleteSeries } from '../lib/series';
import SeriesCard from '../components/lobby/SeriesCard';
import { getLineups } from '../lib/lineups';
import { validateTeam } from '../logic/teamRules';
import { supabase } from '../lib/supabase';
import { getUser } from '../lib/auth';
import './LobbyPage.css';

interface Props {
    onBack: () => void;
    onGameStart: (gameId: string, target?: 'game' | 'draft') => void;
}

/** How often the Open Games list is re-read while it is on screen. */
const OPEN_GAMES_POLL_MS = 5000;

/**
 * Route a game to the right page based on its CURRENT lifecycle phase.
 *
 * DraftPage handles only the pre-play phases of drafted games (drafting /
 * setting_lineup, plus the brief lineup_select transition once both players
 * are ready). In-progress and finished games — even drafted ones — go to
 * GamePage, which knows how to fetch the persisted lineup from state.homeLineup
 * and ship it to the server on join. Sending an in-progress drafted game to
 * DraftPage hangs both clients because DraftPage's join_game payload skips
 * lineupData, and the server's play-state restore needs it.
 */
function targetForGame(g: GameRow): 'game' | 'draft' {
    if (g.mode !== 'draft') return 'game';
    if (g.status === 'drafting' || g.status === 'setting_lineup') return 'draft';
    if (g.status === 'lineup_select' && g.home_ready && g.away_ready) return 'draft';
    return 'game';
}

/** 'Single game' / 'Best of 5'; just 'Series' while the series row is unknown. */
function seriesLabel(g: GameRow, seriesById: Record<string, SeriesRow>): string {
    if (!g.series_id) return 'Single game';
    const bestOf = seriesById[g.series_id]?.best_of;
    return bestOf ? `Best of ${bestOf}` : 'Series';
}

const STATUS_LABEL: Record<string, string> = {
    waiting: 'Waiting for opponent',
    lineup_select: 'Lineup select',
    drafting: 'Drafting',
    setting_lineup: 'Setting lineups',
    in_progress: 'In progress',
    finished: 'Final',
};

/**
 * One status line for a My Games row. A live game reads from my side —
 * "Bot 4 · You 2, knuckles 0" — instead of an away-home score I would
 * have to map myself onto.
 */
function gameStatusLine(game: GameRow, role: 'home' | 'away' | null): string {
    const st = game.state;
    if (game.status === 'in_progress' && st?.inning && role) {
        const me = role === 'home' ? st.score?.home : st.score?.away;
        const them = role === 'home' ? st.score?.away : st.score?.home;
        const oppName = (role === 'home' ? game.away_username : game.home_username) || 'Opponent';
        return `${st.halfInning === 'top' ? 'Top' : 'Bot'} ${st.inning} · You ${me ?? 0}, ${oppName} ${them ?? 0}`;
    }
    return STATUS_LABEL[game.status] ?? game.status.replace(/_/g, ' ');
}

export default function LobbyPage({ onBack, onGameStart }: Props) {
    const [openGames, setOpenGames] = useState<GameRow[]>([]);
    const [myGames, setMyGames] = useState<GameRow[]>([]);
    const [myLineups, setMyLineups] = useState<SavedLineup[]>([]);
    /** seriesId → series row, for tagging series games in the My Games list */
    const [seriesById, setSeriesById] = useState<Record<string, SeriesRow>>({});
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [userId, setUserId] = useState('');

    // Game we're currently in the lineup-select phase for
    const [activeGame, setActiveGame] = useState<GameRow | null>(null);
    // Set to true when we initiate a delete ourselves, so the realtime
    // DELETE handler below doesn't show a "game was cancelled" toast on top
    // of our own intentional cancel.
    const selfDeletingRef = useRef(false);

    useEffect(() => {
        getUser().then((user) => {
            if (user) setUserId(user.id);
        }).catch(() => { /* loadData reports the failure */ });
    }, []);

    /** seriesId → its finished games: the FINAL rows of the series cards. */
    const [seriesFinals, setSeriesFinals] = useState<Record<string, GameRow[]>>({});

    /** What the finals were last read for: which series games exist, in which status. */
    const finalsKeyRef = useRef<string | null>(null);
    const loadSeriesFinals = useCallback(async (mine: GameRow[]) => {
        const ids = Array.from(new Set(mine.map(g => g.series_id).filter(Boolean) as string[]));
        // Finished rows carry the whole game in `state`, and My Games is
        // refreshed on every change to any visible game. Read them again
        // only when a series game appeared, finished or went away.
        const key = mine.filter(g => g.series_id)
            .map(g => `${g.series_id}:${g.game_number}:${g.status}`).sort().join('|');
        if (key === finalsKeyRef.current) return;
        finalsKeyRef.current = key;
        // Decoration only: on a failure the cards keep what they had, and
        // the next change tries again.
        const rows = await getFinishedSeriesGames(ids).catch(() => null);
        if (!rows) { finalsKeyRef.current = null; return; }
        const map: Record<string, GameRow[]> = {};
        for (const g of rows) if (g.series_id) (map[g.series_id] ??= []).push(g);
        setSeriesFinals(map);
    }, []);

    const refreshMyGames = useCallback(async () => {
        try {
            const mine = await getMyGames();
            setMyGames(mine);
            loadSeriesFinals(mine);
            // One request for every series these games belong to. Rows
            // we already hold are replaced, so the cards' records follow
            // games finishing while the lobby is open.
            const seriesIds = Array.from(new Set(mine.map(g => g.series_id).filter(Boolean) as string[]));
            if (seriesIds.length > 0) {
                const rows = await getSeriesByIds(seriesIds);
                setSeriesById(prev => {
                    const map = { ...prev };
                    for (const row of rows) map[row.id] = row;
                    return map;
                });
            }
        } catch { /* ignore transient */ }
    }, [loadSeriesFinals]);

    // Load data
    useEffect(() => {
        // The games table changes on every action of every game this user
        // can see, often several rows at once. Collapse a burst of events
        // into one refetch.
        let refreshTimer: ReturnType<typeof setTimeout> | null = null;
        const scheduleRefresh = () => {
            if (refreshTimer) return;
            refreshTimer = setTimeout(() => { refreshTimer = null; refreshMyGames(); }, 400);
        };

        const loadData = async () => {
            try {
                const [open, mine, lineups] = await Promise.all([
                    getOpenGames(),
                    getMyGames(),
                    getLineups(),
                ]);
                setOpenGames(open);
                setMyGames(mine);
                setMyLineups(lineups);
                loadSeriesFinals(mine);
                // Pre-fetch series data for any games tied to a series
                const seriesIds = Array.from(new Set([...open, ...mine].map(g => g.series_id).filter(Boolean) as string[]));
                if (seriesIds.length > 0) {
                    // Series rows only decorate the list; don't fail the
                    // whole lobby over them (the next refresh retries).
                    const rows = await getSeriesByIds(seriesIds).catch(() => []);
                    const map: Record<string, SeriesRow> = {};
                    for (const row of rows) map[row.id] = row;
                    setSeriesById(map);
                }
            } catch (err: any) {
                setError(err.message);
            } finally {
                setLoading(false);
            }
        };
        loadData();

        // Subscribe to both: open-games (so inserts/deletes appear live) and
        // my-games (so a game deleted by the opponent disappears from my list).
        const lobbyCh = subscribeToLobby(setOpenGames);
        const myCh = subscribeToMyGames(scheduleRefresh);
        return () => {
            if (refreshTimer) clearTimeout(refreshTimer);
            lobbyCh.unsubscribe();
            myCh.unsubscribe();
        };
    }, [refreshMyGames, loadSeriesFinals]);

    // The parent passes a new onGameStart on every render. Reading it through
    // a ref keeps the subscription below tied to the game alone, so it is
    // not torn down and rebuilt each time the app shell re-renders.
    const onGameStartRef = useRef(onGameStart);
    useEffect(() => { onGameStartRef.current = onGameStart; });

    // Subscribe to active game for lineup select + poll as fallback
    const activeGameId = activeGame?.id ?? null;
    useEffect(() => {
        if (!activeGameId) return;

        const handleGameGone = () => {
            if (selfDeletingRef.current) return; // we initiated the cancel
            setError('The other player cancelled this game.');
            setActiveGame(null);
            setSelectedLineup(null);
        };

        // Realtime subscription — updates on UPDATE, kicks out on DELETE
        const channel = subscribeToGame(activeGameId, (updated) => {
            setActiveGame(updated);
            if (updated.home_ready && updated.away_ready && updated.status === 'lineup_select') {
                onGameStartRef.current(updated.id, targetForGame(updated));
            }
        }, handleGameGone);

        // Polling fallback every 3 seconds (Realtime can be unreliable)
        const poll = setInterval(async () => {
            try {
                const { data, error } = await supabase.from('games').select('*').eq('id', activeGameId).maybeSingle();
                if (error) return; // transient
                if (!data) { handleGameGone(); return; }
                setActiveGame(data);
                if (data.home_ready && data.away_ready && data.status === 'lineup_select') {
                    onGameStartRef.current(data.id, targetForGame(data));
                }
            } catch (e) { /* ignore */ }
        }, 3000);

        return () => {
            channel.unsubscribe();
            clearInterval(poll);
        };
    }, [activeGameId]);

    // The realtime subscription cannot be relied on to take a game off the
    // Open Games list: a joined game stops matching its status filter (and
    // stops being readable by anyone but its two players), and a delete
    // event carries no status to match. So the list is also re-read on a
    // timer while it is showing, and when the tab comes back into view.
    useEffect(() => {
        if (activeGameId) return;
        const refetch = () => {
            if (document.visibilityState !== 'visible') return;
            getOpenGames().then(setOpenGames).catch(() => { /* keep the list; the next round retries */ });
        };
        const poll = setInterval(refetch, OPEN_GAMES_POLL_MS);
        document.addEventListener('visibilitychange', refetch);
        return () => {
            clearInterval(poll);
            document.removeEventListener('visibilitychange', refetch);
        };
    }, [activeGameId]);

    const [selectedLineup, setSelectedLineup] = useState<SavedLineup | null>(null);
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [createBestOf, setCreateBestOf] = useState(1);
    const [createPassword, setCreatePassword] = useState('');
    const [createMode, setCreateMode] = useState<GameMode>('lineup');

    const handleCreate = async (bestOf: number, password?: string, mode: GameMode = 'lineup') => {
        setError('');
        try {
            setShowCreateModal(false);
            setCreateBestOf(1);
            setCreatePassword('');
            setCreateMode('lineup');
            const pw = password && password.trim() ? password.trim() : undefined;
            if (bestOf === 1) {
                const game = await createGame(pw, mode);
                setActiveGame(game);
            } else {
                const { game, series } = await createSeries(bestOf, pw, mode);
                setSeriesById(prev => ({ ...prev, [series.id]: series }));
                setActiveGame(game);
            }
        } catch (err: any) {
            setError(err.message);
        }
    };

    const handleReadyForDraft = async () => {
        if (!activeGame || !userId) return;
        const role = getMyRole(activeGame, userId);
        if (!role) return;
        setError('');
        try {
            await markReadyForDraft(activeGame.id, role);
            const { data } = await supabase.from('games').select('*').eq('id', activeGame.id).single();
            if (data) {
                setActiveGame(data);
                if (data.home_ready && data.away_ready) {
                    // For draft games: route to the draft page, NOT the game page.
                    // Without this, the player who readies second ends up on
                    // GamePage staring at a "Joined as home..." status.
                    onGameStart(data.id, data.mode === 'draft' ? 'draft' : 'game');
                }
            }
        } catch (err: any) {
            setError(err.message);
        }
    };

    /** A password-protected game asks in an in-app dialog first; a wrong
     *  guess keeps the dialog open with the reason inside it. */
    const [passwordPrompt, setPasswordPrompt] = useState<{ game: GameRow; value: string; wrong: boolean } | null>(null);

    const handleJoin = (game: GameRow) => {
        setError('');
        if (game.password) {
            setPasswordPrompt({ game, value: '', wrong: false });
            return;
        }
        joinOpenGame(game);
    };

    const submitPassword = () => {
        if (!passwordPrompt) return;
        // Passwords are trimmed when a game is created; a stray space from
        // the phone keyboard should not lock anyone out.
        if (passwordPrompt.value.trim() !== passwordPrompt.game.password) {
            setPasswordPrompt({ ...passwordPrompt, wrong: true });
            return;
        }
        const game = passwordPrompt.game;
        setPasswordPrompt(null);
        joinOpenGame(game);
    };

    const joinOpenGame = async (game: GameRow) => {
        try {
            const updated = await joinGame(game.id);
            setActiveGame(updated);
        } catch (err: any) {
            setError(err?.message || 'Failed to join');
            // The row is likely gone — drop it from the open list immediately
            // so the user doesn't click the same stale entry again.
            setOpenGames(prev => prev.filter(g => g.id !== game.id));
            // And refetch in case the realtime subscription missed the delete.
            getOpenGames().then(setOpenGames).catch(() => { /* ignore */ });
        }
    };

    const handleSelectLineup = async (lineup: SavedLineup) => {
        if (!activeGame || !userId) return;
        const role = getMyRole(activeGame, userId);
        if (!role) return;
        setError('');
        try {
            await selectLineup(activeGame.id, role, lineup.id, lineup.name, lineup.data);
            // Refresh
            const { data } = await supabase.from('games').select('*').eq('id', activeGame.id).single();
            if (data) {
                setActiveGame(data);
                if (data.home_ready && data.away_ready) {
                    onGameStart(data.id);
                }
            }
        } catch (err: any) {
            setError(err.message);
        }
    };

    /** Back to the game list. The game itself is left alone: it stays
     *  under My Games (Continue / Delete) until it is played or cancelled. */
    const handleLeaveToLobby = () => {
        setError('');
        setActiveGame(null);
        setSelectedLineup(null);
        refreshMyGames();
    };

    /** Delete the game (host only). Nothing is lost while nobody has joined;
     *  once an opponent is in, it goes for them too, so that asks first. */
    const handleCancelGame = async () => {
        if (activeGame && activeGame.status !== 'waiting'
            && !confirm('Cancel this game? It will be deleted for both players.')) return;
        setError('');
        if (activeGame) {
            const game = activeGame;
            selfDeletingRef.current = true;
            try {
                await deleteGame(game.id);
                // Don't wait for the realtime DELETE to drop it from the list.
                setMyGames(prev => prev.filter(g => g.id !== game.id));
            } catch (err: any) {
                // The game still exists, so don't leave the user believing
                // it was cancelled. It stays reachable under My Games. The
                // reason is deleteGame's own: a network failure is worth
                // retrying, a refused delete says it was not permitted.
                setError(err?.message || 'Could not cancel the game.');
            }
            // Clear shortly after — long enough for the realtime DELETE
            // handler to no-op, short enough not to swallow a truly
            // opponent-initiated cancel later in the session.
            setTimeout(() => { selfDeletingRef.current = false; }, 2000);
        }
        setActiveGame(null);
        setSelectedLineup(null);
    };

    const handleResumeGame = (game: GameRow) => {
        setError('');
        // Series games 2+ are pre-populated with both lineups + both ready=true
        // by ensureNextSeriesGame. Skip the lineup-select UI in that case and
        // go straight into the game.
        if (game.status === 'lineup_select' && game.home_ready && game.away_ready) {
            onGameStart(game.id, targetForGame(game));
            return;
        }
        if (game.status === 'drafting' || game.status === 'setting_lineup') {
            onGameStart(game.id, 'draft');
            return;
        }
        if (game.status === 'waiting' || game.status === 'lineup_select') {
            // Back into the waiting-for-opponent / lineup-select view, which
            // also carries the Cancel button for a game nobody has joined.
            setActiveGame(game);
        } else if (game.status === 'finished' && game.series_id) {
            // Finished series game awaiting next-game.
            onGameStart(game.id, targetForGame(game));
        } else if (game.status === 'in_progress') {
            onGameStart(game.id, targetForGame(game));
        }
    };

    const formatTime = (d: string) => {
        const date = new Date(d);
        const mins = Math.floor((Date.now() - date.getTime()) / 60000);
        if (mins < 1) return 'just now';
        if (mins < 60) return `${mins}m ago`;
        return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    };

    // Shown on both views. It stays until dismissed or until the next thing
    // the user does, which clears it before trying.
    const errorBanner = error && (
        <div className="lobby-error" role="alert">
            <span>{error}</span>
            <button className="lobby-error-dismiss" onClick={() => setError('')} aria-label="Dismiss">✕</button>
        </div>
    );

    // Lineup selection view
    if (activeGame) {
        const role = getMyRole(activeGame, userId);
        const myReady = role === 'home' ? activeGame.home_ready : activeGame.away_ready;
        const oppReady = role === 'home' ? activeGame.away_ready : activeGame.home_ready;
        const oppUsername = role === 'home' ? activeGame.away_username : activeGame.home_username;
        const waiting = activeGame.status === 'waiting';
        const isDraft = activeGame.mode === 'draft';
        // Only the host can delete a game (row-level security).
        const isHost = activeGame.home_user_id === userId;
        const cancelButton = isHost && (
            <button className="lobby-cancel-game" onClick={handleCancelGame}>Cancel game</button>
        );

        // Nothing is being selected before a draft: you are ready or not.
        const notReadyLabel = isDraft ? 'Not ready' : 'Selecting...';

        const headerLabel = waiting
            ? 'Waiting for Opponent'
            : isDraft ? 'Ready to Draft' : 'Select Lineup';

        return (
            <div className="lobby-page">
                <div className="lobby-container">
                    <div className="lobby-header">
                        <button className="lobby-back" onClick={handleLeaveToLobby}>&larr; Lobby</button>
                        <h1>{headerLabel}{isDraft && <span style={{ fontSize: 14, color: '#8aade0', marginLeft: 12 }}>DRAFT MODE</span>}</h1>
                        <div />
                    </div>

                    {errorBanner}

                    {waiting && (
                        <div className="lobby-waiting">
                            <div className="waiting-spinner" />
                            <p>Waiting for another player to join...</p>
                            {/* What the host set up, and the password to pass on. */}
                            <p className="waiting-settings">
                                {[
                                    seriesLabel(activeGame, seriesById),
                                    isDraft ? 'Draft' : 'Lineup',
                                    activeGame.password ? `Password: ${activeGame.password}` : 'Public',
                                ].join(' · ')}
                            </p>
                            {cancelButton}
                        </div>
                    )}

                    {!waiting && (
                        <>
                            <div className="lobby-matchup">
                                <div className={`matchup-player ${myReady ? 'ready' : ''}`}>
                                    <span className="matchup-label">You</span>
                                    {myReady
                                        ? <span className="matchup-lineup">{role === 'home' ? activeGame.home_lineup_name : activeGame.away_lineup_name}</span>
                                        : selectedLineup && <span className="matchup-lineup">{selectedLineup.name}</span>}
                                    <span className={`matchup-status ${myReady ? 'ready' : ''}`}>
                                        {myReady ? 'Ready' : selectedLineup ? 'Tap READY' : notReadyLabel}
                                    </span>
                                </div>
                                <span className="matchup-vs">VS</span>
                                <div className={`matchup-player ${oppReady ? 'ready' : ''}`}>
                                    <span className="matchup-label">{oppUsername || 'Opponent'}</span>
                                    {oppReady && <span className="matchup-lineup">{role === 'home' ? activeGame.away_lineup_name : activeGame.home_lineup_name}</span>}
                                    <span className={`matchup-status ${oppReady ? 'ready' : ''}`}>{oppReady ? 'Ready' : notReadyLabel}</span>
                                </div>
                            </div>

                            {!myReady && isDraft && (
                                <div className="lineup-picker" style={{ textAlign: 'center', padding: '32px 24px' }}>
                                    <h2>Snake Draft</h2>
                                    <p style={{ color: 'var(--text-dim)', maxWidth: 480, margin: '8px auto 12px', lineHeight: 1.5 }}>
                                        Each player drafts 20 cards from the full pool: 9 hitters, 4 starters, and 7 flex slots
                                        (relievers + bench, in any combination), in snake order. Lineup, batting order, and
                                        SP rotation are set after the draft.
                                    </p>
                                    <p className="draft-first-pick">
                                        {role === 'home' ? 'You pick first.' : `${oppUsername || 'Your opponent'} picks first.`}
                                    </p>
                                    <button
                                        className="lobby-create"
                                        style={{ padding: '12px 36px', fontSize: 16 }}
                                        onClick={handleReadyForDraft}
                                    >READY FOR DRAFT</button>
                                </div>
                            )}

                            {!myReady && !isDraft && (
                                <div className="lineup-picker">
                                    <h2>Choose Your Lineup</h2>
                                    {myLineups.length === 0 && (
                                        <p className="no-lineups">No saved lineups. Go back and create one first.</p>
                                    )}
                                    <div className="lineup-picker-grid">
                                        {/* Pre-compute validation for sort, then put playable lineups first
                                            so the user doesn't have to scan past invalid ones to find a
                                            usable team. Within each group, the original updated_at order
                                            from getLineups() is preserved (stable sort). */}
                                        {[...myLineups]
                                            .map(l => ({ l, v: l.data?.slots ? validateTeam(l.data) : { valid: false, errors: ['Empty lineup'], warnings: [], totalPoints: 0, playerCount: 0 } }))
                                            .sort((a, b) => Number(b.v.valid) - Number(a.v.valid))
                                            .map(({ l: lineup, v: validation }) => {
                                            const count = lineup.data?.slots?.length || 0;
                                            const isSelected = selectedLineup?.id === lineup.id;
                                            return (
                                                <button
                                                    key={lineup.id}
                                                    className={`lineup-pick-btn ${isSelected ? 'selected' : ''} ${validation.valid ? '' : 'invalid'} ${validation.valid && validation.warnings.length > 0 ? 'warned' : ''}`}
                                                    onClick={() => validation.valid ? setSelectedLineup(isSelected ? null : lineup) : undefined}
                                                    disabled={!validation.valid}
                                                >
                                                    <span className="pick-main">
                                                        <span className="pick-name">
                                                            <span className="pick-glyph">
                                                                {isSelected ? '\u2713' : validation.valid ? '\u25CB' : '\u2717'}
                                                            </span>
                                                            {lineup.name}
                                                        </span>
                                                        <span className="pick-meta">{count} players {'\u2022'} {validation.totalPoints.toLocaleString()} pts</span>
                                                    </span>
                                                    {/* The reason is what the row is for: full strength,
                                                        on its own line. Only the name and counts dim. */}
                                                    {!validation.valid && (
                                                        <span className="pick-reason">
                                                            Can't play {'\u2014'} {validation.errors[0] || 'invalid'}
                                                            {validation.errors.length > 1 && ` (+${validation.errors.length - 1} more)`}
                                                        </span>
                                                    )}
                                                    {/* Playable, but saved by an older builder
                                                        with something to tidy up. */}
                                                    {validation.valid && validation.warnings.length > 0 && (
                                                        <span className="pick-warning">
                                                            {validation.warnings[0]}
                                                            {validation.warnings.length > 1 && ` (+${validation.warnings.length - 1} more)`}
                                                        </span>
                                                    )}
                                                </button>
                                            );
                                        })}
                                    </div>
                                    {/* Pinned to the bottom of the screen, so READY is in
                                        reach right after tapping a lineup however long the
                                        list is. */}
                                    {selectedLineup && (
                                        <div className="lineup-ready-bar">
                                            <button
                                                className="lineup-ready-btn"
                                                onClick={() => handleSelectLineup(selectedLineup)}
                                            >READY</button>
                                            <button
                                                className="lineup-deselect-btn"
                                                onClick={() => setSelectedLineup(null)}
                                            >Deselect</button>
                                        </div>
                                    )}
                                </div>
                            )}

                            {myReady && !oppReady && (
                                <div className="lobby-waiting">
                                    <div className="waiting-spinner" />
                                    <p>{isDraft ? 'Waiting for opponent to ready up for the draft...' : 'Waiting for opponent to select lineup...'}</p>
                                </div>
                            )}

                            {cancelButton && <div className="lobby-cancel-row">{cancelButton}</div>}
                        </>
                    )}
                </div>
            </div>
        );
    }

    return (
        <div className="lobby-page">
            <div className="lobby-container">
                <div className="lobby-header">
                    <button className="lobby-back" onClick={onBack}>&larr; Back</button>
                    <h1>Game Lobby</h1>
                    <button className="lobby-create" onClick={() => setShowCreateModal(true)}>Create Game</button>
                </div>

                {showCreateModal && (
                    <div className="create-modal-overlay" onClick={() => setShowCreateModal(false)}>
                        <div className="create-modal" onClick={e => e.stopPropagation()}>
                            <h2 className="create-modal-title">CREATE GAME</h2>

                            <div className="create-modal-section">
                                <label className="create-modal-label">Series Type</label>
                                <div className="create-modal-series-row">
                                    {[{ v: 1, l: 'Single Game' }, { v: 3, l: 'Best of 3' }, { v: 5, l: 'Best of 5' }, { v: 7, l: 'Best of 7' }].map(opt => (
                                        <button
                                            key={opt.v}
                                            className={`create-modal-series-btn ${createBestOf === opt.v ? 'active' : ''}`}
                                            onClick={() => setCreateBestOf(opt.v)}
                                        >{opt.l}</button>
                                    ))}
                                </div>
                            </div>

                            <div className="create-modal-section">
                                <label className="create-modal-label">Lineup</label>
                                <div className="create-modal-series-row">
                                    {([
                                        { v: 'lineup' as GameMode, l: 'Pick a Lineup' },
                                        { v: 'draft' as GameMode, l: 'Draft Teams' },
                                    ]).map(opt => (
                                        <button
                                            key={opt.v}
                                            className={`create-modal-series-btn ${createMode === opt.v ? 'active' : ''}`}
                                            onClick={() => setCreateMode(opt.v)}
                                        >{opt.l}</button>
                                    ))}
                                </div>
                                {createMode === 'draft' && (
                                    <p style={{ color: 'var(--text-dim)', fontSize: 12, marginTop: 8, lineHeight: 1.4 }}>
                                        Both players draft 20 cards each from the full pool. Lineup is set after the draft.
                                    </p>
                                )}
                            </div>

                            <div className="create-modal-section">
                                <label className="create-modal-label">Password (optional)</label>
                                <input
                                    type="text"
                                    className="create-modal-input"
                                    placeholder="Leave empty for public game"
                                    value={createPassword}
                                    onChange={e => setCreatePassword(e.target.value)}
                                />
                            </div>

                            <p className="create-modal-note">
                                Ruleset: Advanced. Card-year restrictions and other rulesets are coming soon.
                            </p>

                            <div className="create-modal-actions">
                                <button className="create-modal-create-btn" onClick={() => handleCreate(createBestOf, createPassword, createMode)}>CREATE</button>
                                <button className="create-modal-cancel" onClick={() => setShowCreateModal(false)}>Cancel</button>
                            </div>
                        </div>
                    </div>
                )}

                {passwordPrompt && (
                    <div className="create-modal-overlay" onClick={() => setPasswordPrompt(null)}>
                        <form
                            className="create-modal join-password-modal"
                            onClick={e => e.stopPropagation()}
                            onSubmit={e => { e.preventDefault(); submitPassword(); }}
                        >
                            <h2 className="create-modal-title">PASSWORD</h2>
                            <p className="join-password-host">
                                {passwordPrompt.game.home_username || 'This host'}'s game is password-protected.
                            </p>
                            <input
                                type="text"
                                className="create-modal-input join-password-input"
                                aria-label="Game password"
                                placeholder="Enter password"
                                autoFocus
                                autoComplete="off"
                                autoCapitalize="off"
                                autoCorrect="off"
                                spellCheck={false}
                                value={passwordPrompt.value}
                                onChange={e => setPasswordPrompt({ ...passwordPrompt, value: e.target.value, wrong: false })}
                            />
                            {passwordPrompt.wrong && (
                                <p className="join-password-error" role="alert">Incorrect password. Try again.</p>
                            )}
                            <div className="create-modal-actions">
                                <button type="submit" className="create-modal-create-btn">JOIN</button>
                                <button type="button" className="create-modal-cancel" onClick={() => setPasswordPrompt(null)}>Cancel</button>
                            </div>
                        </form>
                    </div>
                )}

                {errorBanner}

                {/* My active games — grouped by series, standalone below */}
                {myGames.length > 0 && (
                    <div className="lobby-section">
                        <h2>My Games</h2>
                        {(() => {
                            const seriesGroups: Record<string, GameRow[]> = {};
                            const standalone: GameRow[] = [];
                            for (const g of myGames) {
                                if (g.series_id) {
                                    (seriesGroups[g.series_id] ??= []).push(g);
                                } else {
                                    standalone.push(g);
                                }
                            }
                            const seriesIds = Object.keys(seriesGroups).sort((a, b) => {
                                const la = Math.max(...seriesGroups[a].map(g => new Date(g.updated_at).getTime()));
                                const lb = Math.max(...seriesGroups[b].map(g => new Date(g.updated_at).getTime()));
                                return lb - la;
                            });
                            const pickResumeTarget = (games: GameRow[]): GameRow | null => {
                                const sorted = [...games].sort((a, b) => b.game_number - a.game_number);
                                return sorted.find(g => g.status === 'in_progress')
                                    ?? sorted.find(g => g.status === 'finished' && g.series_id)
                                    ?? sorted.find(g => g.status === 'lineup_select')
                                    ?? sorted[0]
                                    ?? null;
                            };
                            return (
                                <>
                                    {seriesIds.map(sid => {
                                        const series = seriesById[sid];
                                        // `games` are the ones to act on (Resume picks among
                                        // them); the card also lists the series' earlier finals.
                                        const games = seriesGroups[sid];
                                        const shown = [
                                            ...(seriesFinals[sid] ?? []).filter(f => !games.some(g => g.id === f.id)),
                                            ...games,
                                        ];
                                        if (!series) return null;
                                        return (
                                            <SeriesCard
                                                key={sid}
                                                series={series}
                                                games={shown}
                                                userId={userId}
                                                onResumeSeries={() => {
                                                    const target = pickResumeTarget(games);
                                                    if (target) handleResumeGame(target);
                                                }}
                                                onDeleteSeries={async () => {
                                                    if (!confirm(`Delete this entire series (${shown.length} game${shown.length === 1 ? '' : 's'})? All associated stats will be removed.`)) return;
                                                    setError('');
                                                    try {
                                                        await deleteSeries(sid);
                                                        setMyGames(prev => prev.filter(g => g.series_id !== sid));
                                                        setSeriesById(prev => {
                                                            const next = { ...prev };
                                                            delete next[sid];
                                                            return next;
                                                        });
                                                    } catch (err: any) {
                                                        setError(err.message);
                                                    }
                                                }}
                                            />
                                        );
                                    })}
                                    {standalone.length > 0 && (
                                        <div className="lobby-games">
                                            {standalone.map(game => {
                                                const role = getMyRole(game, userId);
                                                const isCreator = game.home_user_id === userId;
                                                return (
                                                    <div key={game.id} className="game-row">
                                                        <div className="game-info">
                                                            <span className="game-opponent">
                                                                {role === 'away'
                                                                    ? `@ ${game.home_username || 'Home'}`
                                                                    : game.status === 'waiting'
                                                                        ? 'Open game'
                                                                        : `vs ${game.away_username || 'Away'}`
                                                                }
                                                            </span>
                                                            <span className={`game-status status-${game.status}`}>{gameStatusLine(game, role)}</span>
                                                        </div>
                                                        <div className="game-actions">
                                                            <button className="game-resume" onClick={() => handleResumeGame(game)}>
                                                                {game.status === 'in_progress' ? 'Resume' : 'Continue'}
                                                            </button>
                                                            {isCreator && (
                                                                <button className="game-delete" onClick={async () => {
                                                                    if (confirm('Delete this game?')) {
                                                                        setError('');
                                                                        try {
                                                                            await deleteGame(game.id);
                                                                            setMyGames(prev => prev.filter(g => g.id !== game.id));
                                                                        } catch (err: any) {
                                                                            setError(err.message);
                                                                        }
                                                                    }
                                                                }}>Delete</button>
                                                            )}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </>
                            );
                        })()}
                    </div>
                )}

                {/* Open games to join */}
                <div className="lobby-section">
                    <h2>Open Games</h2>
                    {loading && <p className="lobby-loading">Loading...</p>}
                    {!loading && openGames.length === 0 && (
                        <p className="lobby-empty">No open games. Create one!</p>
                    )}
                    <div className="lobby-games">
                        {openGames.map(game => (
                            <div key={game.id} className="game-row">
                                <div className="game-info">
                                    <span className="game-host">
                                        {game.password && <span className="game-lock" title="Password protected">&#x1F512; </span>}
                                        {game.home_username}
                                    </span>
                                    {/* What joining commits you to, before you join. */}
                                    <span className="game-meta">
                                        <span className={`game-chip ${game.mode === 'draft' ? 'draft' : ''}`}>
                                            {game.mode === 'draft' ? 'Draft' : 'Lineup'}
                                        </span>
                                        <span className="game-chip">{seriesLabel(game, seriesById)}</span>
                                        <span className="game-time">{formatTime(game.created_at)}</span>
                                    </span>
                                </div>
                                <button className="game-join" onClick={() => handleJoin(game)}>Join</button>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}
