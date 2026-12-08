/**
 * Defensive alignment rules shared by game setup and every kind of
 * substitution: when a backup may enter, what a player is worth at a slot,
 * what has to be recomputed when a lineup changes, and the validator below.
 *
 * Defense validator — bipartite matching to decide "validPossible":
 * given 9 hitters (lineup + DH), can 7 of them fill the 7 native-required
 * fielding slots (C, 2B, 3B, SS, LF-RF-1, LF-RF-2, CF) natively? If yes,
 * the remaining 2 go to 1B (any card legal with penalty) and DH (no
 * fielding). If no, the defense is forced into OOP somewhere and Accept
 * allows penalties.
 *
 * 9×7 matching — simple augmenting-path DFS is plenty fast.
 */

import { getFieldingFromSlot, computeFieldingTotals, buildFieldingAt, buildRoster } from './fielding.js';

const NATIVE_SLOTS = ['C', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF'];

function normalizeSlot(slotKey) {
    return (slotKey || '').replace(/-\d+$/, '');
}

/**
 * Backup-player entry rule (DH-only game, no PH-for-pitcher exception):
 *   Home backup may enter starting bottom of the 6th (or any inning ≥ 7).
 *   Away backup may enter starting top of the 7th (any inning ≥ 7).
 * Applies uniformly to all sub types (PH, PR, DS).
 */
export function canBackupEnter(state, isHomeTeam) {
    if (state.inning >= 7) return true;
    if (isHomeTeam && state.inning === 6 && state.halfInning === 'bottom') return true;
    return false;
}

export function backupRejection(isHomeTeam) {
    return isHomeTeam
        ? 'Backup players cannot enter until the bottom of the 6th inning'
        : 'Backup players cannot enter until the top of the 7th inning';
}

/**
 * A copy of `player` assigned to `slotKey`, with the fielding his own card
 * gives him there (none when the card does not list the position). A
 * catcher's rating is his arm: it counts against steals, not toward the
 * infield total.
 */
export function placeAtSlot(player, slotKey) {
    const rating = getFieldingFromSlot(player.positions || [], slotKey);
    const catching = normalizeSlot(slotKey) === 'C';
    return {
        ...player,
        assignedPosition: slotKey,
        fielding: catching ? 0 : rating,
        arm: catching ? rating : 0,
    };
}

/**
 * Recompute everything a team derives from its lineup and pitcher: the
 * fielding totals, the catcher's arm, fieldingAt and the roster lookup.
 * Call it after any change to who plays where. Updates `team` in place
 * (callers pass their own copy) and returns it.
 */
export function refreshDefense(team) {
    const { totalInfieldFielding, totalOutfieldFielding, catcherArm } = computeFieldingTotals(team.lineup);
    team.totalInfieldFielding = totalInfieldFielding;
    team.totalOutfieldFielding = totalOutfieldFielding;
    team.catcherArm = catcherArm;
    team.fieldingAt = buildFieldingAt(team);
    team.roster = buildRoster(team);
    return team;
}

/** Does this card's own positions list cover the given fielding slot natively? */
export function cardCanPlaySlotNatively(card, slotKey) {
    const norm = normalizeSlot(slotKey);
    const positions = card?.positions || [];
    if (norm === 'LF-RF') {
        return positions.some(p => p.position === 'LF' || p.position === 'RF' || p.position === 'LF-RF');
    }
    return positions.some(p => p.position === norm);
}

/**
 * Hopcroft-Karp-style augmenting-path matching. For each of the 7 native
 * slots, try to match it to one of the `cards`. Returns true iff all 7
 * slots can be matched (a perfect matching on the slot side).
 *
 * @param {Array} cards  Array of PlayerSlot-like objects (need .positions)
 */
export function validPossible(cards) {
    if (!Array.isArray(cards) || cards.length < NATIVE_SLOTS.length) return false;

    const matchSlotCard = new Array(NATIVE_SLOTS.length).fill(-1);

    function tryAugment(slotIdx, visited) {
        for (let c = 0; c < cards.length; c++) {
            if (visited[c]) continue;
            if (!cardCanPlaySlotNatively(cards[c], NATIVE_SLOTS[slotIdx])) continue;
            visited[c] = true;
            // Is this card already matched to another slot? If so, try to rematch.
            const currentSlot = matchSlotCard.indexOf(c);
            if (currentSlot === -1 || tryAugment(currentSlot, visited)) {
                matchSlotCard[slotIdx] = c;
                return true;
            }
        }
        return false;
    }

    for (let s = 0; s < NATIVE_SLOTS.length; s++) {
        const visited = new Array(cards.length).fill(false);
        if (!tryAugment(s, visited)) return false;
    }
    return true;
}
