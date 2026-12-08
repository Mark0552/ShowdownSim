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

/** What still blocks play, in display order. `unfinished` marks the issues
 *  that only say the roster is not filled yet (as opposed to something on
 *  it that has to change). `warnings` do not block play. */
function collectIssues(team: Team): {
    issues: { text: string; unfinished: boolean }[];
    warnings: string[];
    totalPoints: number;
} {
    const issues: { text: string; unfinished: boolean }[] = [];
    const warnings: string[] = [];
    /** Something on the roster that has to change. */
    const problem = (text: string) => { issues.push({ text, unfinished: false }); };
    const slots = team.slots;
    const totalPoints = calculateTotalPoints(slots);

    // Must have exactly 20 players
    if (slots.length !== MAX_ROSTER) {
        issues.push({ text: `Need exactly ${MAX_ROSTER} players (have ${slots.length})`, unfinished: slots.length < MAX_ROSTER });
    }

    // Must be at or under 5000 points. Says by how much, rather than
    // repeating the total the lineup already shows.
    if (totalPoints > MAX_POINTS) {
        problem(`${(totalPoints - MAX_POINTS).toLocaleString()} pts over the ${MAX_POINTS.toLocaleString()} cap`);
    }

    // All required slots filled, named the way the builder labels them,
    // on one line: a new roster would otherwise list a dozen. The two
    // corner-outfield slots share a label and are counted, not repeated.
    const filledSlots = new Set(slots.map(s => s.assignedPosition));
    const emptyByLabel = new Map<string, number>();
    for (const key of REQUIRED_SLOT_KEYS) {
        if (filledSlots.has(key)) continue;
        const label = SLOT_LABELS.get(key) ?? key;
        emptyByLabel.set(label, (emptyByLabel.get(label) ?? 0) + 1);
    }
    if (emptyByLabel.size > 0) {
        const names = [...emptyByLabel].map(([label, count]) => (count > 1 ? `${label} (${count})` : label));
        const total = [...emptyByLabel.values()].reduce((a, b) => a + b, 0);
        issues.push({ text: `${total > 1 ? 'Empty slots' : 'Empty slot'}: ${names.join(', ')}`, unfinished: true });
    }

    // No duplicate cards
    const cardIds = new Set<string>();
    for (const slot of slots) {
        if (cardIds.has(slot.card.id)) {
            problem(`Duplicate card: ${slot.card.name}`);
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
            problem(`${slot.card.name} cannot play ${filterPos}`);
        }
    }

    // Batting order. The builder numbers the nine lineup hitters 1-9 and
    // nobody else, but lineups saved by older builders can break that: a
    // card dropped onto a filled slot was saved with no number. The game
    // still plays such a lineup as meant (server/engine/init.js
    // inBattingOrder): every lineup hitter bats, a hitter without a spot of
    // his own takes the one nobody claimed (the spot of the card he
    // replaced), and numbers off the field are ignored. So these are only
    // warnings, and saving the lineup again in the builder clears them.
    const hitters = slots.filter(s => s.card.type === 'hitter');
    const anyNumbered = hitters.some(s => s.battingOrder != null);
    const usedOrders = new Set<number>();
    for (const slot of anyNumbered ? hitters : []) {
        if (!LINEUP_SLOT_KEYS.has(slot.assignedPosition)) {
            if (slot.battingOrder != null) {
                warnings.push(`${slot.card.name} has a batting order but is not in the lineup (it is ignored; save the lineup again to clear this)`);
            }
        } else if (slot.battingOrder == null) {
            warnings.push(`${slot.card.name} has no batting order and will bat in the open spot (save the lineup again to set it)`);
        } else if (usedOrders.has(slot.battingOrder)) {
            warnings.push(`Batting order ${slot.battingOrder} is used twice; the second hitter will bat in the open spot (save the lineup again to set it)`);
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
            problem(`Pitcher ${slot.card.name} cannot be on the bench`);
        } else if (!pos.startsWith('Starter') && pos !== 'Reliever' && pos !== 'Closer') {
            problem(`Pitcher ${slot.card.name} in invalid slot`);
        }
    }

    return { issues, warnings, totalPoints };
}

export function validateTeam(team: Team): TeamValidation {
    const { issues, warnings, totalPoints } = collectIssues(team);
    const errors = issues.map(i => i.text);
    return { valid: errors.length === 0, errors, warnings, totalPoints, playerCount: team.slots.length };
}

/**
 * One word for a saved lineup: playable now, merely not filled yet, or
 * holding something that has to change (over the cap, a player out of
 * position, ...), which no amount of adding players fixes.
 */
export type LineupStatus = 'ready' | 'incomplete' | 'illegal';

export function lineupStatus(team: Team): LineupStatus {
    const { issues } = collectIssues(team);
    if (issues.length === 0) return 'ready';
    return issues.every(i => i.unfinished) ? 'incomplete' : 'illegal';
}
