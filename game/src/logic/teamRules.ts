import type { FieldPosition } from '../types/cards';
import type { RosterSlot, Team, TeamValidation } from '../types/team';
import { MAX_ROSTER, MAX_POINTS, BACKUP_COST_DIVISOR, REQUIRED_SLOT_KEYS, LINEUP_SLOT_DEFS, STARTER_SLOT_DEFS } from '../types/team';
import { canPlayPosition } from '../data/parsePosition';

const LINEUP_SLOT_KEYS = new Set(LINEUP_SLOT_DEFS.map(d => d.key));

/** Slot key -> the label the builder shows on that slot (C ... DH, SP1 ... SP4). */
const SLOT_LABELS = new Map([...LINEUP_SLOT_DEFS, ...STARTER_SLOT_DEFS].map(d => [d.key, d.label]));

export function getEffectivePoints(slot: RosterSlot): number {
    // Bench players are always 1/5 cost
    if (slot.assignedPosition === 'bench') return Math.ceil(slot.card.points / BACKUP_COST_DIVISOR);
    return slot.card.points;
}

export function calculateTotalPoints(slots: RosterSlot[]): number {
    return slots.reduce((sum, s) => sum + getEffectivePoints(s), 0);
}

export function validateTeam(team: Team): TeamValidation {
    const errors: string[] = [];
    const slots = team.slots;
    const totalPoints = calculateTotalPoints(slots);

    // Must have exactly 20 players
    if (slots.length !== MAX_ROSTER) {
        errors.push(`Need exactly ${MAX_ROSTER} players (have ${slots.length})`);
    }

    // Must be at or under 5000 points
    if (totalPoints > MAX_POINTS) {
        errors.push(`Over point cap: ${totalPoints} / ${MAX_POINTS}`);
    }

    // All required slots filled. The two corner-outfield slots share a
    // label, so empty slots are reported per label with a count, not as
    // the same line twice.
    const filledSlots = new Set(slots.map(s => s.assignedPosition));
    const emptyByLabel = new Map<string, number>();
    for (const key of REQUIRED_SLOT_KEYS) {
        if (filledSlots.has(key)) continue;
        const label = SLOT_LABELS.get(key) ?? key;
        emptyByLabel.set(label, (emptyByLabel.get(label) ?? 0) + 1);
    }
    for (const [label, count] of emptyByLabel) {
        errors.push(count > 1 ? `Empty slot: ${label} (${count})` : `Empty slot: ${label}`);
    }

    // No duplicate cards
    const cardIds = new Set<string>();
    for (const slot of slots) {
        if (cardIds.has(slot.card.id)) {
            errors.push(`Duplicate card: ${slot.card.name}`);
        }
        cardIds.add(slot.card.id);
    }

    // Validate hitters can play their assigned position. 1B is the only
    // non-native slot that's legal under the rulebook (with a fielding
    // penalty the in-game display surfaces), so skip the native check for
    // 1B — any hitter is allowed there.
    for (const slot of slots) {
        if (slot.card.type !== 'hitter') continue;
        const pos = slot.assignedPosition;
        if (pos === 'DH' || pos === 'bench' || pos === '1B') continue;
        // Normalize: 'LF-RF-1' -> 'LF-RF'
        const filterPos = pos.replace(/-\d$/, '') as FieldPosition;
        if (!canPlayPosition(slot.card.positions, filterPos)) {
            errors.push(`${slot.card.name} cannot play ${filterPos}`);
        }
    }

    // The game bats the hitters that carry a battingOrder, and only when
    // none does falls back to every starter in roster order. So once any
    // hitter is numbered, every starter needs a number of his own and nobody
    // off the field may have one: an unnumbered starter is left out of the
    // game and another hitter bats twice in his place.
    const hitters = slots.filter(s => s.card.type === 'hitter');
    const anyNumbered = hitters.some(s => s.battingOrder != null);
    const usedOrders = new Set<number>();
    for (const slot of anyNumbered ? hitters : []) {
        if (!LINEUP_SLOT_KEYS.has(slot.assignedPosition)) {
            if (slot.battingOrder != null) {
                errors.push(`${slot.card.name} has a batting order but is not in the lineup`);
            }
        } else if (slot.battingOrder == null) {
            errors.push(`${slot.card.name} has no batting order (open the lineup and save it again)`);
        } else if (usedOrders.has(slot.battingOrder)) {
            errors.push(`Batting order ${slot.battingOrder} is used twice (open the lineup and save it again)`);
        } else {
            usedOrders.add(slot.battingOrder);
        }
    }

    // Validate pitchers are in pitcher slots. The bench is keyed on the slot
    // (as pricing is), not on isBackup: backups are hitters only, and a
    // benched pitcher would be charged 1/5 of his cost.
    for (const slot of slots) {
        if (slot.card.type !== 'pitcher') continue;
        const pos = slot.assignedPosition;
        if (pos === 'bench') {
            errors.push(`Pitcher ${slot.card.name} cannot be on the bench`);
        } else if (!pos.startsWith('Starter') && pos !== 'Reliever' && pos !== 'Closer') {
            errors.push(`Pitcher ${slot.card.name} in invalid slot`);
        }
    }

    return { valid: errors.length === 0, errors, totalPoints, playerCount: slots.length };
}
