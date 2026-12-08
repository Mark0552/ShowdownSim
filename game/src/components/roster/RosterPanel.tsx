import { useState, useRef, useEffect } from 'react';
import type { PitcherCard } from '../../types/cards';
import type { TeamStore } from '../../store/teamStore';
import type { DragStore } from '../../store/dragStore';
import type { RosterSlot } from '../../types/team';
import { STARTER_SLOT_DEFS } from '../../types/team';
import CardTooltip from '../cards/CardTooltip';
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
}

export default function RosterPanel({ teamStore, dragStore, activeSlot, onSlotClick }: Props) {
    const { slotMap, starterSlots, bullpenSlots, benchSlots,
            removeCard, swapSlots, addToSlot } = teamStore;
    const { draggedCard, eligibleSlots, startDrag, endDrag } = dragStore;
    const [hoverCard, setHoverCard] = useState<RosterSlot | null>(null);
    const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [dragIdx, setDragIdx] = useState<number | null>(null);

    const isActive = (slot: SlotSelection) => {
        if (!activeSlot) return false;
        if (activeSlot.type !== slot.type) return false;
        if ('slotKey' in activeSlot && 'slotKey' in slot) return activeSlot.slotKey === slot.slotKey;
        return true;
    };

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

    // `slot` is whatever the source cell holds when the drag ends: nothing
    // after a move, the other pitcher after a swap.
    const handleStarterDragEnd = (e: React.DragEvent, slot: RosterSlot | undefined) => {
        setDragIdx(null);
        endDrag();
        if (!slot) return;
        const dropTarget = document.elementFromPoint(e.clientX, e.clientY);
        const isInsideRoster = dropTarget?.closest('.lineup-bar, .roster-panel, .bench-panel');
        if (!isInsideRoster) removeCard(slot.card.id);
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

    const handleBullpenDragEnd = (e: React.DragEvent, slot: RosterSlot) => {
        endDrag();
        const dropTarget = document.elementFromPoint(e.clientX, e.clientY);
        const isInsideRoster = dropTarget?.closest('.lineup-bar, .roster-panel, .bench-panel');
        if (!isInsideRoster) removeCard(slot.card.id);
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
        <div className="roster-panel">
            {/* Starting Rotation */}
            <div className="rp-section">
                <h3>Starting Rotation</h3>
                <div className="rp-card-grid">
                    {STARTER_SLOT_DEFS.map((def, idx) => {
                        const slot = slotMap.get(def.key);
                        const isDropTarget = draggedCard && eligibleSlots.has(def.key);
                        return (
                            <div
                                key={def.key}
                                className={`rp-card ${slot ? 'filled' : 'empty'} ${isActive({ type: 'starter', slotKey: def.key }) ? 'active' : ''} ${dragIdx === idx ? 'dragging' : ''} ${isDropTarget ? 'drop-target' : ''}`}
                                onClick={() => onSlotClick({ type: 'starter', slotKey: def.key })}
                                draggable={!!slot}
                                onDragStart={(e) => slot && handleStarterDragStart(e, idx, slot)}
                                onDragOver={(e) => handleStarterDragOver(e, def.key)}
                                onDragEnd={(e) => handleStarterDragEnd(e, slot)}
                                onDrop={(e) => handleStarterDrop(e, def.key)}
                                onMouseEnter={() => slot && handleMouseEnter(slot)}
                                onMouseLeave={handleMouseLeave}
                            >
                                <span className="rp-card-label">{def.label}</span>
                                {slot ? (
                                    <>
                                        <img src={slot.card.imagePath} alt="" className="rp-card-img" draggable={false} />
                                        <span className="rp-card-name">{slot.card.name}</span>
                                        <span className="rp-card-sub">{slot.card.points}pt</span>
                                        {/* Mobile-only controls: ←/→ reorder rotation, ✕ remove. */}
                                        <div className="rp-mobile-ctl">
                                            <button
                                                className="mobile-ctl-arrow"
                                                disabled={idx === 0}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    if (idx === 0) return;
                                                    swapSlots(def.key, STARTER_SLOT_DEFS[idx - 1].key);
                                                }}
                                                aria-label="Move up in rotation"
                                            >&lt;</button>
                                            <button
                                                className="mobile-ctl-arrow"
                                                disabled={idx === STARTER_SLOT_DEFS.length - 1}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    if (idx === STARTER_SLOT_DEFS.length - 1) return;
                                                    swapSlots(def.key, STARTER_SLOT_DEFS[idx + 1].key);
                                                }}
                                                aria-label="Move down in rotation"
                                            >&gt;</button>
                                            <button
                                                className="mobile-ctl-x"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    removeCard(slot.card.id);
                                                }}
                                                aria-label="Remove from rotation"
                                            >✕</button>
                                        </div>
                                    </>
                                ) : (
                                    <div className="rp-card-empty">{isDropTarget ? 'Drop here' : 'Tap\nto fill'}</div>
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
                            onDragEnd={(e) => handleBullpenDragEnd(e, slot)}
                            onMouseEnter={() => handleMouseEnter(slot)}
                            onMouseLeave={handleMouseLeave}
                        >
                            <span className="rp-card-label">{slot.assignedPosition === 'Closer' ? 'CL' : 'RP'}</span>
                            <img src={slot.card.imagePath} alt="" className="rp-card-img" draggable={false} />
                            <span className="rp-card-name">{slot.card.name}</span>
                            <span className="rp-card-sub">{slot.card.points}pt</span>
                            {/* Mobile-only ✕ remove. Bullpen has no fixed slot positions
                                so reorder arrows don't apply here. */}
                            <div className="rp-mobile-ctl rp-mobile-ctl-xonly">
                                <button
                                    className="mobile-ctl-x"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        removeCard(slot.card.id);
                                    }}
                                    aria-label="Remove from bullpen"
                                >✕</button>
                            </div>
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
