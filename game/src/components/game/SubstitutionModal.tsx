/**
 * Substitution Modal.
 *
 * One modal for the four substitution types: pinch hit, pinch run, pitching
 * change and defensive sub. Each opens straight from its own action-bar
 * button; picks the server would reject (a backup entering too early, a
 * lineup slot whose player is on base) are disabled up front.
 *
 * Only opens during pre_atbat / defense_sub (rule: no subs after pitch roll).
 */

import { useState, useMemo, useEffect, useRef } from 'react';
import type { GameState, GameAction, PlayerSlot, TeamState } from '../../engine/gameEngine';
import type { Card } from '../../types/cards';
import { canBackupEnter } from '../../lib/fielding';
import { loadCards } from '../../data/cardData';
import CardTooltip from '../cards/CardTooltip';
import AlignmentEditor from './AlignmentEditor';
import ModalFrame from './ModalFrame';
import './SubstitutionModal.css';

export type SubTab = 'PH' | 'PR' | 'PC' | 'DS';

interface Props {
    state: GameState;
    myRole: 'home' | 'away';
    onAction: (action: GameAction) => void;
    onClose: () => void;
    /** Which tab to show first when the modal opens. Lets the action bar
     *  surface PINCH HIT / PINCH RUN / CHANGE PITCHER / DEFENSIVE SUB as
     *  separate buttons instead of one combined SUBSTITUTIONS entry; each
     *  button passes its own initialTab so the modal lands directly on
     *  the picked action. Falls back to the first available tab for the
     *  current phase if undefined or invalid. */
    initialTab?: SubTab;
}

interface TabDef {
    key: SubTab;
    label: string;
    phases: GameState['phase'][];
}
const ALL_TABS: TabDef[] = [
    { key: 'PH', label: 'Pinch Hit', phases: ['pre_atbat'] },
    { key: 'PR', label: 'Pinch Run', phases: ['pre_atbat'] },
    { key: 'PC', label: 'Pitching Change', phases: ['defense_sub'] },
    { key: 'DS', label: 'Defensive Sub', phases: ['defense_sub'] },
];

export default function SubstitutionModal({ state, myRole, onAction, onClose, initialTab }: Props) {
    const myTeam: TeamState = myRole === 'home' ? state.homeTeam : state.awayTeam;
    const phase = state.phase;
    const isTabAvailable = (t: TabDef) => t.phases.includes(phase);
    const firstAvailable = ALL_TABS.find(isTabAvailable);
    // Honor initialTab when it's available for this phase, otherwise fall
    // back to the first phase-available tab. Prevents opening to (e.g.) PC
    // during pre_atbat if the caller passed a stale tab. The tab is fixed
    // for the modal's lifetime — there's no in-modal switcher anymore;
    // each action opens via its own button in the action bar.
    const tab: SubTab = (initialTab && ALL_TABS.find(t => t.key === initialTab && isTabAvailable(t)))
        ? initialTab
        : (firstAvailable?.key || 'PH');

    // Card lookup for hover tooltip — cached load
    const [cardsList, setCardsList] = useState<Card[]>([]);
    const [hoveredCard, setHoveredCard] = useState<Card | null>(null);
    useEffect(() => {
        loadCards()
            .then(({ all }) => setCardsList(all))
            // The pool only feeds the hover popups; without it every
            // substitution still works, just without card details.
            .catch(err => console.error('Card pool unavailable for substitution popups', err));
    }, []);
    const cardsMap = useMemo(() => {
        const m = new Map<string, Card>();
        for (const c of cardsList) m.set(c.id, c);
        return m;
    }, [cardsList]);
    // Card popups: on the desktop layout a row opens its card after a
    // 400ms hover (an instant popup flashed a big card over the rows
    // while the pointer moved down the list). On the phone a tap fires
    // mouseenter too, so picking a row also popped a full-screen card over
    // the modal; there hover does nothing and each row's card button
    // (.sm-row-info) opens the card on purpose.
    const hoverPopups = useDesktopLayout();
    const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const cancelHover = () => {
        if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
    };
    useEffect(() => cancelHover, []);
    const openCard = (cardId: string) => {
        cancelHover();
        const c = cardsMap.get(cardId);
        if (c) setHoveredCard(c);
    };
    const showCard = (cardId: string) => {
        if (!hoverPopups) return;
        cancelHover();
        hoverTimerRef.current = setTimeout(() => openCard(cardId), 400);
    };
    const hideCard = () => { cancelHover(); setHoveredCard(null); };
    // Leaving a row closes its hover popup. Leaving the row into the popup
    // (or its backdrop, which can appear under the pointer) must not, or
    // the popup would shut as soon as it opened. A popup opened with the
    // card button is closed by its own backdrop and ×.
    const leaveCard = (e?: { relatedTarget?: EventTarget | null }) => {
        if (!hoverPopups) return;
        const to = e?.relatedTarget;
        if (to instanceof Element && to.closest('.ct-backdrop, .card-tooltip')) return;
        hideCard();
    };

    if (phase !== 'pre_atbat' && phase !== 'defense_sub') {
        return (
            <ModalFrame title="SUBSTITUTIONS" onClose={onClose}>
                <div className="sm-empty">Substitutions are only allowed before the pitch roll.</div>
            </ModalFrame>
        );
    }

    // Pinch hitters and runners come off the batting side's bench, and the
    // server refuses a backup who is not yet allowed in.
    const backupsBlocked = !canBackupEnter(state.inning, state.halfInning, myRole === 'home');
    const tabProps = { showCard, hideCard: leaveCard, openCard, backupsBlocked };
    // Header title reflects the specific action — the action bar now opens
    // each sub type (PH / PR / PC / DS) directly via its own button, so the
    // tabs row from the old combined-SUBSTITUTIONS UI is gone. Falls back
    // to a generic title only if the tab somehow didn't resolve.
    const activeTabDef = ALL_TABS.find(t => t.key === tab);
    const headerTitle = activeTabDef ? activeTabDef.label.toUpperCase() : 'SUBSTITUTIONS';

    return (
        <ModalFrame title={headerTitle} onClose={onClose} bodyClassName="mf-body-default sm-body">
            {tab === 'PH' && <PinchHitTab state={state} team={myTeam} onAction={onAction} onClose={onClose} {...tabProps} />}
            {tab === 'PR' && <PinchRunTab state={state} team={myTeam} onAction={onAction} onClose={onClose} {...tabProps} />}
            {tab === 'PC' && <PitchingChangeTab team={myTeam} onAction={onAction} onClose={onClose} showCard={showCard} hideCard={leaveCard} openCard={openCard} />}
            {tab === 'DS' && <DefensiveSubTab state={state} myRole={myRole} team={myTeam} onAction={onAction} onClose={onClose} />}
            {hoveredCard && <CardTooltip card={hoveredCard} onClose={hideCard} />}
        </ModalFrame>
    );
}

/** showCard / hideCard are the row's mouseenter / mouseleave handlers
 *  (hideCard gets the event so it can tell a pointer moving onto the popup
 *  from one leaving for elsewhere); openCard is the card button's tap. */
interface HoverProps {
    showCard: (cardId: string) => void;
    hideCard: (e?: { relatedTarget?: EventTarget | null }) => void;
    openCard: (cardId: string) => void;
}

const NARROW = '(max-width: 899px)';

/** True on the desktop layout (900px and wider), live across resizes. */
function useDesktopLayout(): boolean {
    const [narrow, setNarrow] = useState(() =>
        typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW).matches);
    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        const mq = window.matchMedia(NARROW);
        const handler = (e: MediaQueryListEvent) => setNarrow(e.matches);
        mq.addEventListener('change', handler);
        return () => mq.removeEventListener('change', handler);
    }, []);
    return !narrow;
}

/** The phone's way to read a row's card (hidden on desktop, where hovering
 *  the row does it). A sibling of the row: a button cannot hold a button. */
function CardInfoButton({ player, openCard }: { player: PlayerSlot; openCard?: (cardId: string) => void }) {
    if (!openCard) return null;
    return (
        <button className="sm-row-info" onClick={() => openCard(player.cardId)} aria-label={`Show ${player.name}'s card`}>
            <span className="sm-row-info-icon" aria-hidden="true">i</span>
        </button>
    );
}
/** True while this team's backups are still too early to enter the game. */
interface BenchProps { backupsBlocked: boolean }

// ============================================================================
// PINCH HIT
// ============================================================================
function PinchHitTab({ state, team, onAction, onClose, showCard, hideCard, openCard, backupsBlocked }: { state: GameState; team: TeamState; onAction: (a: GameAction) => void; onClose: () => void } & HoverProps & BenchProps) {
    const [benchCardId, setBenchCardId] = useState<string>('');
    const [lineupIndex, setLineupIndex] = useState<number>(team.currentBatterIndex);
    // Replacing a runner's lineup slot would leave his card on the bases
    // with no player behind it. Runners are replaced through Pinch Run.
    const onBase = new Set([state.bases.first, state.bases.second, state.bases.third]);

    const submit = () => {
        if (!benchCardId) return;
        onAction({ type: 'PINCH_HIT', benchCardId, lineupIndex });
        onClose();
    };

    return (
        <>
            <div className="sm-grid">
                <Section title="1. Pick a bench player">
                    <PlayerList players={team.bench} selected={benchCardId} onSelect={setBenchCardId} role="hitter" blockBackups={backupsBlocked} showCard={showCard} hideCard={hideCard} openCard={openCard} />
                </Section>
                <Section title="2. Pick a lineup slot">
                    <LineupList
                        lineup={team.lineup} selected={lineupIndex} onSelect={setLineupIndex}
                        blockedTag={p => onBase.has(p.cardId) ? 'ON BASE' : null}
                        showCard={showCard} hideCard={hideCard} openCard={openCard}
                    />
                </Section>
            </div>
            <div className="sm-footer-sticky">
                <PreviewSwap
                    incoming={team.bench.find(p => p.cardId === benchCardId)}
                    outgoing={team.lineup[lineupIndex]}
                />
                <button className="sm-btn-primary" onClick={submit} disabled={!benchCardId}>
                    Confirm Pinch Hit
                </button>
            </div>
        </>
    );
}

// ============================================================================
// PINCH RUN
// ============================================================================
function PinchRunTab({ state, team, onAction, onClose, showCard, hideCard, openCard, backupsBlocked }: { state: GameState; team: TeamState; onAction: (a: GameAction) => void; onClose: () => void } & HoverProps & BenchProps) {
    const occupiedBases: ('first' | 'second' | 'third')[] = (['first', 'second', 'third'] as const).filter(b => state.bases[b]);
    const [benchCardId, setBenchCardId] = useState<string>('');
    // Start on a base that actually has a runner, so Confirm works without
    // the user having to notice that nothing is selected.
    const [base, setBase] = useState<'first' | 'second' | 'third'>(occupiedBases[0] ?? 'first');

    const runner = state.bases[base] ? team.lineup.find(p => p.cardId === state.bases[base]) : undefined;

    const submit = () => {
        if (!benchCardId || !state.bases[base]) return;
        onAction({ type: 'PINCH_RUN', base, benchCardId });
        onClose();
    };

    return (
        <>
            <div className="sm-grid">
                <Section title="1. Pick a base">
                    {occupiedBases.length === 0 && <div className="sm-empty">No runners on base.</div>}
                    <div className="sm-base-buttons">
                        {occupiedBases.map(b => (
                            <button key={b} className={`sm-base-btn ${base === b ? 'active' : ''}`} onClick={() => setBase(b)}>
                                {b.charAt(0).toUpperCase() + b.slice(1)}
                                {state.bases[b] && (
                                    <div className="sm-base-runner">{team.lineup.find(p => p.cardId === state.bases[b])?.name || state.bases[b]}</div>
                                )}
                            </button>
                        ))}
                    </div>
                </Section>
                <Section title="2. Pick a bench player">
                    <PlayerList players={team.bench} selected={benchCardId} onSelect={setBenchCardId} role="hitter" blockBackups={backupsBlocked} showCard={showCard} hideCard={hideCard} openCard={openCard} />
                </Section>
            </div>
            <div className="sm-footer-sticky">
                <PreviewSwap
                    incoming={team.bench.find(p => p.cardId === benchCardId)}
                    outgoing={runner}
                />
                <button className="sm-btn-primary" onClick={submit} disabled={!benchCardId || !state.bases[base]}>
                    Confirm Pinch Run
                </button>
            </div>
        </>
    );
}

// ============================================================================
// PITCHING CHANGE
// ============================================================================
function PitchingChangeTab({ team, onAction, onClose, showCard, hideCard, openCard }: { team: TeamState; onAction: (a: GameAction) => void; onClose: () => void } & HoverProps) {
    const [bullpenCardId, setBullpenCardId] = useState<string>('');
    const reliefAvailable = team.bullpen.filter(p => p.role !== 'Starter');

    const submit = () => {
        if (!bullpenCardId) return;
        onAction({ type: 'PITCHING_CHANGE', bullpenCardId });
        onClose();
    };

    return (
        <>
            <div className="sm-grid">
                <Section title="1. Pick a reliever">
                    {reliefAvailable.length === 0 && <div className="sm-empty">No relievers available.</div>}
                    <PlayerList players={reliefAvailable} selected={bullpenCardId} onSelect={setBullpenCardId} role="pitcher" showCard={showCard} hideCard={hideCard} openCard={openCard} />
                </Section>
            </div>
            <div className="sm-footer-sticky">
                <PreviewSwap
                    incoming={team.bullpen.find(p => p.cardId === bullpenCardId)}
                    outgoing={team.pitcher}
                />
                <button className="sm-btn-primary" onClick={submit} disabled={!bullpenCardId}>
                    Confirm Change
                </button>
            </div>
        </>
    );
}

// ============================================================================
// DEFENSIVE SUB — thin wrapper around the shared AlignmentEditor.
// All drag-drop, validation, and commit logic lives in AlignmentEditor.
// This tab is only the bridge from SubstitutionModal's props to the editor.
// ============================================================================
function DefensiveSubTab({
    state, myRole, team, onAction, onClose,
}: {
    state: GameState;
    myRole: 'home' | 'away';
    team: TeamState;
    onAction: (a: GameAction) => void;
    onClose: () => void;
}) {
    // This tab is only enabled during `defense_sub`, when the active player
    // is the defending team. `myRole === 'home'` therefore implies we are
    // the home defense (state.halfInning === 'top'), and vice versa.
    const isHomeDefense = myRole === 'home';
    // Parent gates on `showSubPanel && isMyTurn`; if the turn flips during
    // editing the whole modal unmounts. Safe to pass isMyTurn=true here.
    return (
        <div className="sm-ds-wrap">
            <AlignmentEditor
                state={state}
                team={team}
                isHomeDefense={isHomeDefense}
                isMyTurn={true}
                allowCancel={true}
                onCommit={(a) => { onAction(a); onClose(); }}
                onCancel={onClose}
            />
        </div>
    );
}

// ============================================================================
// SHARED SUB-COMPONENTS
// ============================================================================
function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <div className="sm-section">
            <div className="sm-section-title">{title}</div>
            <div className="sm-section-body">{children}</div>
        </div>
    );
}

function PlayerList({
    players, selected, onSelect, role, blockBackups, showCard, hideCard, openCard,
}: {
    players: PlayerSlot[]; selected: string; onSelect: (id: string) => void;
    role?: 'hitter' | 'pitcher';
    /** Disable backup players and tag them as too early to enter. */
    blockBackups?: boolean;
} & Partial<HoverProps>) {
    if (players.length === 0) {
        return <div className="sm-empty">No players available.</div>;
    }
    const onEnter = (cardId: string) => () => showCard?.(cardId);
    const onLeave = (e: React.MouseEvent) => hideCard?.(e);
    return (
        <div className="sm-player-list">
            {players.map(p => {
                const tooEarly = !!blockBackups && !!p.isBackup;
                return (
                    <div key={p.cardId} className="sm-row-wrap">
                        <button
                            className={`sm-player-row ${selected === p.cardId ? 'active' : ''}`}
                            onClick={() => onSelect(p.cardId)}
                            disabled={tooEarly}
                            onMouseEnter={onEnter(p.cardId)}
                            onMouseLeave={onLeave}
                        >
                            <span className="sm-player-name">
                                {p.name}
                                {tooEarly && <span className="sm-player-blocked">BACKUP — TOO EARLY</span>}
                            </span>
                            <span className="sm-player-meta">
                                {role === 'hitter' && `OB ${p.onBase} | Spd ${p.speed}`}
                                {role === 'pitcher' && `Ctrl ${p.control} | IP ${p.ip}`}
                                {p.icons && p.icons.length > 0 && (
                                    <span className="sm-player-icons"> {p.icons.join(' ')}</span>
                                )}
                            </span>
                        </button>
                        <CardInfoButton player={p} openCard={openCard} />
                    </div>
                );
            })}
        </div>
    );
}

function LineupList({
    lineup, selected, onSelect, blockedTag, showCard, hideCard, openCard,
}: {
    lineup: PlayerSlot[]; selected: number; onSelect: (idx: number) => void;
    /** Returns the reason a slot cannot be picked (shown on the row), or null. */
    blockedTag?: (p: PlayerSlot) => string | null;
} & Partial<HoverProps>) {
    return (
        <div className="sm-lineup-list">
            {lineup.map((p, i) => {
                const tag = blockedTag?.(p) ?? null;
                return (
                    <div key={i} className="sm-row-wrap">
                        <button
                            className={`sm-lineup-row ${selected === i ? 'active' : ''}`}
                            onClick={() => onSelect(i)}
                            disabled={tag !== null}
                            onMouseEnter={() => showCard?.(p.cardId)}
                            onMouseLeave={(e) => hideCard?.(e)}
                        >
                            <span className="sm-lineup-num">{i + 1}.</span>
                            <span className="sm-lineup-name">
                                {p.name}
                                {tag && <span className="sm-player-blocked">{tag}</span>}
                            </span>
                            <span className="sm-lineup-pos">{p.assignedPosition?.replace(/-\d+$/, '')}</span>
                        </button>
                        <CardInfoButton player={p} openCard={openCard} />
                    </div>
                );
            })}
        </div>
    );
}

function PreviewSwap({ incoming, outgoing }: { incoming?: PlayerSlot; outgoing?: PlayerSlot }) {
    if (!incoming && !outgoing) return null;
    return (
        <div className="sm-preview">
            <div className="sm-preview-side">
                <div className="sm-preview-label">In</div>
                <div className="sm-preview-name">{incoming?.name || '—'}</div>
            </div>
            <div className="sm-preview-arrow">→</div>
            <div className="sm-preview-side">
                <div className="sm-preview-label">Out</div>
                <div className="sm-preview-name">{outgoing?.name || '—'}</div>
            </div>
        </div>
    );
}
