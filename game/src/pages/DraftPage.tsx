import { useState, useEffect, useRef, useCallback, useMemo, memo } from 'react';
import type { Card, HitterCard } from '../types/cards';
import type { DraftState, DraftBucket } from '../types/draft';
import type { PlayerRole } from '../types/game';
import type { Team, RosterSlot } from '../types/team';
import { getGame, getMyRole, GAME_SERVER_URL } from '../lib/games';
import { getUser } from '../lib/auth';
import { loadCards } from '../data/cardData';
import { teamEligibility, hitterFitsSlot, effectiveCost, type EligibilityResult } from '../logic/draftConstraints';
import { STARTER_HITTER_CAP, STARTER_PITCHER_CAP, FLEX_CAP } from '../types/draft';
import { DEFAULT_FILTERS, getFilterOptions, filterCards, type FilterState } from '../data/filters';
import FilterBar from '../components/catalog/FilterBar';
import CardTooltip from '../components/cards/CardTooltip';
import './DraftPage.css';

const MAX_RECONNECT_ATTEMPTS = 10;
const RECONNECT_BASE_DELAY = 1000;
const HOVER_DELAY_MS = 400;
/** How long a refused action stays on screen before the notice clears itself. */
const REJECTION_NOTICE_MS = 5000;
/** Where the app switches to its phone layout (and CardTooltip to an overlay). */
const PHONE_LAYOUT = '(max-width: 899px)';

interface Props {
    gameId: string;
    onBack: () => void;
    onPlayStart: (gameId: string) => void; // called when status flips to in_progress
}

export default function DraftPage({ gameId, onBack, onPlayStart }: Props) {
    const [allCards, setAllCards] = useState<Card[]>([]);
    const [cardsLoaded, setCardsLoaded] = useState(false);

    const [myRole, setMyRole] = useState<PlayerRole | null>(null);
    const [draftState, setDraftState] = useState<DraftState | null>(null);
    const [turn, setTurn] = useState<PlayerRole | null>(null);
    /** Could not enter the draft at all (not logged in, not a participant, no such game). */
    const [error, setError] = useState('');
    /** Something the server refused or that could not be sent. The draft carries on. */
    const [notice, setNotice] = useState('');
    const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    /** What the connection is doing, for the loading screen and the reconnect banner. */
    const [status, setStatus] = useState('Connecting…');
    /** The server has confirmed our join on the current socket. */
    const [connected, setConnected] = useState(false);
    const [reconnectFailed, setReconnectFailed] = useState(false);
    const [opponentDisconnected, setOpponentDisconnected] = useState(false);
    // Only this player's lineup is kept: once the opponent has submitted,
    // the server leaves theirs out of everything it sends until play starts.
    const [settingLineup, setSettingLineup] = useState<{
        myLineup: Team;
        homeSubmitted: boolean;
        awaySubmitted: boolean;
    } | null>(null);
    /** A lineup has been sent and the server has not answered it yet. */
    const [submitPending, setSubmitPending] = useState(false);

    const [filters, setFilters] = useState<FilterState>({ ...DEFAULT_FILTERS });
    const [pendingCard, setPendingCard] = useState<{ card: Card; buckets: DraftBucket[] } | null>(null);

    const wsRef = useRef<WebSocket | null>(null);
    const mountedRef = useRef(true);
    const reconnectAttemptRef = useRef(0);
    const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const connDataRef = useRef<{ userId: string; role: PlayerRole } | null>(null);
    /** The current socket's join has been accepted ('joined'); until then the server would refuse an action on it. */
    const seatedRef = useRef(false);
    /**
     * The server ended this session with a fatal 'error' (a join that can
     * never succeed, or this seat taken by another tab). Nothing may
     * reconnect after that: a new socket would take the seat back from the
     * other tab, which would then do the same, in a loop.
     */
    const sessionEndedRef = useRef(false);
    /** pickIndex of the last draft state received; null until the first one. */
    const lastPickIndexRef = useRef<number | null>(null);

    // The parent passes a new onPlayStart function on every render. Reading it
    // through a ref keeps connectWs, and so the socket effect below, from
    // depending on it: otherwise any re-render of the app shell would close
    // the socket and rejoin, which the opponent sees as a disconnect.
    const onPlayStartRef = useRef(onPlayStart);
    useEffect(() => { onPlayStartRef.current = onPlayStart; });

    useEffect(() => {
        loadCards().then(({ all }) => {
            setAllCards(all);
            setCardsLoaded(true);
        }).catch((err) => {
            console.error('Failed to load card data', err);
            setError('Could not load the card data. Check your connection and try again.');
        });
    }, []);

    /**
     * Show a notice, or clear it with ''. With a lifetime it clears itself;
     * without one it stays until dismissed or until the draft moves on.
     */
    const showNotice = useCallback((message: string, lifetimeMs?: number) => {
        if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
        setNotice(message);
        if (message && lifetimeMs) {
            noticeTimerRef.current = setTimeout(() => {
                noticeTimerRef.current = null;
                setNotice('');
            }, lifetimeMs);
        }
    }, []);
    useEffect(() => () => { if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current); }, []);

    // ----- WebSocket -----

    /** Send a draft action if the server has seated the current socket. Returns whether it went out. */
    const sendAction = useCallback((action: object): boolean => {
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN || !seatedRef.current) return false;
        ws.send(JSON.stringify({ type: 'action', action }));
        return true;
    }, []);

    const connectWs = useCallback(() => {
        if (!connDataRef.current || !mountedRef.current || sessionEndedRef.current) return;
        const { userId, role } = connDataRef.current;
        if (wsRef.current) {
            wsRef.current.onclose = null;
            wsRef.current.close();
        }
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
        const ws = new WebSocket(GAME_SERVER_URL);
        wsRef.current = ws;
        seatedRef.current = false;

        /**
         * This socket is finished without a seat: try again after a backoff
         * delay, and give up (leaving the Reconnect button) after
         * MAX_RECONNECT_ATTEMPTS tries in a row. Only a successful join
         * resets the count, so a server that takes the socket but keeps
         * failing the join cannot keep this page retrying forever.
         */
        const scheduleReconnect = (lead: string) => {
            seatedRef.current = false;
            setConnected(false);
            // Whether a lineup sent just before the drop arrived is unknown;
            // rejoining brings the answer.
            setSubmitPending(false);
            const attempt = reconnectAttemptRef.current;
            if (attempt < MAX_RECONNECT_ATTEMPTS) {
                const delay = Math.min(RECONNECT_BASE_DELAY * Math.pow(2, attempt), 15000);
                reconnectAttemptRef.current = attempt + 1;
                setStatus(`${lead} — reconnecting in ${Math.round(delay / 1000)}s… (${attempt + 1}/${MAX_RECONNECT_ATTEMPTS})`);
                reconnectTimerRef.current = setTimeout(() => {
                    if (mountedRef.current) connectWs();
                }, delay);
            } else {
                setStatus(`${lead}.`);
                setReconnectFailed(true);
            }
        };

        ws.onopen = () => {
            if (!mountedRef.current || wsRef.current !== ws) return;
            setStatus('Joining draft…');
            ws.send(JSON.stringify({ type: 'join_game', gameId, userId, role }));
            // READY_FOR_DRAFT is sent on 'draft_waiting' below — sending it now
            // races the server's mode-detection.
        };

        // Opponent presence. The server pauses the draft (rejects every action)
        // unless both players are connected, and it only says so in passing:
        //   - 'joined' carries the head count at the moment we joined;
        //   - 'player_left' is the opponent going away;
        //   - 'player_joined' goes to the whole room, so it is the opponent
        //     arriving only when the id is not our own;
        //   - 'draft_ready_update' means the opponent readied up, which the
        //     server only accepts with both players present.
        // A state message by itself says nothing about presence (the server
        // also sends the current state to a player who joins alone), but one
        // that shows an action went through does: a pick counted since the
        // last state we saw, or a lineup submission. Those keep a missed
        // signal from leaving the page paused while the draft moves on.
        ws.onmessage = (event) => {
            if (!mountedRef.current || wsRef.current !== ws) return;
            const msg = JSON.parse(event.data);
            switch (msg.type) {
                case 'joined':
                    seatedRef.current = true;
                    reconnectAttemptRef.current = 0;
                    setMyRole(msg.role as PlayerRole);
                    setConnected(true);
                    setReconnectFailed(false);
                    setOpponentDisconnected(msg.players < 2);
                    setStatus(msg.players < 2 ? 'Waiting for opponent to join…' : 'Connected.');
                    break;
                case 'draft_waiting': {
                    // Readying up alone is rejected by the server. When the
                    // opponent arrives and readies up, 'draft_ready_update'
                    // below sends ours.
                    const alone = msg.players < 2;
                    setOpponentDisconnected(alone);
                    setStatus(alone ? 'Waiting for opponent to join…' : 'Waiting for both players to ready up…');
                    if (!alone) sendAction({ type: 'READY_FOR_DRAFT' });
                    break;
                }
                case 'draft_ready_update':
                    setOpponentDisconnected(false);
                    setStatus('Waiting for both players to ready up…');
                    if (!msg.ready?.[role]) sendAction({ type: 'READY_FOR_DRAFT' });
                    break;
                case 'draft_state':
                    if (lastPickIndexRef.current !== null && msg.state.pickIndex > lastPickIndexRef.current) {
                        setOpponentDisconnected(false);
                    }
                    lastPickIndexRef.current = msg.state.pickIndex;
                    setDraftState(msg.state);
                    setTurn(msg.turn);
                    showNotice('');
                    break;
                case 'draft_complete':
                    setDraftState(msg.state.draft);
                    setSettingLineup({
                        myLineup: msg.state[`${role}Lineup`],
                        homeSubmitted: msg.state.homeSubmitted,
                        awaySubmitted: msg.state.awaySubmitted,
                    });
                    setSubmitPending(false);
                    showNotice('');
                    break;
                case 'set_lineup_update':
                    // Somebody's submission went through. Only the flags are
                    // news: the lineup on screen is this player's own working
                    // copy and must not be replaced under their hands.
                    setOpponentDisconnected(false);
                    setSettingLineup(prev => ({
                        myLineup: prev?.myLineup ?? msg.state[`${role}Lineup`],
                        homeSubmitted: msg.state.homeSubmitted,
                        awaySubmitted: msg.state.awaySubmitted,
                    }));
                    setSubmitPending(false);
                    break;
                case 'game_state':
                    onPlayStartRef.current(gameId);
                    break;
                case 'player_left':
                    setOpponentDisconnected(true);
                    break;
                case 'player_joined':
                    if (msg.userId !== userId) setOpponentDisconnected(false);
                    break;
                case 'action_rejected':
                    // One action was refused ("Not your pick", "Draft is
                    // paused", a double-clicked submit). Nothing changed, so
                    // say why briefly and carry on. An empty message means
                    // the action was merely stale: nothing to say.
                    setSubmitPending(false);
                    if (msg.message) showNotice(msg.message, REJECTION_NOTICE_MS);
                    break;
                case 'error':
                    // See the protocol notes in server/index.js.
                    setSubmitPending(false);
                    if (msg.fatal === true) {
                        // This connection cannot go on (the seat was taken
                        // by another tab, the game cannot start): stop, and
                        // stay off the socket.
                        sessionEndedRef.current = true;
                        seatedRef.current = false;
                        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
                        reconnectTimerRef.current = null;
                        ws.onclose = null;
                        ws.close();
                        setConnected(false);
                        setPendingCard(null);
                        setError(String(msg.message || 'The game server ended this session.'));
                    } else if (msg.retryable === true) {
                        // The join failed for a reason that passes (the
                        // database is down or slow). The socket was not
                        // seated: drop it and join again after a delay.
                        ws.onclose = null;
                        ws.close();
                        scheduleReconnect('Could not load the draft');
                    } else {
                        // A notice, shown over the draft rather than
                        // instead of it: the state on screen is still the
                        // last one the server sent, and Leave is always
                        // there. Servers from before the `fatal` field
                        // sent their refusals this way too.
                        showNotice(msg.message);
                    }
                    break;
            }
        };

        ws.onclose = () => {
            if (!mountedRef.current || wsRef.current !== ws) return;
            scheduleReconnect('Connection lost');
        };

        ws.onerror = () => { /* onclose handles */ };
    }, [gameId, sendAction, showNotice]);

    /** Start over after the automatic attempts have run out. */
    const reconnectNow = () => {
        if (sessionEndedRef.current) return;
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectAttemptRef.current = 0;
        setReconnectFailed(false);
        setStatus('Reconnecting…');
        connectWs();
    };

    useEffect(() => {
        mountedRef.current = true;
        async function init() {
            try {
                const user = await getUser();
                if (!user) throw new Error('Not logged in');
                const game = await getGame(gameId);
                const role = getMyRole(game, user.id);
                if (!role) throw new Error('Not a participant');
                setMyRole(role);
                connDataRef.current = { userId: user.id, role };
                connectWs();
            } catch (err: any) {
                if (mountedRef.current) setError(err.message);
            }
        }
        init();
        return () => {
            mountedRef.current = false;
            if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
            if (wsRef.current) {
                wsRef.current.onclose = null;
                wsRef.current.close();
            }
        };
    }, [gameId, connectWs]);

    // ----- Eligibility -----
    const draftedSet = useMemo(() => {
        const s = new Set<string>();
        if (!draftState) return s;
        for (const team of [draftState.home, draftState.away]) {
            for (const id of team.starterHitters) s.add(id);
            for (const id of team.benchHitters) s.add(id);
            for (const id of team.starterPitchers) s.add(id);
            for (const id of team.reliefPitchers) s.add(id);
        }
        return s;
    }, [draftState]);

    const myTeam = draftState && myRole ? draftState[myRole] : null;
    const oppTeam = draftState && myRole ? draftState[myRole === 'home' ? 'away' : 'home'] : null;
    const isMyTurn = turn === myRole;
    /** The server will take an action from us: we are joined and the opponent is there. */
    const canAct = connected && !opponentDisconnected;

    /** Map of cardId -> eligibility result for the picker (myTeam). */
    const eligibility = useMemo(() => {
        if (!myTeam || !cardsLoaded) return new Map<string, EligibilityResult>();
        return teamEligibility(myTeam, allCards, draftedSet);
    }, [allCards, draftedSet, myTeam, cardsLoaded]);

    /** True when my only legal picks are ones the engine opened by relaxing the cap. */
    const capRelaxed = useMemo(() => {
        for (const r of eligibility.values()) if (r.capRelaxed) return true;
        return false;
    }, [eligibility]);

    /** Visible pool: filter via FilterBar, then drop ineligible cards entirely. */
    const filterOptions = useMemo(() => getFilterOptions(allCards), [allCards]);
    const visibleCards = useMemo(() => {
        if (!cardsLoaded) return [];
        const filtered = filterCards(allCards, filters);
        return filtered.filter(c => eligibility.get(c.id)?.eligible);
    }, [allCards, filters, eligibility, cardsLoaded]);

    // ----- Pick action -----
    const sendPick = (cardId: string, bucket: DraftBucket) => {
        if (!sendAction({ type: 'DRAFT_PICK', cardId, bucket })) {
            showNotice('Not connected — your pick was not sent.');
        }
        setPendingCard(null);
    };

    const handleCardClick = useCallback((card: Card) => {
        if (!isMyTurn || !canAct) return;
        const r = eligibility.get(card.id);
        if (!r || !r.eligible) return;
        // ALWAYS confirm — even single-bucket picks. Modal gives the user a
        // chance to back out before the action commits.
        setPendingCard({ card, buckets: r.buckets });
    }, [isMyTurn, canAct, eligibility]);

    // ----- Render -----
    if (error) {
        return (
            <div className="draft-page">
                <div className="draft-error">
                    <p>{error}</p>
                    <button onClick={onBack}>Back to Lobby</button>
                </div>
            </div>
        );
    }

    const noticeBanner = notice && (
        <div className="draft-notice-banner" role="alert">
            <span>{notice}</span>
            <button className="draft-banner-btn" onClick={() => showNotice('')} aria-label="Dismiss">✕</button>
        </div>
    );

    if (!cardsLoaded || !draftState || !myRole) {
        return (
            <div className="draft-page">
                <div className="draft-header">
                    <button className="draft-back" onClick={onBack}>&larr; Leave</button>
                    <div />
                    <div />
                </div>
                {noticeBanner}
                <div className="draft-loading">
                    <p>{status || 'Loading…'}</p>
                    {reconnectFailed && <button onClick={reconnectNow}>Reconnect</button>}
                </div>
            </div>
        );
    }

    // Shown on the draft and set-lineup screens. Our own connection comes
    // first: while it is down, nothing is known about the opponent.
    const banners = (
        <>
            {!connected && (
                <div className="draft-paused-banner" role="status">
                    <span>{status}</span>
                    {reconnectFailed && (
                        <button className="draft-banner-btn" onClick={reconnectNow}>Reconnect</button>
                    )}
                </div>
            )}
            {connected && opponentDisconnected && (
                <div className="draft-paused-banner">
                    Draft paused — waiting for opponent to reconnect…
                </div>
            )}
            {noticeBanner}
        </>
    );

    if (settingLineup) {
        const { myLineup } = settingLineup;
        const mySubmitted = myRole === 'home' ? settingLineup.homeSubmitted : settingLineup.awaySubmitted;
        const oppSubmitted = myRole === 'home' ? settingLineup.awaySubmitted : settingLineup.homeSubmitted;
        return (
            <SetLineupScreen
                // Remounted only when the roster itself changes: the screen
                // keeps the player's unsent edits in local state, and the
                // server re-sends this same lineup (as a new object) whenever
                // this client reconnects.
                key={myLineup.slots.map(s => s.card.id).sort().join('\n')}
                lineup={myLineup}
                allCards={allCards}
                mySubmitted={mySubmitted}
                oppSubmitted={oppSubmitted}
                // One submission at a time: the server takes the first and
                // refuses a second, so the button waits for its answer.
                canSubmit={canAct && !submitPending}
                banners={banners}
                onSubmit={(edited) => {
                    if (sendAction({ type: 'SUBMIT_LINEUP', lineup: edited })) {
                        setSubmitPending(true);
                    } else {
                        showNotice('Not connected — your lineup was not sent.');
                    }
                }}
                onLeave={onBack}
            />
        );
    }

    const totalPicks = draftState.pickOrder.length;
    const pickNumber = draftState.pickIndex + 1;

    return (
        <div className="draft-page picking">
            <div className="draft-header">
                <button className="draft-back" onClick={onBack}>&larr; Leave Draft</button>
                <div className="draft-pick-indicator">
                    <span className="draft-pick-num">Pick {Math.min(pickNumber, totalPicks)} / {totalPicks}</span>
                    <span className={`draft-turn ${isMyTurn ? 'my-turn' : 'opp-turn'}`}>
                        {isMyTurn ? 'YOUR PICK' : "OPPONENT'S PICK"}
                    </span>
                </div>
                <div className="draft-points-row">
                    <PointsBadge label={myRole === 'home' ? 'You (Home)' : 'You (Away)'} team={myTeam!} highlight />
                    <PointsBadge label={myRole === 'home' ? 'Opponent (Away)' : 'Opponent (Home)'} team={oppTeam!} />
                </div>
            </div>

            {banners}

            {capRelaxed && (
                <div className="draft-relief-banner">
                    No remaining card fits under your points cap, so the cap is lifted for this pick.
                    Only the cheapest ways to finish your roster are shown.
                </div>
            )}

            <div className="draft-body">
                <div className="draft-pool">
                    {/* Phones: the header scrolls away with the page, so whose
                        pick it is and my budget stay pinned above the filters. */}
                    <div className={`draft-pool-status ${isMyTurn ? 'my-turn' : 'opp-turn'}`} aria-hidden="true">
                        <strong>{isMyTurn ? 'Your pick' : "Opponent's pick"}</strong>
                        <span>Pick {Math.min(pickNumber, totalPicks)}/{totalPicks}</span>
                        <span>{myTeam!.pointsRemaining.toLocaleString()} pts left</span>
                    </div>
                    <FilterBar
                        filters={filters}
                        options={filterOptions}
                        onChange={(key, value) => setFilters(prev => ({ ...prev, [key]: value }))}
                        onRulesChange={(rules) => setFilters(prev => ({ ...prev, rules }))}
                        onClear={() => setFilters({ ...DEFAULT_FILTERS })}
                        resultCount={visibleCards.length}
                        totalCount={allCards.length - draftedSet.size}
                    />
                    <div className="draft-grid">
                        {visibleCards.map(card => {
                            // Late in a draft many cards fit only as a bench
                            // pick, at a fifth of the price: show that price.
                            const buckets = eligibility.get(card.id)?.buckets;
                            const benchOnly = buckets?.length === 1 && buckets[0] === 'benchHitter';
                            return (
                                <DraftPoolCard
                                    key={card.id}
                                    card={card}
                                    onPick={handleCardClick}
                                    disabled={!isMyTurn || !canAct}
                                    benchCost={benchOnly ? effectiveCost(card, 'benchHitter') : undefined}
                                />
                            );
                        })}
                        {visibleCards.length === 0 && (
                            <div className="draft-grid-empty">
                                No eligible cards match your filters. Adjust filters or wait — eligible cards may open up after the next pick.
                            </div>
                        )}
                    </div>
                </div>

                <div className="draft-sidebar">
                    <RosterMini label="Your Roster" side="mine" team={myTeam!} cards={allCards} />
                    <RosterMini label="Opponent" side="opp" team={oppTeam!} cards={allCards} />
                    <PickHistory state={draftState} cards={allCards} myRole={myRole} />
                </div>
            </div>

            {pendingCard && (
                <ConfirmPickModal
                    card={pendingCard.card}
                    buckets={pendingCard.buckets}
                    onConfirm={(bucket) => sendPick(pendingCard.card.id, bucket)}
                    onCancel={() => setPendingCard(null)}
                />
            )}
        </div>
    );
}

// ===========================================================================
// Sub-components
// ===========================================================================

const onPhoneLayout = () => !!window.matchMedia?.(PHONE_LAYOUT).matches;

/**
 * The few numbers a pick turns on, in one line: on-base, speed and positions
 * for a hitter; control, IP and role for a pitcher; then any icons.
 */
function cardStatLine(card: Card): string {
    const parts = card.type === 'hitter'
        ? [`OB ${card.onBase}`, `Spd ${card.speed}`, card.positions.map(p => p.position).join('/') || 'DH']
        : [`Ctl ${card.control}`, `IP ${card.ip}`, card.role === 'Starter' ? 'SP' : card.role === 'Closer' ? 'CL' : 'RP'];
    if (card.icons.length > 0) parts.push(card.icons.join(' '));
    return parts.join(' · ');
}

/**
 * Delayed hover tooltip for one card element.
 *
 * Hovering does nothing on phone-width screens. Touch browsers fire
 * mouseenter on a tap and no mouseleave after it, and at that width
 * CardTooltip is a centred overlay that takes taps, so it would open over
 * whatever the tap itself just opened with nothing to dismiss it. `hide` is
 * also meant for the element's click handler, so that a click never leaves a
 * tooltip pending behind it.
 *
 * An element whose tap has no other meaning can use `tap` and `leave` to
 * show its card on a phone instead: the tap opens the overlay, and it stays
 * until CardTooltip's close button or backdrop calls `hide`.
 */
function useHoverCard() {
    const [open, setOpen] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const show = useCallback(() => {
        if (onPhoneLayout()) return;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setOpen(true), HOVER_DELAY_MS);
    }, []);
    const hide = useCallback(() => {
        if (timer.current) { clearTimeout(timer.current); timer.current = null; }
        setOpen(false);
    }, []);
    const tap = useCallback(() => { if (onPhoneLayout()) setOpen(true); }, []);
    // The overlay covers the element it was opened from, which a mouse on a
    // narrow window reports as leaving it; that must not close the overlay.
    const leave = useCallback(() => { if (!onPhoneLayout()) hide(); }, [hide]);
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
    return { open, show, hide, tap, leave };
}

/**
 * Card with a hover tooltip and click handler. Used in the draft grid, which
 * starts out showing nearly the whole pool (~1,200 cards): images load only
 * as they scroll into view, and the memo keeps a filter keystroke from
 * re-rendering every card that is still listed.
 */
const DraftPoolCard = memo(function DraftPoolCard({ card, onPick, disabled, benchCost }: {
    card: Card; onPick: (card: Card) => void; disabled: boolean;
    /** Set when the card can only go to the bench: what it would cost there. */
    benchCost?: number;
}) {
    const tip = useHoverCard();
    return (
        <>
            {/* Not `disabled` while the opponent picks: a tap then opens the
                card's full stats on a phone, the only way to scout there. */}
            <button
                className={`draft-card ${disabled ? 'disabled' : ''}`}
                onClick={() => {
                    tip.hide();
                    if (disabled) tip.tap();
                    else onPick(card);
                }}
                aria-disabled={disabled}
                onMouseEnter={tip.show}
                onMouseLeave={tip.leave}
            >
                <img src={card.imagePath} alt={card.name} loading="lazy" decoding="async" />
                <div className="draft-card-meta">
                    <span className="draft-card-name">{card.name}</span>
                    <span className="draft-card-stats">{cardStatLine(card)}</span>
                    {benchCost != null
                        ? <span className="draft-card-pts bench" title={`${card.points} pts as a starter`}>Bench {benchCost} pts</span>
                        : <span className="draft-card-pts">{card.points} pts</span>}
                </div>
            </button>
            {tip.open && <CardTooltip card={card} onClose={tip.hide} />}
        </>
    );
});

/**
 * Inline name span that shows its card — used in roster panels and pick
 * history. Hover on desktop; on a phone a tap opens the card as an overlay
 * with a close button. Roster rows add what the pick covers (positions,
 * role) and what it cost, right-aligned.
 */
function HoverName({ card, tag, detail, points, mine }: {
    card: Card;
    /** Short role tag (CL / RP / Bench), kept on phones. */
    tag?: string;
    /** Positions; phones leave it to the card overlay to keep chips short. */
    detail?: string;
    points?: number;
    mine?: boolean;
}) {
    const tip = useHoverCard();
    return (
        <>
            <span
                className={`draft-roster-name ${mine ? 'mine' : ''}`}
                onMouseEnter={tip.show}
                onMouseLeave={tip.leave}
                onClick={tip.tap}
            >
                {card.name}
                {(tag || detail || points != null) && (
                    <span className="draft-roster-extra">
                        {tag && <em className="draft-roster-tag">{tag}</em>}
                        {detail && <em className="draft-roster-detail">{detail}</em>}
                        {points != null && <em className="draft-roster-pts">{points}</em>}
                    </span>
                )}
            </span>
            {tip.open && <CardTooltip card={card} onClose={tip.hide} />}
        </>
    );
}

function PointsBadge({ label, team, highlight }: { label: string; team: NonNullable<DraftState['home']>; highlight?: boolean }) {
    const slotsTaken = team.starterHitters.length + team.benchHitters.length + team.starterPitchers.length + team.reliefPitchers.length;
    return (
        <div className={`draft-points-badge ${highlight ? 'highlight' : ''}`}>
            <span className="draft-points-label">{label}</span>
            <span className="draft-points-value">{team.pointsRemaining.toLocaleString()} pts left</span>
            <span className="draft-points-meta">{slotsTaken}/20 picks</span>
        </div>
    );
}

/** A hitter's fielding, as printed on the card: "C+9 1B+0", or "DH". */
function positionsText(card: Card): string {
    if (card.type !== 'hitter') return '';
    return card.positions.map(p => `${p.position}+${p.fielding}`).join(' ') || 'DH';
}

function RosterMini({ label, side, team, cards }: {
    label: string;
    /** Whose roster: the phone layout places the two panels apart. */
    side: 'mine' | 'opp';
    team: NonNullable<DraftState['home']>;
    cards: Card[];
}) {
    const byId = new Map(cards.map(c => [c.id, c]));
    const pick = (ids: string[]) => ids.map(id => byId.get(id)).filter(Boolean) as Card[];
    // One muted line for what is still to fill: the counts are in the labels.
    const open = (n: number) => n > 0 && <span className="draft-roster-open">{n} open</span>;

    const hitters = pick(team.starterHitters);
    const sps = pick(team.starterPitchers);
    const relievers = pick(team.reliefPitchers);
    const benchers = pick(team.benchHitters);
    const flexFilled = relievers.length + benchers.length;
    return (
        <div className={`draft-roster-mini ${side}`}>
            <div className="draft-roster-mini-title">{label}</div>
            <div className="draft-roster-row">
                <div className="draft-roster-row-label">Hitters ({hitters.length}/{STARTER_HITTER_CAP})</div>
                <div className="draft-roster-cards">
                    {hitters.map(c => <HoverName key={c.id} card={c} detail={positionsText(c)} points={c.points} />)}
                    {open(STARTER_HITTER_CAP - hitters.length)}
                </div>
            </div>
            <div className="draft-roster-row">
                <div className="draft-roster-row-label">Starting Pitchers ({sps.length}/{STARTER_PITCHER_CAP})</div>
                <div className="draft-roster-cards">
                    {sps.map(c => <HoverName key={c.id} card={c} points={c.points} />)}
                    {open(STARTER_PITCHER_CAP - sps.length)}
                </div>
            </div>
            <div className="draft-roster-row">
                <div className="draft-roster-row-label">Flex ({flexFilled}/{FLEX_CAP})</div>
                <div className="draft-roster-cards">
                    {relievers.map(c => (
                        <HoverName key={c.id} card={c} points={c.points}
                            tag={c.type === 'pitcher' && c.role === 'Closer' ? 'CL' : 'RP'} />
                    ))}
                    {benchers.map(c => (
                        <HoverName key={c.id} card={c} points={effectiveCost(c, 'benchHitter')}
                            tag="Bench" detail={positionsText(c)} />
                    ))}
                    {open(FLEX_CAP - flexFilled)}
                </div>
            </div>
        </div>
    );
}

function PickHistory({ state, cards, myRole }: { state: DraftState; cards: Card[]; myRole: PlayerRole }) {
    const byId = new Map(cards.map(c => [c.id, c]));
    return (
        <div className="draft-history">
            <div className="draft-history-title">Picks</div>
            <div className="draft-history-list">
                {state.picks.slice().reverse().map(p => {
                    const card = byId.get(p.cardId);
                    if (!card) return null;
                    const mine = p.actor === myRole;
                    return (
                        <div key={p.pickNumber} className={`draft-history-item ${mine ? 'mine' : ''}`}>
                            <span className="draft-history-num">{p.pickNumber}.</span>
                            <span className="draft-history-actor">{p.actor === 'home' ? 'H' : 'A'}</span>
                            <HoverName card={card} mine={mine} />
                            <span className="draft-history-bucket">
                                {p.bucket === 'starterHitter' ? 'starter' :
                                 p.bucket === 'benchHitter' ? 'bench' :
                                 p.bucket === 'starterPitcher' ? 'SP' : 'RP/CL'}
                            </span>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

function ConfirmPickModal({ card, buckets, onConfirm, onCancel }: {
    card: Card; buckets: DraftBucket[]; onConfirm: (b: DraftBucket) => void; onCancel: () => void;
}) {
    const labelFor = (b: DraftBucket) => {
        switch (b) {
            case 'starterHitter':  return `Starting Lineup — ${card.points} pts`;
            case 'benchHitter':    return `Bench — ${effectiveCost(card, b)} pts`;
            case 'starterPitcher': return `Starting Rotation — ${card.points} pts`;
            case 'reliefPitcher':  return `Bullpen — ${card.points} pts`;
        }
    };
    const askingChoice = buckets.length > 1; // hitter that could go either starter or bench
    // The full card (stats, chart): hover on desktop, tap on a phone.
    const tip = useHoverCard();
    return (
        <div className="draft-modal-overlay" onClick={onCancel}>
            <div className="draft-modal" onClick={e => e.stopPropagation()}>
                <button
                    type="button"
                    className="draft-modal-card"
                    aria-label="Show full card"
                    onMouseEnter={tip.show}
                    onMouseLeave={tip.leave}
                    onClick={tip.tap}
                >
                    <img src={card.imagePath} alt={card.name} className="draft-modal-img" />
                </button>
                <h3>{card.name}</h3>
                <div className="draft-modal-stats">{cardStatLine(card)}</div>
                <div className="draft-modal-hint">Tap the card for its full stats</div>
                <p>{askingChoice ? 'Where does this player go?' : 'Confirm this pick?'}</p>
                <div className="draft-modal-actions">
                    {buckets.map(b => (
                        <button key={b} onClick={() => onConfirm(b)}>{labelFor(b)}</button>
                    ))}
                </div>
                <button className="draft-modal-cancel" onClick={onCancel}>Cancel</button>
                {tip.open && <CardTooltip card={card} onClose={tip.hide} />}
            </div>
        </div>
    );
}

// ===========================================================================
// SetLineupScreen — drag-and-drop, three rows
//
// Row 1: position assignment (drop a hitter onto a position slot — swaps if
// occupied). Row 2: batting order (drag to reorder 1-9). Row 3: SP rotation
// (drag to reorder Starter-1..4). Bullpen + bench stay read-only — the
// starter/bench distinction was finalised during the draft.
// ===========================================================================

const HITTER_SLOTS_LABELS: { key: string; label: string }[] = [
    { key: 'C', label: 'C' },
    { key: '1B', label: '1B' },
    { key: '2B', label: '2B' },
    { key: '3B', label: '3B' },
    { key: 'SS', label: 'SS' },
    { key: 'LF-RF-1', label: 'LF/RF' },
    { key: 'LF-RF-2', label: 'LF/RF' },
    { key: 'CF', label: 'CF' },
    { key: 'DH', label: 'DH' },
];

/** The three editable rows of the set-lineup screen. */
type RowKind = 'pos' | 'bat' | 'rot';

interface SetLineupProps {
    lineup: Team;
    allCards: Card[];
    mySubmitted: boolean;
    oppSubmitted: boolean;
    /** False while the server would refuse a submission (we or the opponent
     *  are disconnected) or one is already on its way. */
    canSubmit: boolean;
    /** Connection / pause / server-message banners, rendered under the header. */
    banners: React.ReactNode;
    onSubmit: (lineup: Team) => void;
    onLeave: () => void;
}

function SetLineupScreen({
    lineup, allCards, mySubmitted, oppSubmitted, canSubmit, banners, onSubmit, onLeave,
}: SetLineupProps) {
    // The working copy the player edits, seeded once from the server's lineup
    // (see the `key` where this screen is rendered). Each card is swapped for
    // the client's own copy, which carries the image path this deployment
    // serves from.
    const [slots, setSlots] = useState<RosterSlot[]>(() => {
        const byId = new Map(allCards.map(c => [c.id, c]));
        return lineup.slots.map(s => ({ ...s, card: byId.get(s.card.id) || s.card }));
    });

    // Group slots
    const startingHitters = slots.filter(s => s.card.type === 'hitter' && s.assignedPosition !== 'bench');
    const benchHitters = slots.filter(s => s.assignedPosition === 'bench');
    const sps = slots.filter(s => s.card.type === 'pitcher' && (s.assignedPosition || '').startsWith('Starter'));
    const reliefs = slots.filter(s =>
        s.card.type === 'pitcher' && (s.assignedPosition === 'Reliever' || s.assignedPosition === 'Closer')
    );

    /** Position view: which hitter is assigned to each of the 9 hitter slots. */
    const hittersBySlot = new Map<string, RosterSlot>();
    for (const s of startingHitters) hittersBySlot.set(s.assignedPosition, s);

    /** Batting order view: array of length 9 sorted by battingOrder. */
    const battingOrdered = [...startingHitters].sort((a, b) => (a.battingOrder ?? 99) - (b.battingOrder ?? 99));

    /** Rotation view: array of length 4 sorted by Starter-N. */
    const rotationOrdered = [...sps].sort((a, b) => {
        const an = parseInt((a.assignedPosition.match(/\d+/) || ['9'])[0], 10);
        const bn = parseInt((b.assignedPosition.match(/\d+/) || ['9'])[0], 10);
        return an - bn;
    });

    // ----- Tap-to-select state -----
    // The original drag-and-drop is preserved on desktop (HTML5 DnD on each
    // card), but iOS Safari's long-press-to-drag is unreliable, so we layer
    // a tap-to-select interaction on top: tap a card in a row to "pick" it
    // (gold ring), tap another card in the same row to place (which swaps).
    // pickedCard.kind tracks which row the pick came from so cross-row taps
    // are no-ops (positions and batting-order are different views of the
    // same hitters — swapping cross-row doesn't make sense).
    const [pickedCard, setPickedCard] = useState<{ kind: RowKind; cardId: string } | null>(null);
    const dragRef = useRef<{ kind: RowKind; cardId: string } | null>(null);
    const [dragging, setDragging] = useState(false); // suppresses tooltip during drag/pick

    /**
     * The card being dragged, if it may be dropped on a slot in row `kind`.
     * The two hitter rows show the same nine players and accept each other's
     * cards; the rotation row only trades with itself. Letting a hitter and a
     * pitcher swap would hand each the other's slot key, and the pitcher
     * would vanish from every row with no way to drag it back. Drags that did
     * not start on one of these cards are ignored altogether.
     */
    const draggedInto = (kind: RowKind): string | null => {
        const dragged = dragRef.current;
        if (!dragged || (dragged.kind === 'rot') !== (kind === 'rot')) return null;
        return dragged.cardId;
    };

    const swapPositions = (cardA: string, cardB: string) => {
        setSlots(prev => {
            const a = prev.find(s => s.card.id === cardA);
            const b = prev.find(s => s.card.id === cardB);
            if (!a || !b) return prev;
            return prev.map(s => {
                if (s.card.id === cardA) return { ...s, assignedPosition: b.assignedPosition };
                if (s.card.id === cardB) return { ...s, assignedPosition: a.assignedPosition };
                return s;
            });
        });
    };

    const reorderBatting = (fromCard: string, toCard: string) => {
        setSlots(prev => {
            const from = prev.find(s => s.card.id === fromCard);
            const to = prev.find(s => s.card.id === toCard);
            if (!from || !to || from.battingOrder == null || to.battingOrder == null) return prev;
            // Swap their battingOrder values.
            return prev.map(s => {
                if (s.card.id === fromCard) return { ...s, battingOrder: to.battingOrder };
                if (s.card.id === toCard)   return { ...s, battingOrder: from.battingOrder };
                return s;
            });
        });
    };

    const reorderRotation = (fromCard: string, toCard: string) => {
        setSlots(prev => {
            const from = prev.find(s => s.card.id === fromCard);
            const to = prev.find(s => s.card.id === toCard);
            if (!from || !to) return prev;
            return prev.map(s => {
                if (s.card.id === fromCard) return { ...s, assignedPosition: to.assignedPosition };
                if (s.card.id === toCard)   return { ...s, assignedPosition: from.assignedPosition };
                return s;
            });
        });
    };

    /** Tap-to-select place handler. Called when a slot in row `kind`
     *  is tapped while a card is picked. Routes to the matching swap
     *  function. Cross-row taps are silently dropped (no-op). */
    const placePicked = (kind: RowKind, targetCardId: string) => {
        if (!pickedCard) return;
        if (pickedCard.kind !== kind) return; // cross-row drop = no-op
        if (pickedCard.cardId === targetCardId) { setPickedCard(null); return; } // same card = deselect
        if (kind === 'pos') swapPositions(pickedCard.cardId, targetCardId);
        else if (kind === 'bat') reorderBatting(pickedCard.cardId, targetCardId);
        else reorderRotation(pickedCard.cardId, targetCardId);
        setPickedCard(null);
    };

    /** Whether a card may play a slot key (pitchers never sit in these rows). */
    const fitsSlot = (card: Card, slotKey: string) =>
        card.type !== 'hitter' || hitterFitsSlot(card as HitterCard, slotKey);
    /** While a hitter is picked in Position Assignment: the occupant of
     *  `slotKey` cannot swap with it without one of them ending up out of
     *  position. */
    const pickedForPos = pickedCard?.kind === 'pos'
        ? startingHitters.find(s => s.card.id === pickedCard.cardId)
        : undefined;
    const swapWouldMisplace = (slotKey: string, occupant: RosterSlot | undefined): boolean =>
        !!pickedForPos && !!occupant && occupant.card.id !== pickedForPos.card.id
        && (!fitsSlot(pickedForPos.card, slotKey) || !fitsSlot(occupant.card, pickedForPos.assignedPosition));

    // ----- Validation -----
    const errors: string[] = [];
    {
        const posSeen = new Set<string>();
        for (const s of startingHitters) {
            if (posSeen.has(s.assignedPosition)) errors.push(`Position ${s.assignedPosition} used twice`);
            posSeen.add(s.assignedPosition);
            if (s.card.type === 'hitter') {
                const pos = s.assignedPosition;
                if (!hitterFitsSlot(s.card as HitterCard, pos)) {
                    errors.push(`${s.card.name} cannot play ${pos.replace(/-\d$/, '')}`);
                }
            }
        }
        const orderSeen = new Set<number>();
        for (const s of startingHitters) {
            if (s.battingOrder == null) errors.push(`${s.card.name} has no batting order`);
            else if (orderSeen.has(s.battingOrder)) errors.push(`Batting order ${s.battingOrder} used twice`);
            else orderSeen.add(s.battingOrder);
        }
    }
    const valid = errors.length === 0;

    if (mySubmitted) {
        return (
            <div className="draft-page">
                <div className="draft-header">
                    <button className="draft-back" onClick={onLeave}>&larr; Leave</button>
                    <div className="draft-pick-indicator">
                        <span className="draft-turn my-turn">LINEUP SUBMITTED</span>
                    </div>
                    <div />
                </div>
                {banners}
                <div className="setlineup-waiting">
                    <div className="waiting-spinner" />
                    <p>{oppSubmitted ? 'Starting game…' : 'Waiting for opponent to submit lineup…'}</p>
                </div>
            </div>
        );
    }

    return (
        <div className="draft-page">
            <div className="draft-header">
                <button className="draft-back" onClick={onLeave}>&larr; Leave</button>
                <div className="draft-pick-indicator">
                    <span className="draft-pick-num">Set Your Lineup</span>
                    {/* Green is for "done / your move"; still editing is neutral. */}
                    <span className={`draft-turn ${oppSubmitted ? 'my-turn' : 'neutral'}`}>{oppSubmitted ? 'Opponent ready ✓' : 'Both editing…'}</span>
                </div>
                <div />
            </div>

            {banners}

            <div className="setlineup-body" onClick={() => setPickedCard(null)}>
                <p className="setlineup-help">
                    Tap a card to pick it, then tap another card in the same row to swap them.
                    <span className="setlineup-help-drag"> With a mouse you can also drag.</span>
                </p>
                <DragRow title="Position Assignment">
                    {HITTER_SLOTS_LABELS.map(({ key, label }) => {
                        const occupant = hittersBySlot.get(key);
                        return (
                            <DragSlot
                                key={key}
                                label={label}
                                slot={occupant || null}
                                sub={occupant ? positionsText(occupant.card) : undefined}
                                kind="pos"
                                pickedCard={pickedCard}
                                onPick={(cardId) => setPickedCard({ kind: 'pos', cardId })}
                                onTapPlace={(targetCardId) => placePicked('pos', targetCardId)}
                                eligible={!occupant || fitsSlot(occupant.card, key)}
                                tapBad={swapWouldMisplace(key, occupant)}
                                onDragStart={(cardId) => { dragRef.current = { kind: 'pos', cardId }; setDragging(true); }}
                                onDragEnd={() => { dragRef.current = null; setDragging(false); }}
                                onDrop={() => {
                                    const droppedCardId = draggedInto('pos');
                                    if (!droppedCardId || !occupant) return; // nothing to swap with — keep simple model
                                    if (occupant.card.id === droppedCardId) return;
                                    swapPositions(occupant.card.id, droppedCardId);
                                }}
                                draggingNow={dragging}
                            />
                        );
                    })}
                </DragRow>

                <DragRow title="Batting Order">
                    {battingOrdered.map(s => (
                        <DragSlot
                            key={s.card.id}
                            label={`#${s.battingOrder}`}
                            slot={s}
                            kind="bat"
                            pickedCard={pickedCard}
                            onPick={(cardId) => setPickedCard({ kind: 'bat', cardId })}
                            onTapPlace={(targetCardId) => placePicked('bat', targetCardId)}
                            eligible={true}
                            onDragStart={(cardId) => { dragRef.current = { kind: 'bat', cardId }; setDragging(true); }}
                            onDragEnd={() => { dragRef.current = null; setDragging(false); }}
                            onDrop={() => {
                                const droppedCardId = draggedInto('bat');
                                if (!droppedCardId || s.card.id === droppedCardId) return;
                                reorderBatting(droppedCardId, s.card.id);
                            }}
                            draggingNow={dragging}
                        />
                    ))}
                </DragRow>

                <DragRow title="Starting Rotation" className="rot">
                    {rotationOrdered.map(s => (
                        <DragSlot
                            key={s.card.id}
                            label={s.assignedPosition.replace('Starter-', 'SP')}
                            slot={s}
                            kind="rot"
                            pickedCard={pickedCard}
                            onPick={(cardId) => setPickedCard({ kind: 'rot', cardId })}
                            onTapPlace={(targetCardId) => placePicked('rot', targetCardId)}
                            eligible={true}
                            onDragStart={(cardId) => { dragRef.current = { kind: 'rot', cardId }; setDragging(true); }}
                            onDragEnd={() => { dragRef.current = null; setDragging(false); }}
                            onDrop={() => {
                                const droppedCardId = draggedInto('rot');
                                if (!droppedCardId || s.card.id === droppedCardId) return;
                                reorderRotation(droppedCardId, s.card.id);
                            }}
                            draggingNow={dragging}
                        />
                    ))}
                </DragRow>

                <section className="setlineup-section">
                    <h3>Bullpen</h3>
                    <div className="setlineup-readonly-list">
                        {reliefs.map(s => (
                            <ReadonlyCardRow key={s.card.id} slot={s} />
                        ))}
                    </div>
                </section>

                <section className="setlineup-section">
                    <h3>Bench</h3>
                    <div className="setlineup-readonly-list">
                        {benchHitters.map(s => (
                            <ReadonlyCardRow key={s.card.id} slot={s} tag="bench" />
                        ))}
                    </div>
                </section>
            </div>

            {/* Pinned to the bottom of the screen with a solid background, so
                it never sits over the rows, and the reason SUBMIT is greyed
                out is always beside it. The flagged slots carry the rest. */}
            <div className="setlineup-footer">
                {errors.length > 0 && (
                    <div className="setlineup-errors" role="alert">
                        {errors[0]}
                        {errors.length > 1 && <span className="setlineup-errors-more"> (+{errors.length - 1} more)</span>}
                    </div>
                )}
                <div className="setlineup-submit-row">
                    <button
                        className="setlineup-submit-btn"
                        disabled={!valid || !canSubmit}
                        onClick={() => valid && canSubmit && onSubmit({ ...lineup, slots })}
                    >SUBMIT LINEUP</button>
                </div>
            </div>
        </div>
    );
}

function DragRow({ title, className, children }: {
    title: string; className?: string; children: React.ReactNode;
}) {
    return (
        <section className="setlineup-section">
            <h3>{title}</h3>
            <div className={`setlineup-drag-row ${className ?? ''}`}>{children}</div>
        </section>
    );
}

interface DragSlotProps {
    label: string;
    slot: RosterSlot | null;
    /** A small line under the name: where the hitter can play. */
    sub?: string;
    /** False when the occupant cannot play this slot: flagged in red, with a note. */
    eligible: boolean;
    /** While another card in the row is picked: swapping with this one would
     *  leave one of the two out of position. */
    tapBad?: boolean;
    /** Which row this slot belongs to. Tap-to-select uses this to gate
     *  cross-row taps as no-ops. */
    kind: RowKind;
    /** Currently-picked card (set when a card was tapped to pick). */
    pickedCard: { kind: RowKind; cardId: string } | null;
    onPick: (cardId: string) => void;
    onTapPlace: (targetCardId: string) => void;
    onDragStart: (cardId: string) => void;
    onDragEnd: () => void;
    /** Something was dropped on this slot; the parent knows what is being dragged. */
    onDrop: () => void;
    draggingNow: boolean;
}

function DragSlot({
    label, slot, sub, eligible, tapBad, kind, pickedCard, onPick, onTapPlace,
    onDragStart, onDragEnd, onDrop, draggingNow,
}: DragSlotProps) {
    const tip = useHoverCard();
    const [over, setOver] = useState(false);

    // The same hitter appears in two rows; only the row it was picked in
    // shows the ring (a tap in the other row does nothing).
    const isPicked = !!slot && pickedCard?.kind === kind && pickedCard.cardId === slot.card.id;
    const sameRowPicked = !!pickedCard && pickedCard.kind === kind;
    const isTapDropTarget = sameRowPicked && !isPicked && !!slot;

    // No tooltips while a card is being dragged or is picked for a tap-swap.
    const busy = draggingNow || !!pickedCard;
    const hideTip = tip.hide;
    useEffect(() => { if (busy) hideTip(); }, [busy, hideTip]);

    /** Click handler for tap-to-select. Routes to pick or place based on
     *  whether something is already picked. Stop propagation so the
     *  parent body's deselect-on-outside-tap doesn't undo the pick.
     *  When a card is already picked, always route to onTapPlace —
     *  placePicked() handles same-card-deselect, cross-row no-op, and
     *  valid swap as branches inside one function. */
    const handleCardClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        tip.hide();
        if (!slot) return;
        if (pickedCard) onTapPlace(slot.card.id);
        else onPick(slot.card.id);
    };

    return (
        <div
            className={`setlineup-slot ${over ? 'over' : ''} ${!eligible ? 'invalid' : ''} ${isPicked ? 'picked' : ''} ${isTapDropTarget ? 'tap-target' : ''} ${isTapDropTarget && tapBad ? 'bad' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                onDrop();
            }}
        >
            <div className="setlineup-slot-label">{label}</div>
            {slot ? (
                <div
                    className="setlineup-slot-card"
                    draggable
                    onClick={handleCardClick}
                    onDragStart={(e) => {
                        e.dataTransfer.setData('text/plain', slot.card.id);
                        e.dataTransfer.effectAllowed = 'move';
                        onDragStart(slot.card.id);
                    }}
                    onDragEnd={onDragEnd}
                    onMouseEnter={() => { if (!busy) tip.show(); }}
                    onMouseLeave={tip.hide}
                >
                    <img src={slot.card.imagePath} alt="" />
                    <div className="setlineup-slot-name">{slot.card.name}</div>
                    {sub && <div className="setlineup-slot-pos" title={sub}>{sub}</div>}
                    {!eligible && <div className="setlineup-slot-warn">can't play {label}</div>}
                </div>
            ) : (
                <div className="setlineup-slot-empty">empty</div>
            )}
            {tip.open && slot && !pickedCard && <CardTooltip card={slot.card} />}
        </div>
    );
}

function ReadonlyCardRow({ slot, tag }: { slot: RosterSlot; tag?: string }) {
    const tip = useHoverCard();
    return (
        <div
            className="setlineup-readonly-row"
            onMouseEnter={tip.show}
            onMouseLeave={tip.hide}
        >
            <img src={slot.card.imagePath} alt="" className="setlineup-thumb" />
            <span>{slot.card.name}</span>
            <span className="setlineup-readonly-tag">{tag || slot.assignedPosition}</span>
            {tip.open && <CardTooltip card={slot.card} />}
        </div>
    );
}
