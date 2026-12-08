import { useState, useMemo, useCallback, useDeferredValue, useEffect, useRef } from 'react';
import type { Card } from '../types/cards';
import type { Team } from '../types/team';
import { REQUIRED_SLOT_KEYS, STARTER_SLOT_DEFS } from '../types/team';
import type { TeamStore } from '../store/teamStore';
import type { DragStore } from '../store/dragStore';
import { getEligibleSlots } from '../store/dragStore';
import type { SlotSelection } from '../components/roster/RosterPanel';
import type { SavedLineup } from '../lib/lineups';
import { createLineup, updateLineup } from '../lib/lineups';
import { FilterState, DEFAULT_FILTERS, filterCards, getFilterOptions } from '../data/filters';
import { canPlayPosition } from '../data/parsePosition';
import FilterBar from '../components/catalog/FilterBar';
import CardCatalog from '../components/catalog/CardCatalog';
import RosterPanel from '../components/roster/RosterPanel';
import LineupBar from '../components/roster/LineupBar';
import BenchPanel from '../components/roster/BenchPanel';
import './TeamBuilder.css';

/** Transient feedback shown after an add (with Undo) or when the user
 *  taps a catalog card without an active slot (hint, no Undo). */
interface ToastState {
    message: string;
    /** Pre-add team snapshot. When present, the toast renders an "Undo"
     *  button that dispatches LOAD with this snapshot. Hint toasts pass
     *  null so the Undo button is hidden. */
    undoSnapshot: Team | null;
    /** Bumped each time a new toast is set, so the auto-dismiss timer
     *  in useEffect only clears its own toast (not a newer replacement). */
    seq: number;
}

interface Props {
    cards: Card[];
    teamStore: TeamStore;
    dragStore: DragStore;
    editingLineup?: SavedLineup | null;
    onBack?: () => void;
    /**
     * While the builder is open it keeps a function here that says whether
     * it may be left: true when nothing is unsaved, otherwise whatever the
     * user answers. For ways out that the parent sees first (browser
     * Back/Forward); the builder's own back arrow asks the same question.
     */
    leaveGuardRef?: { current: (() => boolean) | null };
}

/** The slot key a card tapped for the active slot would be stored under. */
function slotKeyFor(slot: SlotSelection, card: Card): string {
    switch (slot.type) {
        case 'field':
        case 'starter':
            return slot.slotKey;
        case 'bullpen':
            // The bullpen has no numbered slots: a pitcher sits under his role.
            return card.type === 'pitcher' ? card.role : 'Reliever';
        case 'bench':
            return 'bench';
    }
}

/** The slot's name as its card shows it (2B, SP3, Bullpen, Bench), used
 *  alike by the "Picking for" banner and the toasts. */
function slotLabelOf(slot: SlotSelection): string {
    switch (slot.type) {
        case 'field': return slot.filterPos;
        case 'starter': return STARTER_SLOT_DEFS.find(d => d.key === slot.slotKey)?.label ?? slot.slotKey;
        case 'bullpen': return 'Bullpen';
        case 'bench': return 'Bench';
    }
}

/** Phone layout: touch input, so hints say "tap" rather than "click". */
const isPhoneLayout = () =>
    typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 899px)').matches;

/** Everything Save would store, as a string that is equal for the same
 *  roster however it was reached (edits reorder the slots array). */
function rosterSignature(team: Team, name: string): string {
    const slots = team.slots.map(s => `${s.assignedPosition}:${s.card.id}`).sort();
    return JSON.stringify([name.trim(), team.lineupOrder, slots]);
}

/** The panels that hold roster cards. */
const ROSTER_REGIONS = '.lineup-bar, .roster-panel, .bench-panel';

/** True while a roster card (only those drags carry a source slot) is over
 *  something outside the roster panels. */
function isRemoveTarget(e: React.DragEvent): boolean {
    return Array.from(e.dataTransfer.types).includes('application/source-slot')
        && !(e.target as Element).closest(ROSTER_REGIONS);
}

export default function TeamBuilder({ cards, teamStore, dragStore, editingLineup, onBack, leaveGuardRef }: Props) {
    const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
    const [activeSlot, setActiveSlot] = useState<SlotSelection | null>(null);

    const filterOptions = useMemo(() => getFilterOptions(cards), [cards]);

    // Any hitter may play first base (at a fielding penalty if it isn't on
    // his card), so the 1B slot offers every hitter, as dragging does.
    const pickingFirstBase = activeSlot?.type === 'field' && activeSlot.filterPos === '1B';

    const effectiveFilters = useMemo(() => {
        if (!activeSlot) return filters;
        const f = { ...filters };
        if (activeSlot.type === 'field') {
            f.type = 'hitter';
            f.position = activeSlot.filterPos === '1B' ? 'AllHitters' : activeSlot.filterPos;
        } else if (activeSlot.type === 'starter') {
            f.type = 'pitcher';
            f.position = 'Starter';
        } else if (activeSlot.type === 'bullpen') {
            f.type = 'pitcher';
            f.position = 'Bullpen';
        } else if (activeSlot.type === 'bench') {
            // Backups are hitters only. Drop a pitcher-only position filter
            // too, or the forced type would leave the catalog empty.
            f.type = 'hitter';
            if (f.position === 'Starter' || f.position === 'Bullpen') f.position = '';
        }
        return f;
    }, [filters, activeSlot]);

    // A search keystroke can mount or unmount hundreds of catalog tiles, so
    // the list follows the search text at low priority and typing stays
    // responsive. Only the search is deferred: slot and dropdown filters
    // apply at once, which keeps the list in step with the active slot.
    const deferredSearch = useDeferredValue(effectiveFilters.search);

    const filteredCards = useMemo(() => {
        const result = filterCards(cards, { ...effectiveFilters, search: deferredSearch });
        if (!pickingFirstBase) return result;
        // Natural first basemen (no penalty) lead the list; the chosen sort
        // still applies within each group.
        const isNatural = (c: Card) => c.type === 'hitter' && canPlayPosition(c.positions, '1B');
        return [...result.filter(isNatural), ...result.filter(c => !isNatural(c))];
    }, [cards, effectiveFilters, deferredSearch, pickingFirstBase]);

    // On a phone the whole catalog column (filters + cards) is the scroller.
    // A new list scrolls it back up to the first result (just under the
    // sticky slot banner) when it was further down; a column scrolled less
    // than that stays put, so a filter being typed into keeps its place.
    const catalogColumnRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const column = catalogColumnRef.current;
        const list = column?.querySelector('.card-catalog');
        if (!column || !list) return;
        const banner = column.querySelector('.tb-slot-banner');
        const listTop = list.getBoundingClientRect().top - column.getBoundingClientRect().top + column.scrollTop;
        const firstResult = Math.max(0, listTop - (banner?.getBoundingClientRect().height ?? 0));
        if (column.scrollTop > firstResult) column.scrollTop = firstResult;
    }, [filteredCards]);

    const updateFilter = (key: keyof FilterState, value: string | number) => {
        setFilters(prev => ({ ...prev, [key]: value }));
    };

    const clearFilters = () => { setFilters(DEFAULT_FILTERS); setActiveSlot(null); };

    // Transient toast for add confirmations + the "tap a slot first" hint
    // for users who tap a catalog card without an active slot. Snapshots
    // the pre-add team state so the Undo button can restore it.
    const [toast, setToast] = useState<ToastState | null>(null);
    const toastSeqRef = useRef(0);

    // Auto-dismiss the toast 4s after it appears. The seq guards against
    // an earlier timer clearing a newer toast that replaced it before the
    // original 4s elapsed.
    useEffect(() => {
        if (!toast) return;
        const seqAtMount = toast.seq;
        const t = setTimeout(() => {
            setToast(prev => (prev && prev.seq === seqAtMount ? null : prev));
        }, 4000);
        return () => clearTimeout(t);
    }, [toast]);

    const showToast = useCallback((message: string, undoSnapshot: Team | null) => {
        toastSeqRef.current += 1;
        setToast({ message, undoSnapshot, seq: toastSeqRef.current });
    }, []);

    const handleUndo = useCallback(() => {
        if (!toast?.undoSnapshot) return;
        teamStore.dispatch({ type: 'LOAD', team: toast.undoSnapshot });
        setToast(null);
    }, [toast, teamStore]);

    const handleAddCard = useCallback((card: Card) => {
        // No active slot → can't route the card anywhere. Show a hint
        // instead of silently no-op'ing (the silent no-op was the
        // single biggest "what's happening?" mobile gripe).
        if (!activeSlot) {
            showToast(isPhoneLayout()
                ? 'Tap a slot first, then pick a card to fill it.'
                : 'Select a slot first, or drag the card onto one.', null);
            return;
        }
        // Snapshot pre-add team for Undo. JSON round-trip is safe — the
        // Team shape is plain JSON, and the reducer treats LOAD as a
        // full replacement.
        const snapshot: Team = JSON.parse(JSON.stringify(teamStore.team));

        // Build a human-readable slot label up front (activeSlot will be
        // cleared by the end of this function).
        const slotName = slotLabelOf(activeSlot);

        // The catalog is filtered to the active slot, but check the placement
        // itself rather than trust whatever was on screen when the tap landed.
        const slotKey = slotKeyFor(activeSlot, card);
        if (!getEligibleSlots(card).has(slotKey)) {
            showToast(`${card.name} isn't eligible for ${slotName}.`, null);
            return;
        }
        const displaced = REQUIRED_SLOT_KEYS.includes(slotKey) ? teamStore.slotMap.get(slotKey) : undefined;
        teamStore.addToSlot(card, slotKey);
        setActiveSlot(null);
        showToast(displaced && displaced.card.id !== card.id
            ? `${card.name} replaced ${displaced.card.name} at ${slotName}`
            : `Added ${card.name} to ${slotName}`, snapshot);
    }, [activeSlot, teamStore, showToast]);

    // Removing a card (its ✕, or dragging it off the roster) is as easy to
    // do by accident as a replacement, so it gets the same Undo.
    const handleRemoveCard = useCallback((cardId: string) => {
        const slot = teamStore.team.slots.find(s => s.card.id === cardId);
        if (!slot) return;
        const snapshot: Team = JSON.parse(JSON.stringify(teamStore.team));
        teamStore.removeCard(cardId);
        showToast(`Removed ${slot.card.name}`, snapshot);
    }, [teamStore, showToast]);

    // A card dropped on a filled lineup or rotation slot takes the slot and
    // its occupant leaves the roster. That is as easy to do by accident as a
    // tapped replacement, so the panels' drops get the same Undo.
    const dropStore: TeamStore = {
        ...teamStore,
        addToSlot: (card, slotKey) => {
            const displaced = REQUIRED_SLOT_KEYS.includes(slotKey) ? teamStore.slotMap.get(slotKey) : undefined;
            teamStore.addToSlot(card, slotKey);
            if (displaced && displaced.card.id !== card.id) {
                showToast(`${card.name} replaced ${displaced.card.name}`, JSON.parse(JSON.stringify(teamStore.team)));
            }
        },
    };

    const handleSlotClick = useCallback((slot: SlotSelection | null) => {
        setActiveSlot(prev => {
            if (prev && slot && prev.type === slot.type) {
                if ('slotKey' in prev && 'slotKey' in slot && prev.slotKey === slot.slotKey) return null;
                if (!('slotKey' in prev) && !('slotKey' in slot)) return null;
            }
            return slot;
        });
    }, []);

    // A filled lineup or rotation slot is being replaced, not filled.
    const replacing = activeSlot && 'slotKey' in activeSlot ? teamStore.slotMap.get(activeSlot.slotKey) : undefined;
    const slotLabel = !activeSlot ? null
        : replacing ? `Replacing ${replacing.card.name} (${slotLabelOf(activeSlot)})`
        : pickingFirstBase ? 'Picking for 1B (any hitter; fielding penalty if not a 1B)'
        : activeSlot.type === 'bullpen' ? 'Picking for the bullpen (RP / CL)'
        : activeSlot.type === 'bench' ? 'Picking for the bench'
        : `Picking for ${slotLabelOf(activeSlot)}`;

    const emptyMessage = !activeSlot ? undefined
        : activeSlot.type === 'field' ? `No ${activeSlot.filterPos} cards match these filters.`
        : activeSlot.type === 'starter' ? 'No starting pitchers match these filters.'
        : activeSlot.type === 'bullpen' ? 'No relievers or closers match these filters.'
        : 'No bench hitters match these filters.';

    const [saving, setSaving] = useState(false);
    const [lineupName, setLineupName] = useState(editingLineup?.name || '');

    // Why the lineup can't be played yet, so problems are fixed here rather
    // than discovered in the lobby. Collapsed to a count until asked for.
    const { validation } = teamStore;
    const playerCount = teamStore.team.slots.length;
    const pointsOver = teamStore.totalPoints - 5000;
    const [issuesOpen, setIssuesOpen] = useState(false);

    // The roster lives only in memory, so leaving the builder drops whatever
    // has not been saved. Remember what it opened with and ask first.
    const [openedWith] = useState(() => rosterSignature(teamStore.team, lineupName));
    const unsaved = rosterSignature(teamStore.team, lineupName) !== openedWith;
    const confirmLeave = () =>
        !unsaved || confirm('Leave without saving? Your changes to this lineup will be lost.');
    const handleBack = () => {
        if (confirmLeave()) onBack?.();
    };

    // Runs after every render so the parent always holds the current answer.
    useEffect(() => {
        if (!leaveGuardRef) return;
        leaveGuardRef.current = confirmLeave;
        return () => { leaveGuardRef.current = null; };
    });

    // A reload or a closed tab drops the roster as well. The page cannot ask
    // in its own words there; the browser shows its standard prompt.
    useEffect(() => {
        if (!unsaved) return;
        const warn = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [unsaved]);

    // Saving without a name asks for one in the name field itself, and a
    // failed save says so under the header: the browser's prompt() and
    // alert() boxes were the only native dialogs left in the builder.
    const nameInputRef = useRef<HTMLInputElement>(null);
    const [nameMissing, setNameMissing] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    const handleSave = async () => {
        const name = lineupName.trim();
        if (!name) {
            setNameMissing(true);
            nameInputRef.current?.focus();
            return;
        }
        setLineupName(name);
        setSaveError(null);
        setSaving(true);
        try {
            const teamData = JSON.parse(JSON.stringify(teamStore.team));
            if (editingLineup) {
                await updateLineup(editingLineup.id, name, teamData);
            } else {
                await createLineup(name, teamData);
            }
            if (onBack) onBack();
        } catch (err: any) {
            setSaveError(err?.message || 'unknown error');
        } finally {
            setSaving(false);
        }
    };

    // Dragging a roster card out of the roster panels and dropping it
    // anywhere else in the builder removes it. Removal needs a real drop, so
    // a cancelled drag (Esc, or a release outside the window) leaves the
    // roster alone.
    const handleRemoveDragOver = (e: React.DragEvent) => {
        if (!isRemoveTarget(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
    };

    const handleRemoveDrop = (e: React.DragEvent) => {
        if (!isRemoveTarget(e)) return;
        e.preventDefault();
        const cardId = e.dataTransfer.getData('application/card-id');
        if (cardId) handleRemoveCard(cardId);
        // A removed bench or bullpen card unmounts before its dragend fires,
        // so the drag has to be ended here.
        dragStore.endDrag();
    };

    return (
        <div
            className={`team-builder${activeSlot ? ' picking' : ''}`}
            onDragOver={handleRemoveDragOver}
            onDrop={handleRemoveDrop}
        >
            <header className="tb-header">
                <div className="tb-header-left">
                    {onBack && (
                        <button
                            className="header-btn back-btn"
                            onClick={handleBack}
                            aria-label="Back to lineups"
                            title="Back to lineups"
                        >&larr;</button>
                    )}
                    <input
                        ref={nameInputRef}
                        className={`lineup-name-input${nameMissing ? ' missing' : ''}`}
                        value={lineupName}
                        onChange={e => { setLineupName(e.target.value); setNameMissing(false); }}
                        placeholder={nameMissing ? 'Add a name to save' : 'Lineup name...'}
                        aria-label="Lineup name"
                        aria-invalid={nameMissing || undefined}
                    />
                    {validation.valid ? (
                        <span className="tb-playable">&#10003; Playable</span>
                    ) : (
                        <button
                            type="button"
                            className="header-btn tb-issues-btn"
                            onClick={() => setIssuesOpen(open => !open)}
                            aria-expanded={issuesOpen}
                            aria-controls="tb-issues"
                        >
                            {validation.errors.length} {validation.errors.length === 1 ? 'issue' : 'issues'}
                        </button>
                    )}
                </div>
                <div className="tb-header-stats">
                    {/* A roster still being filled is not an error: amber until
                        20, red only for a real problem. */}
                    <span className={`header-stat ${playerCount < 20 ? 'incomplete' : playerCount > 20 ? 'over-cap' : ''}`}>
                        {playerCount} / 20 players
                    </span>
                    <span className="divider">|</span>
                    <span className={`header-stat ${pointsOver > 0 ? 'over-cap' : ''}`}>
                        {teamStore.totalPoints.toLocaleString()} / 5,000 pts
                        {pointsOver > 0 && <span className="tb-over-amount"> ({pointsOver.toLocaleString()} over)</span>}
                    </span>
                    <span className="divider">|</span>
                    <button
                        className={`header-btn save-btn${unsaved ? ' unsaved' : ''}`}
                        onClick={handleSave}
                        disabled={saving}
                        title={unsaved ? 'Unsaved changes' : undefined}
                    >
                        {/* An unplayable lineup can still be saved to finish
                            later; the label says that is what is happening. */}
                        {saving ? 'Saving...' : validation.valid ? 'Save' : <>Save<span className="save-draft-word"> draft</span></>}
                    </button>
                    <button className="header-btn clear-btn" onClick={() => {
                        if (teamStore.team.slots.length === 0 || confirm('Clear entire roster?')) {
                            teamStore.clearTeam();
                        }
                    }}>Clear<span className="tb-clear-word"> roster</span></button>
                </div>
            </header>

            {saveError && (
                <div className="tb-save-error" role="alert">
                    <span>Save failed: {saveError}</span>
                    <button type="button" onClick={() => setSaveError(null)} aria-label="Dismiss">&times;</button>
                </div>
            )}

            {issuesOpen && !validation.valid && (
                <ul className="tb-issues" id="tb-issues">
                    {validation.errors.map((error, i) => <li key={i}>{error}</li>)}
                </ul>
            )}

            <div className="tb-body">
                <div className="tb-catalog" ref={catalogColumnRef}>
                    {slotLabel && (
                        <div className="tb-slot-banner">
                            {slotLabel}
                            <button onClick={() => setActiveSlot(null)}>Cancel</button>
                        </div>
                    )}
                    <FilterBar
                        filters={effectiveFilters}
                        options={filterOptions}
                        onChange={updateFilter}
                        onRulesChange={(rules) => setFilters(prev => ({ ...prev, rules }))}
                        onClear={clearFilters}
                        resultCount={filteredCards.length}
                        totalCount={cards.length}
                        // A field, rotation or bullpen slot fixes the position;
                        // the bench only forces hitters, so it stays editable.
                        positionLocked={!!activeSlot && activeSlot.type !== 'bench'}
                    />
                    <CardCatalog
                        cards={filteredCards}
                        rosterCardIds={teamStore.rosterCardIds}
                        onAddCard={handleAddCard}
                        dragStore={dragStore}
                        emptyMessage={emptyMessage}
                        // Keeps the slot being filled; only the user's own
                        // filters go back to their defaults.
                        onResetFilters={() => setFilters(DEFAULT_FILTERS)}
                    />
                </div>

                <div className="tb-sidebar">
                    <RosterPanel
                        teamStore={dropStore}
                        dragStore={dragStore}
                        activeSlot={activeSlot}
                        onSlotClick={handleSlotClick}
                        onRemoveCard={handleRemoveCard}
                    />
                    <BenchPanel
                        teamStore={teamStore}
                        dragStore={dragStore}
                        activeSlot={activeSlot}
                        onSlotClick={handleSlotClick}
                        onRemoveCard={handleRemoveCard}
                    />
                </div>

                <div className="tb-lineup-bar">
                    <LineupBar
                        teamStore={dropStore}
                        dragStore={dragStore}
                        activeSlot={activeSlot}
                        onSlotClick={handleSlotClick}
                        onRemoveCard={handleRemoveCard}
                    />
                </div>

                {/* Toast: a grid item laid over the bottom edge of the catalog
                    cell, so it sits just above the lineup bar instead of on
                    top of the slot that was just filled. Renders the message
                    and an Undo button when an add just happened (snapshot
                    present) or just the message for hints (snapshot null).
                    Auto-dismisses after 4s via the useEffect above. */}
                {toast && (
                    <div className="tb-toast" role="status">
                        <span className="tb-toast-msg">{toast.message}</span>
                        {toast.undoSnapshot && (
                            <button className="tb-toast-undo" onClick={handleUndo}>Undo</button>
                        )}
                        <button
                            className="tb-toast-dismiss"
                            onClick={() => setToast(null)}
                            aria-label="Dismiss"
                        >&times;</button>
                    </div>
                )}
            </div>
        </div>
    );
}
