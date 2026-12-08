import { useState, useCallback, useMemo } from 'react';
import type { Card } from '../types/cards';
import { LINEUP_SLOT_DEFS, STARTER_SLOT_DEFS } from '../types/team';
import { canPlayPosition } from '../data/parsePosition';
import type { FieldPosition } from '../types/cards';

/** The slot keys a card may be placed in. Drag targets and tap-to-add both
 *  go through this, so the two can't disagree about what is legal. */
export function getEligibleSlots(card: Card | null): Set<string> {
    if (!card) return new Set();
    const eligible = new Set<string>();

    if (card.type === 'hitter') {
        for (const def of LINEUP_SLOT_DEFS) {
            if (def.filterPos === 'DH') {
                eligible.add(def.key); // any hitter can DH
            } else if (def.filterPos === '1B') {
                // 1B is the only non-native slot that's legal-with-penalty
                // per the rulebook — any hitter is allowed (builder will
                // badge -1 / -2 so the user sees the cost).
                eligible.add(def.key);
            } else if (def.filterPos === 'LF-RF') {
                if (canPlayPosition(card.positions, 'LF') || canPlayPosition(card.positions, 'RF') || canPlayPosition(card.positions, 'LF-RF' as FieldPosition)) {
                    eligible.add(def.key);
                }
            } else {
                if (canPlayPosition(card.positions, def.filterPos as FieldPosition)) {
                    eligible.add(def.key);
                }
            }
        }
        eligible.add('bench');
    } else {
        // Pitchers never go on the bench: backups are hitters only, and
        // relievers sit in the bullpen at full cost.
        if (card.role === 'Starter') {
            for (const def of STARTER_SLOT_DEFS) eligible.add(def.key);
        }
        if (card.role === 'Reliever' || card.role === 'Closer') {
            eligible.add('Reliever');
            eligible.add('Closer');
            eligible.add('bullpen'); // generic bullpen drop target
        }
    }

    return eligible;
}

export function useDragStore() {
    const [draggedCard, setDraggedCard] = useState<Card | null>(null);

    const startDrag = useCallback((card: Card) => setDraggedCard(card), []);
    const endDrag = useCallback(() => setDraggedCard(null), []);

    const eligibleSlots = useMemo(() => getEligibleSlots(draggedCard), [draggedCard]);

    return { draggedCard, eligibleSlots, startDrag, endDrag };
}

export type DragStore = ReturnType<typeof useDragStore>;
