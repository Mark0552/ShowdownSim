import { useState, useRef, useEffect } from 'react';
import type { PitcherCard } from '../../types/cards';
import type { TeamStore } from '../../store/teamStore';
import type { DragStore } from '../../store/dragStore';
import type { RosterSlot } from '../../types/team';
import { STARTER_SLOT_DEFS } from '../../types/team';
import CardTooltip from '../cards/CardTooltip';
import { useKeepCardInPlace } from './keepCardInPlace';
import './RosterPanel.css';

export type SlotSelection =
    | { type: 'field'; slotKey: string; filterPos: string }
    | { type: 'starter'; slotKey: string }
    | { type: 'bullpen' }
    | { type: 'bench' };

interface Props {
    teamStore: TeamStore;
    dragStore: DragStore;
    activeSlot: SlotSelection | null;
    onSlotClick: (slot: SlotSelection | null) => void;
    /** Removes a card from the ✕ button. The builder passes one that offers
     *  Undo; without it the card is simply removed. */
    onRemoveCard?: (cardId: string) => void;
}

export default function RosterPanel({ teamStore, dragStore, activeSlot, onSlotClick, onRemoveCard }: Props) {
    const { slotMap, starterSlots, bullpenSlots, benchSlots,
            removeCard, swapSlots, addToSlot } = teamStore;
    const removeFromButton = onRemoveCard ?? removeCard;
    const { draggedCard, eligibleSlots, startDrag, endDrag } = dragStore;
    const [hoverCard, setHoverCard] = useState<RosterSlot | null>(null);
    const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [dragIdx, setDragIdx] = useState<number | null>(null);
    const { rootRef, remember } = useKeepCardInPlace();

    /** Swap the starter at `idx` with the slot above (-1) or below (+1). */
    const moveInRotation = (e: React.MouseEvent, idx: number, dir: -1 | 1, cardId: string) => {
        e.stopPropagation();
        const to = STARTER_SLOT_DEFS[idx + dir];
        if (!to) return;
        remember(cardId, (e.currentTarget as HTMLElement).closest('.rp-card'));
        swapSlots(STARTER_SLOT_DEFS[idx].key, to.key);
    };

    const isActive = (slot: SlotSelection) => {
        if (!activeSlot) return false;
        if (activeSlot.type !== slot.type) return false;
        if ('slotKey' in activeSlot && 'slotKey' in slot) return activeSlot.slotKey === slot.slotKey;
        return true;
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

    // If the hovered card was removed (drag-to-delete, swap, etc.), the
    // onMouseLeave may not fire — clear the popup when the underlying data
    // no longer contains the hovered card.
    useEffect(() => {
        if (!hoverCard) return;
        const stillPresent =
            starterSlots.some(s => s.card.id === hoverCard.card.id) ||
            bullpenSlots.some(s => s.card.id === hoverCard.card.id);
        if (!stillPresent) {
            if (hoverTimer.current) clearTimeout(hoverTimer.current);
            setHoverCard(null);
        }
    }, [starterSlots, bullpenSlots]); // eslint-disable-line react-hooks/exhaustive-deps

    // Starter drag — set card data so other panels can accept
    const handleStarterDragStart = (e: React.DragEvent, idx: number, slot: RosterSlot) => {
        setDragIdx(idx);
        e.dataTransfer.setData('application/card-id', slot.card.id);
        e.dataTransfer.setData('application/source-slot', slot.assignedPosition);
        e.dataTransfer.effectAllowed = 'move';
        startDrag(slot.card);
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        setHoverCard(null);
    };

    const handleStarterDragOver = (e: React.DragEvent, slotKey: string) => {
        if (draggedCard && eligibleSlots.has(slotKey)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
        }
    };

    const handleStarterDragEnd = () => {
        setDragIdx(null);
        endDrag();
    };

    const handleStarterDrop = (e: React.DragEvent, slotKey: string) => {
        e.preventDefault();
        setDragIdx(null);
        if (!draggedCard || !eligibleSlots.has(slotKey)) return;
        const sourceSlot = e.dataTransfer.getData('application/source-slot');
        if (sourceSlot.startsWith('Starter-')) {
            // Reordering the rotation: trade places with the pitcher already
            // in the target slot instead of replacing him.
            swapSlots(sourceSlot, slotKey);
        } else {
            if (sourceSlot) removeCard(draggedCard.id);
            addToSlot(draggedCard, slotKey);
        }
        endDrag();
    };

    // Bullpen drag
    const handleBullpenDragStart = (e: React.DragEvent, slot: RosterSlot) => {
        e.dataTransfer.setData('application/card-id', slot.card.id);
        e.dataTransfer.setData('application/source-slot', slot.assignedPosition);
        e.dataTransfer.effectAllowed = 'move';
        startDrag(slot.card);
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        setHoverCard(null);
    };

    const handleBullpenDragOver = (e: React.DragEvent) => {
        if (draggedCard && (eligibleSlots.has('Reliever') || eligibleSlots.has('Closer') || eligibleSlots.has('bullpen'))) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
        }
    };

    const handleBullpenDrop = (e: React.DragEvent) => {
        e.preventDefault();
        const sourceSlot = e.dataTransfer.getData('application/source-slot');
        if (draggedCard && draggedCard.type === 'pitcher' && (eligibleSlots.has('Reliever') || eligibleSlots.has('Closer'))) {
            if (sourceSlot) removeCard(draggedCard.id);
            const role = (draggedCard as PitcherCard).role;
            addToSlot(draggedCard, role === 'Starter' ? 'Reliever' : role);
            endDrag();
        }
    };

    return (
        <div className="roster-panel" ref={rootRef}>
            {/* Starting Rotation */}
            <div className="rp-section">
                {/* "Starting" is dropped on a phone, where the narrow sidebar
                    wrapped the heading onto two lines. */}
                <h3><span className="rp-h-extra">Starting </span>Rotation</h3>
                <div className="rp-card-grid">
                    {STARTER_SLOT_DEFS.map((def, idx) => {
                        const slot = slotMap.get(def.key);
                        const isDropTarget = draggedCard && eligibleSlots.has(def.key);
                        return (
                            <div
                                key={def.key}
                                data-card-id={slot?.card.id}
                                className={`rp-card ${slot ? 'filled reorderable' : 'empty'} ${isActive({ type: 'starter', slotKey: def.key }) ? 'active' : ''} ${dragIdx === idx ? 'dragging' : ''} ${isDropTarget ? 'drop-target' : ''}`}
                                onClick={() => onSlotClick({ type: 'starter', slotKey: def.key })}
                                draggable={!!slot}
                                onDragStart={(e) => slot && handleStarterDragStart(e, idx, slot)}
                                onDragOver={(e) => handleStarterDragOver(e, def.key)}
                                onDragEnd={handleStarterDragEnd}
                                onDrop={(e) => handleStarterDrop(e, def.key)}
                                onPointerEnter={(e) => slot && e.pointerType === 'mouse' && handleMouseEnter(slot)}
                                onPointerLeave={handleMouseLeave}
                            >
                                <span className="rp-card-label">{def.label}</span>
                                {slot ? (
                                    <>
                                        <div className="rp-card-img-wrap">
                                            <img src={slot.card.imagePath} alt="" className="rp-card-img" draggable={false} />
                                            {/* Mobile-only (CSS): remove, on the image's corner. */}
                                            <button
                                                className="mobile-ctl-x"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    removeFromButton(slot.card.id);
                                                }}
                                                aria-label="Remove from rotation"
                                            >✕</button>
                                        </div>
                                        <span className="rp-card-name">{slot.card.name}</span>
                                        <span className="rp-card-sub">{slot.card.points}pt</span>
                                        {/* Mobile-only: reorder the rotation. Up / down, as the
                                            rotation is a column there. */}
                                        <div className="rp-mobile-ctl">
                                            <button
                                                className="mobile-ctl-arrow"
                                                disabled={idx === 0}
                                                onClick={(e) => moveInRotation(e, idx, -1, slot.card.id)}
                                                aria-label="Move up in rotation"
                                            >&uarr;</button>
                                            <button
                                                className="mobile-ctl-arrow"
                                                disabled={idx === STARTER_SLOT_DEFS.length - 1}
                                                onClick={(e) => moveInRotation(e, idx, 1, slot.card.id)}
                                                aria-label="Move down in rotation"
                                            >&darr;</button>
                                        </div>
                                    </>
                                ) : (
                                    <div className="rp-card-empty">{isDropTarget ? 'Drop here' : <><span className="fill-hint-touch">Tap to fill</span><span className="fill-hint-mouse">Click or drop a card</span></>}</div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Bullpen */}
            <div className="rp-section">
                <h3>Bullpen ({bullpenSlots.length})</h3>
                <div className="rp-card-grid">
                    {bullpenSlots.map(slot => (
                        <div
                            key={slot.card.id}
                            className="rp-card filled"
                            draggable
                            onDragStart={(e) => handleBullpenDragStart(e, slot)}
                            onDragEnd={endDrag}
                            onPointerEnter={(e) => e.pointerType === 'mouse' && handleMouseEnter(slot)}
                            onPointerLeave={handleMouseLeave}
                        >
                            <span className="rp-card-label">{slot.assignedPosition === 'Closer' ? 'CL' : 'RP'}</span>
                            <div className="rp-card-img-wrap">
                                <img src={slot.card.imagePath} alt="" className="rp-card-img" draggable={false} />
                                {/* Mobile-only remove. The bullpen has no fixed slot
                                    positions, so there are no reorder arrows. */}
                                <button
                                    className="mobile-ctl-x"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        removeFromButton(slot.card.id);
                                    }}
                                    aria-label="Remove from bullpen"
                                >✕</button>
                            </div>
                            <span className="rp-card-name">{slot.card.name}</span>
                            <span className="rp-card-sub">{slot.card.points}pt</span>
                        </div>
                    ))}
                    {bullpenSlots.length + benchSlots.length < 7 && (
                        <div
                            className={`rp-card empty ${isActive({ type: 'bullpen' }) ? 'active' : ''} ${draggedCard && (eligibleSlots.has('Reliever') || eligibleSlots.has('Closer')) ? 'drop-target' : ''}`}
                            onClick={() => onSlotClick({ type: 'bullpen' })}
                            onDragOver={handleBullpenDragOver}
                            onDrop={handleBullpenDrop}
                        >
                            <div className="rp-card-empty">{draggedCard && (eligibleSlots.has('Reliever') || eligibleSlots.has('Closer')) ? 'Drop here' : '+ RP/CL'}</div>
                        </div>
                    )}
                </div>
            </div>

            {hoverCard && <CardTooltip card={hoverCard.card} />}
        </div>
    );
}
