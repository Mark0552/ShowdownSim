import { useState, useRef, useEffect } from 'react';
import type { TeamStore } from '../../store/teamStore';
import type { DragStore } from '../../store/dragStore';
import type { SlotSelection } from './RosterPanel';
import type { RosterSlot } from '../../types/team';
import { getEffectivePoints } from '../../logic/teamRules';
import CardTooltip from '../cards/CardTooltip';
import './BenchPanel.css';

interface Props {
    teamStore: TeamStore;
    dragStore: DragStore;
    activeSlot: SlotSelection | null;
    onSlotClick: (slot: SlotSelection | null) => void;
    /** Removes a card from the ✕ button. The builder passes one that offers
     *  Undo; without it the card is simply removed. */
    onRemoveCard?: (cardId: string) => void;
}

export default function BenchPanel({ teamStore, dragStore, activeSlot, onSlotClick, onRemoveCard }: Props) {
    const { benchSlots, bullpenSlots, removeCard, addToSlot } = teamStore;
    const removeFromButton = onRemoveCard ?? removeCard;
    const { draggedCard, eligibleSlots, startDrag, endDrag } = dragStore;
    const [hoverCard, setHoverCard] = useState<RosterSlot | null>(null);
    const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const remaining = 7 - bullpenSlots.length - benchSlots.length;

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

    // If the hovered bench slot's card was removed (drag-to-delete, etc.),
    // the onMouseLeave may not fire — clear the popup when the slot list
    // no longer contains the hovered card.
    useEffect(() => {
        if (hoverCard && !benchSlots.some(s => s.card.id === hoverCard.card.id)) {
            if (hoverTimer.current) clearTimeout(hoverTimer.current);
            setHoverCard(null);
        }
    }, [benchSlots]); // eslint-disable-line react-hooks/exhaustive-deps

    const handleBenchDragStart = (e: React.DragEvent, slot: RosterSlot) => {
        e.dataTransfer.setData('application/card-id', slot.card.id);
        e.dataTransfer.setData('application/source-slot', slot.assignedPosition);
        e.dataTransfer.effectAllowed = 'move';
        startDrag(slot.card);
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        setHoverCard(null);
    };

    const handleDragOver = (e: React.DragEvent) => {
        if (draggedCard && eligibleSlots.has('bench')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
        }
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        const sourceSlot = e.dataTransfer.getData('application/source-slot');
        if (draggedCard && eligibleSlots.has('bench')) {
            if (sourceSlot) removeCard(draggedCard.id);
            addToSlot(draggedCard, 'bench');
            endDrag();
        }
    };

    const isDropTarget = draggedCard && eligibleSlots.has('bench');

    return (
        <div className="bench-panel">
            <h3>Bench ({benchSlots.length})</h3>
            <div className="bench-grid">
                {benchSlots.map(slot => (
                    <div
                        key={slot.card.id}
                        className="bench-card filled"
                        draggable
                        onDragStart={(e) => handleBenchDragStart(e, slot)}
                        onDragEnd={endDrag}
                        onPointerEnter={(e) => e.pointerType === 'mouse' && handleMouseEnter(slot)}
                        onPointerLeave={handleMouseLeave}
                    >
                        <div className="bench-img-wrap">
                            <img src={slot.card.imagePath} alt="" className="bench-img" draggable={false} />
                            {/* Mobile-only remove, on the image's corner. Bench has no
                                slot identity so no reorder/replace controls. */}
                            <button
                                className="mobile-ctl-x"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    removeFromButton(slot.card.id);
                                }}
                                aria-label="Remove from bench"
                            >✕</button>
                        </div>
                        <span className="bench-name">{slot.card.name}</span>
                        <span className="bench-pts">{getEffectivePoints(slot)}pt (1/5)</span>
                    </div>
                ))}
                {remaining > 0 && (
                    <div
                        className={`bench-card empty ${activeSlot?.type === 'bench' ? 'active' : ''} ${isDropTarget ? 'drop-target' : ''}`}
                        onClick={() => onSlotClick({ type: 'bench' })}
                        onDragOver={handleDragOver}
                        onDrop={handleDrop}
                    >
                        <div className="bench-empty">{isDropTarget ? 'Drop here' : `+ ${remaining} slots`}</div>
                    </div>
                )}
            </div>

            {hoverCard && <CardTooltip card={hoverCard.card} />}
        </div>
    );
}
