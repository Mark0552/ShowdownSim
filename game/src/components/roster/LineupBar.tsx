import { useState, useRef, useEffect } from 'react';
import type { TeamStore } from '../../store/teamStore';
import type { DragStore } from '../../store/dragStore';
import type { SlotSelection } from './RosterPanel';
import type { RosterSlot } from '../../types/team';
import { LINEUP_SLOT_DEFS } from '../../types/team';
import type { FieldPosition } from '../../types/cards';
import CardTooltip from '../cards/CardTooltip';
import { fieldingPenalty } from '../../lib/fielding';
import { canPlayPosition } from '../../data/parsePosition';
import { useKeepCardInPlace } from './keepCardInPlace';
import './LineupBar.css';

interface Props {
    teamStore: TeamStore;
    dragStore: DragStore;
    activeSlot: SlotSelection | null;
    onSlotClick: (slot: SlotSelection | null) => void;
    /** Removes a card from the ✕ button. The builder passes one that offers
     *  Undo; without it the card is simply removed. */
    onRemoveCard?: (cardId: string) => void;
}

// A unique marker so we know the drag originated from within the lineup
const LINEUP_DRAG_MARKER = 'application/lineup-internal';

export default function LineupBar({ teamStore, dragStore, activeSlot, onSlotClick, onRemoveCard }: Props) {
    const { lineupOrder, slotMap, setSlotOrder, removeCard, addToSlot } = teamStore;
    const removeFromButton = onRemoveCard ?? removeCard;
    const { draggedCard, eligibleSlots, startDrag, endDrag } = dragStore;
    const [hoverCard, setHoverCard] = useState<RosterSlot | null>(null);
    const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const isInternalDrag = useRef(false);
    const { rootRef, remember } = useKeepCardInPlace();

    /** Swap the card at `idx` one place left (-1) or right (+1). */
    const moveInOrder = (e: React.MouseEvent, idx: number, dir: -1 | 1, cardId: string) => {
        e.stopPropagation();
        const to = idx + dir;
        if (to < 0 || to >= lineupOrder.length) return;
        remember(cardId, (e.currentTarget as HTMLElement).closest('.lineup-card'));
        const next = [...lineupOrder];
        [next[to], next[idx]] = [next[idx], next[to]];
        setSlotOrder(next);
    };

    const isActive = (slotKey: string) =>
        activeSlot?.type === 'field' && activeSlot.slotKey === slotKey;

    // The slot order, and the batting numbers derived from it, live in the
    // team store so they are saved with the team and follow Clear / Undo.
    const defMap = new Map(LINEUP_SLOT_DEFS.map(d => [d.key, d]));
    const display = lineupOrder.map(key => ({
        key,
        label: defMap.get(key)!.label,
        filterPos: defMap.get(key)!.filterPos,
        slot: slotMap.get(key) || null,
    }));

    // If the hovered slot's card was removed (drag-to-delete, etc.), the
    // onMouseLeave may not fire — clear hover when the slot map changes.
    useEffect(() => {
        if (hoverCard && !slotMap.has(hoverCard.assignedPosition)) {
            if (hoverTimer.current) clearTimeout(hoverTimer.current);
            setHoverCard(null);
        }
    }, [slotMap]); // eslint-disable-line react-hooks/exhaustive-deps

    // ---- INTERNAL lineup reorder drag ----
    const handleInternalDragStart = (e: React.DragEvent, idx: number, slot: RosterSlot) => {
        isInternalDrag.current = true;
        // Set the internal marker
        e.dataTransfer.setData(LINEUP_DRAG_MARKER, String(idx));
        // Also set card-id + source so other panels CAN accept if dropped there
        e.dataTransfer.setData('application/card-id', slot.card.id);
        e.dataTransfer.setData('application/source-slot', slot.assignedPosition);
        e.dataTransfer.effectAllowed = 'move';
        startDrag(slot.card);
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        setHoverCard(null);
        (e.currentTarget as HTMLElement).classList.add('dragging');
    };

    const handleInternalDragEnd = (e: React.DragEvent) => {
        isInternalDrag.current = false;
        (e.currentTarget as HTMLElement).classList.remove('dragging');
        endDrag();
    };

    const handleDragOver = (e: React.DragEvent, slotKey: string) => {
        // Always allow if it's an internal reorder
        if (isInternalDrag.current) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            return;
        }
        // External drop — only if eligible
        if (draggedCard && eligibleSlots.has(slotKey)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
        }
    };

    const handleDrop = (e: React.DragEvent, targetIdx: number, slotKey: string) => {
        e.preventDefault();

        // Check if this is an internal lineup reorder
        const internalFrom = e.dataTransfer.getData(LINEUP_DRAG_MARKER);
        if (internalFrom !== '') {
            // Internal reorder — just swap card positions in the visual order
            const fromIdx = parseInt(internalFrom);
            if (fromIdx === targetIdx) return;
            const newOrder = [...lineupOrder];
            const [moved] = newOrder.splice(fromIdx, 1);
            newOrder.splice(targetIdx, 0, moved);
            setSlotOrder(newOrder);
            return;
        }

        // External drop (from catalog or another panel)
        const sourceSlot = e.dataTransfer.getData('application/source-slot');
        if (draggedCard && eligibleSlots.has(slotKey)) {
            if (sourceSlot) removeCard(draggedCard.id);
            addToSlot(draggedCard, slotKey);
            endDrag();
        }
    };

    // The hover tooltip opens for a mouse pointer only (see onPointerEnter
    // below). A tap on a phone also "hovers", and the tooltip it opened sat
    // over the screen with no way to close it.
    const handleMouseEnter = (slot: RosterSlot) => {
        if (draggedCard) return;
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => setHoverCard(slot), 400);
    };

    const handleMouseLeave = () => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        setHoverCard(null);
    };

    return (
        <div className="lineup-bar" ref={rootRef}>
            <div className="lineup-header">
                <h3>Starting Lineup — Batting Order</h3>
            </div>
            <div className="lineup-slots">
                {display.map(({ key, label, filterPos, slot }, idx) => {
                    const order = slot?.battingOrder;
                    const isDropTarget = !isInternalDrag.current && draggedCard && eligibleSlots.has(key);
                    // Badge the 1B slot when the assigned hitter isn't native (legal
                    // per rulebook, but user should see the -1 / -2 fielding penalty).
                    const penalty = slot ? fieldingPenalty(slot.card, filterPos).penalty : 0;
                    // Anywhere else but DH a hitter must have the position on his
                    // card, or the saved lineup cannot be played (teamRules), so
                    // that is not a penalty but a problem to fix here.
                    const illegal = !!slot && slot.card.type === 'hitter'
                        && filterPos !== '1B' && filterPos !== 'DH'
                        && !canPlayPosition(slot.card.positions, filterPos as FieldPosition);
                    return (
                        <div
                            key={key}
                            data-card-id={slot?.card.id}
                            className={`lineup-card ${slot ? 'filled' : 'empty'} ${isActive(key) ? 'active' : ''} ${isDropTarget ? 'drop-target' : ''}`}
                            onClick={() => onSlotClick({ type: 'field', slotKey: key, filterPos })}
                            draggable={!!slot}
                            onDragStart={(e) => slot && handleInternalDragStart(e, idx, slot)}
                            onDragEnd={handleInternalDragEnd}
                            onDragOver={(e) => handleDragOver(e, key)}
                            onDrop={(e) => handleDrop(e, idx, key)}
                            onPointerEnter={(e) => slot && e.pointerType === 'mouse' && handleMouseEnter(slot)}
                            onPointerLeave={handleMouseLeave}
                        >
                            {order != null && <span className="lineup-order">{order}</span>}
                            <span className="lineup-pos">{label}</span>
                            {slot ? (
                                <>
                                    <div className="lineup-img-wrap">
                                        <img src={slot.card.imagePath} alt="" className="lineup-img" draggable={false} />
                                        {/* Mobile-only (CSS), on the image's corner: away from
                                            the reorder arrows it used to sit 4px from. */}
                                        <button
                                            className="mobile-ctl-x"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                removeFromButton(slot.card.id);
                                            }}
                                            aria-label="Remove from lineup"
                                        >✕</button>
                                    </div>
                                    <span className="lineup-name">{slot.card.name}</span>
                                    <span className="lineup-pts">{slot.card.points}pt</span>
                                    {illegal ? (
                                        <span
                                            className="lineup-penalty illegal"
                                            title={`${slot.card.name} cannot play ${filterPos}: the lineup can't be played until he moves`}
                                        >
                                            ILLEGAL
                                        </span>
                                    ) : penalty < 0 && (
                                        <span className="lineup-penalty" title={`Out of position at ${filterPos} — ${penalty} fielding`}>
                                            OOP {penalty}
                                        </span>
                                    )}
                                    {/* Mobile-only reorder arrows (visible via CSS at <=899px).
                                        On desktop the user drags instead. */}
                                    <div className="lineup-mobile-ctl">
                                        <button
                                            className="mobile-ctl-arrow"
                                            disabled={idx === 0}
                                            onClick={(e) => moveInOrder(e, idx, -1, slot.card.id)}
                                            aria-label="Move left in batting order"
                                        >&lt;</button>
                                        <button
                                            className="mobile-ctl-arrow"
                                            disabled={idx === display.length - 1}
                                            onClick={(e) => moveInOrder(e, idx, 1, slot.card.id)}
                                            aria-label="Move right in batting order"
                                        >&gt;</button>
                                    </div>
                                </>
                            ) : (
                                <div className="lineup-empty">{isDropTarget ? 'Drop here' : <><span className="fill-hint-touch">Tap to fill</span><span className="fill-hint-mouse">Click or drop a card</span></>}</div>
                            )}
                        </div>
                    );
                })}
            </div>

            {hoverCard && <CardTooltip card={hoverCard.card} />}
        </div>
    );
}
