/**
 * Client mirror of the server's fielding rules. The server is authoritative;
 * these copies exist so the UI can show and pre-validate what the server
 * will decide:
 *
 *   server/engine/fielding.js              position eligibility + penalties
 *   server/engine/defense.js               validPossible
 *   server/engine/phases/substitutions.js  canBackupEnter
 *   server/engine/phases/defenseSetup.js   stagedBattingSpots
 *
 * fielding.test.ts runs these against the server modules for every card,
 * so a rule changed on one side only fails the build.
 *
 * Penalty convention (matches server):
 *   0  = on-card (no penalty)
 *  -1  = position-player at 1B (only voluntary OOP slot in the builder)
 *  -2  = similar position group (IF: 2B/3B/SS, OF: LF/CF/RF) OR DH-only at 1B
 *  -3  = cross-group OOP OR non-catcher at C
 *  G icon disabled if penalty < 0.
 */

import type { Card, HitterCard } from '../types/cards';

export interface PenaltyResult {
    penalty: number;
    valid: boolean;
    reason: string;
}

/** A card's native positions, as carried by both Card and PlayerSlot. */
type NativePositions = { position: string; fielding: number }[] | undefined;

export function normalizePosition(pos: string): string {
    return (pos || '').replace(/-\d+$/, '');
}

const SIMILAR_GROUPS: ReadonlyArray<ReadonlySet<string>> = [
    new Set(['2B', '3B', 'SS']),
    new Set(['LF', 'CF', 'RF', 'LF-RF']),
];

function cardPositions(card: Card): { position: string; fielding: number }[] {
    if (card.type === 'hitter') {
        return (card as HitterCard).positions || [];
    }
    return [];
}

/** Does the card list this position (LF or RF for an LF-RF slot)? */
function playsNatively(positions: NativePositions, slot: string): boolean {
    const pos = normalizePosition(slot);
    const ps = positions || [];
    if (pos === 'LF-RF') {
        return ps.some(p => p.position === 'LF' || p.position === 'RF' || p.position === 'LF-RF');
    }
    return ps.some(p => p.position === pos);
}

/**
 * The out-of-position penalty for a set of native positions at a slot.
 * Takes the raw positions array so it works on a live PlayerSlot as well
 * as on a Card. This is the one implementation of the penalty table;
 * fieldingPenalty and gIconEligible are built on it.
 */
export function penaltyForAssignment(
    positions: NativePositions,
    assignedPosition: string | undefined,
): number {
    const pos = normalizePosition(assignedPosition || '');
    if (!pos || pos === 'DH' || pos === 'bench') return 0;
    const ps = positions || [];
    if (playsNatively(ps, pos)) return 0;
    // 1B legal-with-penalty
    if (pos === '1B') {
        const isPureDH = ps.length > 0 && ps.every(p => p.position === 'DH');
        return isPureDH ? -2 : -1;
    }
    // Non-catcher at C
    if (pos === 'C') return -3;
    // Similar group — forced case
    const grp = SIMILAR_GROUPS.find(g => g.has(pos));
    if (grp && ps.some(p => grp.has(normalizePosition(p.position)))) return -2;
    // Cross-group — forced case
    return -3;
}

export function fieldingPenalty(card: Card | null | undefined, position: string): PenaltyResult {
    if (!card) return { penalty: 0, valid: false, reason: 'no card' };
    const pos = normalizePosition(position);

    if (pos === 'DH' || pos === 'bench' || !pos) {
        return { penalty: 0, valid: true, reason: 'DH/bench (no fielding)' };
    }
    const penalty = penaltyForAssignment(cardPositions(card), pos);
    if (penalty === 0) {
        return { penalty: 0, valid: true, reason: 'on card' };
    }
    if (card.type === 'pitcher') {
        return { penalty: 0, valid: false, reason: 'pitchers cannot play the field' };
    }
    if (pos === '1B') {
        return { penalty, valid: true, reason: penalty === -2 ? 'DH at 1B' : 'position-player at 1B' };
    }
    if (pos === 'C') {
        return { penalty, valid: true, reason: 'non-catcher at C' };
    }
    return { penalty, valid: true, reason: penalty === -2 ? 'similar position' : 'out of position' };
}

/**
 * Can a player use his G icon where he is standing? Only when he is on-card
 * there: the server ignores a G from an out-of-position fielder, so the UI
 * must not offer one.
 */
export function gIconEligible(positions: NativePositions, assignedPosition: string | undefined): boolean {
    return penaltyForAssignment(positions, assignedPosition) === 0;
}

/**
 * Raw fielding/arm value the card brings to a given slot, derived from its
 * native positions list. Returns 0 for OOP placements (the player has no
 * native fielding at that slot) and for DH / bench.
 *
 * Catcher arm and infield/outfield fielding are stored under the same
 * `fielding` key on each ParsedPosition entry — this helper returns that
 * raw number; callers decide whether to count it as arm or fielding based
 * on the slot's normalized position.
 */
export function rawFieldingForAssignment(
    positions: { position: string; fielding: number }[] | undefined,
    assignedPosition: string | undefined,
): number {
    const pos = normalizePosition(assignedPosition || '');
    if (!pos || pos === 'DH' || pos === 'bench') return 0;
    const ps = positions || [];
    if (pos === 'LF-RF') {
        const match = ps.find(p => p.position === 'LF' || p.position === 'RF' || p.position === 'LF-RF');
        return match?.fielding ?? 0;
    }
    const match = ps.find(p => p.position === pos);
    return match?.fielding ?? 0;
}

// ============================================================================
// NATIVE ALIGNMENT
// Mirror of server/engine/defense.js::validPossible.
// ============================================================================

/** The slots that must be filled by a native fielder whenever that is
 *  possible. 1B (legal for anyone, with a penalty) and DH are not among them. */
const NATIVE_SLOTS = ['C', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF'];

/**
 * True iff seven of the given cards can cover the seven native-required
 * slots, each at a position on his own card. Augmenting-path bipartite
 * matching, same as the server.
 */
export function validPossible(cards: { positions?: { position: string; fielding: number }[] }[]): boolean {
    if (cards.length < NATIVE_SLOTS.length) return false;
    const match = new Array<number>(NATIVE_SLOTS.length).fill(-1);
    const augment = (s: number, visited: boolean[]): boolean => {
        for (let c = 0; c < cards.length; c++) {
            if (visited[c]) continue;
            if (!playsNatively(cards[c].positions, NATIVE_SLOTS[s])) continue;
            visited[c] = true;
            const cur = match.indexOf(c);
            if (cur === -1 || augment(cur, visited)) { match[s] = c; return true; }
        }
        return false;
    };
    for (let s = 0; s < NATIVE_SLOTS.length; s++) {
        const visited = new Array<boolean>(cards.length).fill(false);
        if (!augment(s, visited)) return false;
    }
    return true;
}

// ============================================================================
// SUBSTITUTION TIMING
// Mirror of server/engine/phases/substitutions.js::canBackupEnter.
// ============================================================================

/** Backups (bench players bought at 1/5 cost) may not enter early: the home
 *  team's can come in from the bottom of the 6th, the away team's from the
 *  top of the 7th. Applies to every kind of substitution. */
export function canBackupEnter(inning: number, halfInning: 'top' | 'bottom', isHomeTeam: boolean): boolean {
    if (inning >= 7) return true;
    return isHomeTeam && inning === 6 && halfInning === 'bottom';
}

// ============================================================================
// BATTING ORDER AFTER A DEFENSIVE CHANGE
// Mirror of the batting-order rule in
// server/engine/phases/defenseSetup.js::handleDefenseSetupCommit.
// ============================================================================

const LINEUP_SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH'] as const;

/**
 * The batting spot (1-9) each card in a staged defensive alignment will hold
 * once it is committed, by card id. `lineup` is the current lineup in batting
 * order. A player who stays keeps his spot, wherever he now plays. A
 * substitute takes the spot of the player he is in for: start from the
 * position he takes and follow it back through anyone who only moved (he
 * took first base, the first baseman took DH, the DH left: he bats where the
 * DH did). A substitute that cannot be traced that way takes a spot left
 * over, in slot order.
 */
export function stagedBattingSpots(
    lineup: { cardId: string; assignedPosition?: string }[],
    alignment: Readonly<Record<string, string | undefined>>,
): Map<string, number> {
    const slotOfCard = new Map<string, string>();
    for (const slot of LINEUP_SLOTS) {
        const cardId = alignment[slot];
        if (cardId && !slotOfCard.has(cardId)) slotOfCard.set(cardId, slot);
    }
    const oldIds = new Set(lineup.map(p => p.cardId));
    const oldCardAt = new Map(lineup.map(p => [p.assignedPosition, p.cardId]));
    const subFor = new Map<string, string>();
    const untraced: string[] = [];
    for (const slot of LINEUP_SLOTS) {
        const cardId = alignment[slot];
        if (!cardId || oldIds.has(cardId)) continue;
        let replaced = oldCardAt.get(slotOfCard.get(cardId));
        for (let hops = 0; replaced !== undefined && slotOfCard.has(replaced) && hops < LINEUP_SLOTS.length; hops++) {
            replaced = oldCardAt.get(slotOfCard.get(replaced));
        }
        if (replaced !== undefined && !slotOfCard.has(replaced) && !subFor.has(replaced)) subFor.set(replaced, cardId);
        else untraced.push(cardId);
    }
    const spots = new Map<string, number>();
    lineup.forEach((p, i) => {
        if (slotOfCard.has(p.cardId)) {
            spots.set(p.cardId, i + 1);
            return;
        }
        const incoming = subFor.get(p.cardId) ?? untraced.shift();
        if (incoming) spots.set(incoming, i + 1);
    });
    return spots;
}
