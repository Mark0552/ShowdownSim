/**
 * Defense setup phase — fires at every half-inning transition to the
 * defense when the current alignment has ≥1 player at a non-native
 * position (excluding 1B, which is always legal with penalty). Lets
 * the defense drag-drop to fix alignment and/or bring in bench players,
 * then commits atomically via DEFENSE_SETUP_COMMIT.
 */

import {
    computeFieldingTotals,
    buildFieldingAt,
    buildRoster,
    getFieldingFromSlot,
    fieldingPenalty,
} from '../fielding.js';
import { validPossible } from '../defense.js';
import { enterPreAtBat } from './substitutions.js';

const ALL_SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH'];

function defSideFromHalf(halfInning) {
    return halfInning === 'top' ? 'homeTeam' : 'awayTeam';
}

function isHomeDefense(halfInning) {
    return halfInning === 'top';
}

function canBackupEnter(state, isHome) {
    if (state.inning >= 7) return true;
    if (isHome && state.inning === 6 && state.halfInning === 'bottom') return true;
    return false;
}

function backupRejection(isHome) {
    return isHome
        ? 'Backup players cannot enter until the bottom of the 6th inning'
        : 'Backup players cannot enter until the top of the 7th inning';
}

/** True if any fielder (non-1B, non-DH, non-bench) is in a non-native slot. */
function hasInvalidAssignment(team) {
    for (const p of team.lineup || []) {
        const slot = p.assignedPosition || '';
        const norm = slot.replace(/-\d+$/, '');
        if (!norm || norm === 'DH' || norm === '1B' || norm === 'bench') continue;
        const { penalty } = fieldingPenalty(p, slot);
        if (penalty < 0) return true;
    }
    return false;
}

/** Stable signature of the current lineup's slot→card mapping. Used to
 *  detect whether the alignment has changed since the user last
 *  acknowledged it via DEFENSE_SETUP_COMMIT — sorting + joining ensures
 *  array-order shuffles don't affect the comparison. Any sub or position
 *  swap shifts the signature and re-prompts the defense_setup modal. */
function alignmentSignature(team) {
    return (team.lineup || [])
        .map(p => `${p.assignedPosition || ''}:${p.cardId}`)
        .sort()
        .join('|');
}

/**
 * Called in place of enterPreAtBat at half-inning boundaries.
 * Jumps to defense_setup if the defending team has any OOP players AND
 * the current alignment hasn't already been acknowledged. Once a user
 * accepts an alignment via DEFENSE_SETUP_COMMIT, the signature is
 * stored on the team; on subsequent half-innings we skip the modal as
 * long as the alignment hasn't changed (subs, position swaps, etc.
 * shift the signature and force a re-prompt).
 */
export function enterDefenseSetupOrPreAtBat(state) {
    const defTeam = state[defSideFromHalf(state.halfInning)];
    if (!defTeam || !hasInvalidAssignment(defTeam)) return enterPreAtBat(state);
    const currentSig = alignmentSignature(defTeam);
    if (defTeam.lastAcknowledgedAlignmentSig === currentSig) {
        return enterPreAtBat(state);
    }
    return { ...state, phase: 'defense_setup' };
}

/**
 * DEFENSE_SETUP_COMMIT { alignment: { slotKey: cardId } }
 * alignment must cover all 9 slots (C, 1B, 2B, 3B, SS, LF-RF-1, LF-RF-2,
 * CF, DH) with cardIds drawn from the current lineup + bench. Any old
 * lineup card not in the new alignment is archived (subbed out).
 *
 * Accepted in two phases:
 *   - defense_setup (half-inning boundary, mandatory editor)
 *   - defense_sub   (mid-at-bat, defensive team opens the editor)
 * After commit, we return to pre_atbat only when originating from
 * defense_setup (the boundary transition). A defense_sub commit keeps
 * the phase so the user's next action (ROLL_PITCH, etc.) flows normally.
 */
export function handleDefenseSetupCommit(state, action) {
    const originPhase = state.phase;
    if (originPhase !== 'defense_setup' && originPhase !== 'defense_sub') {
        return state;
    }
    const defSide = defSideFromHalf(state.halfInning);
    const team = { ...state[defSide] };
    const isHome = isHomeDefense(state.halfInning);

    // The alignment comes straight from the client. Only the nine slot keys
    // are ever read from it; anything else it carries is ignored.
    const alignment = (action?.alignment && typeof action.alignment === 'object') ? action.alignment : {};

    // Gather current cards (lineup + bench) for lookup. A Map, not a plain
    // object: a card id such as 'constructor' must not resolve to something
    // inherited from Object.prototype.
    const oldLineup = team.lineup || [];
    const oldBench = team.bench || [];
    const oldLineupIds = new Set(oldLineup.map(p => p.cardId));
    const byId = new Map();
    for (const p of oldLineup) byId.set(p.cardId, p);
    for (const p of oldBench) byId.set(p.cardId, p);

    // Validate alignment shape and cardIds
    const slotOfCard = new Map();
    for (const slotKey of ALL_SLOTS) {
        const cardId = alignment[slotKey];
        if (!cardId) {
            return { ...state, gameLog: [...state.gameLog, `Defense setup rejected: ${slotKey} unfilled`] };
        }
        if (!byId.has(cardId)) {
            return { ...state, gameLog: [...state.gameLog, `Defense setup rejected: unknown card`] };
        }
        if (slotOfCard.has(cardId)) {
            return { ...state, gameLog: [...state.gameLog, `Defense setup rejected: duplicate card`] };
        }
        slotOfCard.set(cardId, slotKey);
    }

    // Backup entry rule: any bench→lineup move must pass timing
    for (const cardId of slotOfCard.keys()) {
        if (!oldLineupIds.has(cardId)) {
            if (byId.get(cardId).isBackup && !canBackupEnter(state, isHome)) {
                return { ...state, gameLog: [...state.gameLog, backupRejection(isHome)] };
            }
        }
    }

    // Build the new lineup PRESERVING batting order. The lineup array is
    // ordered by batting spot (index = batting position, which is what
    // currentBatterIndex points into), so we walk the old one in order.
    // Players who stay keep their spot, with the new field assignment. A
    // player who leaves hands his spot to the substitute who is in for him.
    const applySlot = (card, slotKey) => {
        const updated = { ...card };
        updated.assignedPosition = slotKey;
        const norm = slotKey.replace(/-\d+$/, '');
        const isCatcher = norm === 'C';
        const raw = getFieldingFromSlot(card.positions || [], slotKey);
        updated.fielding = isCatcher ? 0 : raw;
        updated.arm = isCatcher ? raw : 0;
        return updated;
    };
    const subbedIn = ALL_SLOTS
        .map(s => alignment[s])
        .filter(cardId => !oldLineupIds.has(cardId));
    // Who each substitute is in for. Start from the position he takes and
    // follow it back through anyone who only moved: he took the first
    // baseman's position, the first baseman took the DH's, the DH left the
    // game, so he is in for the DH. Pairing by position keeps a multi-player
    // change from quietly swapping batting spots (a double switch).
    const oldCardAt = new Map(oldLineup.map(p => [p.assignedPosition, p.cardId]));
    const subFor = new Map();
    // Substitutes that cannot be traced to a departing player. That needs an
    // old lineup whose slots do not line up one to one; they take whatever
    // spots are left, in slot order.
    const untraced = [];
    for (const cardId of subbedIn) {
        let replaced = oldCardAt.get(slotOfCard.get(cardId));
        for (let hops = 0; slotOfCard.has(replaced) && hops < ALL_SLOTS.length; hops++) {
            replaced = oldCardAt.get(slotOfCard.get(replaced));
        }
        const left = replaced !== undefined && !slotOfCard.has(replaced);
        if (left && !subFor.has(replaced)) subFor.set(replaced, cardId);
        else untraced.push(cardId);
    }
    const newLineup = oldLineup.map(oldPlayer => {
        if (slotOfCard.has(oldPlayer.cardId)) {
            // Same player keeps their batting slot, possibly at a new position.
            return applySlot(oldPlayer, slotOfCard.get(oldPlayer.cardId));
        }
        const newCardId = subFor.get(oldPlayer.cardId) ?? untraced.shift();
        subFor.delete(oldPlayer.cardId); // each substitute enters once
        return applySlot(byId.get(newCardId), slotOfCard.get(newCardId));
    });

    // Forced-OOP rule: allow OOP placements ONLY when there is no possible
    // native arrangement given the full eligible roster (current lineup
    // cards + bench cards that can enter given the inning). If a native
    // arrangement IS possible, the defense must use it — OOP is rejected.
    // This is broader than checking the 9 staged cards alone: a bench
    // player who could cover a gap natively disqualifies the forced case.
    const eligibleBench = oldBench.filter(p => !p.isBackup || canBackupEnter(state, isHome));
    const nativePool = [...oldLineup, ...eligibleBench];
    if (validPossible(nativePool)) {
        for (const slotKey of ALL_SLOTS) {
            const norm = slotKey.replace(/-\d+$/, '');
            if (norm === 'DH' || norm === '1B') continue;
            const card = byId.get(alignment[slotKey]);
            const { penalty } = fieldingPenalty(card, slotKey);
            if (penalty < 0) {
                return { ...state, gameLog: [...state.gameLog, 'Defense setup rejected: a valid native arrangement exists — fix OOP positions'] };
            }
        }
    }

    // Archive cards removed from lineup
    const newIds = new Set(newLineup.map(p => p.cardId));
    const archivedPlayers = { ...(team.archivedPlayers || {}) };
    const usedPlayers = [...(team.usedPlayers || [])];
    const droppedNames = [];
    const addedNames = [];
    for (const p of oldLineup) {
        if (!newIds.has(p.cardId)) {
            archivedPlayers[p.cardId] = p;
            usedPlayers.push(p.cardId);
            droppedNames.push(p.name);
        }
    }
    for (const p of newLineup) {
        if (!oldLineupIds.has(p.cardId)) addedNames.push(p.name);
    }

    const newBench = oldBench.filter(p => !newIds.has(p.cardId));

    team.lineup = newLineup;
    team.bench = newBench;
    team.archivedPlayers = archivedPlayers;
    team.usedPlayers = usedPlayers;
    const totals = computeFieldingTotals(newLineup);
    team.totalInfieldFielding = totals.totalInfieldFielding;
    team.totalOutfieldFielding = totals.totalOutfieldFielding;
    team.catcherArm = totals.catcherArm;
    team.fieldingAt = buildFieldingAt(team);
    team.roster = buildRoster(team);
    // Stamp the just-committed alignment so future half-inning entries
    // can short-circuit the defense_setup modal as long as the alignment
    // hasn't changed (no subs, no position swaps). If the user later
    // does a sub or swap that changes the signature, the comparison in
    // enterDefenseSetupOrPreAtBat will fail and the modal re-prompts.
    team.lastAcknowledgedAlignmentSig = alignmentSignature({ lineup: newLineup });

    const logs = [];
    if (droppedNames.length > 0) logs.push(`Defense sub: ${addedNames.join(', ')} in for ${droppedNames.join(', ')}`);
    logs.push('Defense set');

    const newState = { ...state, [defSide]: team, gameLog: [...state.gameLog, ...logs] };
    // Only the half-inning boundary context advances into pre_atbat; mid-
    // at-bat commits keep the phase so the current flow continues.
    if (originPhase === 'defense_setup') {
        return enterPreAtBat(newState);
    }
    return newState;
}

/**
 * POSITION_SWAP { slotA, slotB } — swap the assignedPosition of two
 * players currently in the defending team's lineup. Valid in defense_sub
 * and defense_setup phases. No subs, no archives.
 */
export function handlePositionSwap(state, action) {
    if (state.phase !== 'defense_sub' && state.phase !== 'defense_setup') return state;
    const defSide = defSideFromHalf(state.halfInning);
    const team = { ...state[defSide] };
    const lineup = [...(team.lineup || [])];
    const a = lineup.findIndex(p => p.assignedPosition === action?.slotA);
    const b = lineup.findIndex(p => p.assignedPosition === action?.slotB);
    if (a === -1 || b === -1 || a === b) {
        return { ...state, gameLog: [...state.gameLog, 'Position swap rejected'] };
    }

    const pa = { ...lineup[a] };
    const pb = { ...lineup[b] };
    const slotA = pa.assignedPosition;
    const slotB = pb.assignedPosition;

    pa.assignedPosition = slotB;
    const bNorm = (slotB || '').replace(/-\d+$/, '');
    const bIsC = bNorm === 'C';
    const bRaw = getFieldingFromSlot(pa.positions || [], slotB);
    pa.fielding = bIsC ? 0 : bRaw;
    pa.arm = bIsC ? bRaw : 0;

    pb.assignedPosition = slotA;
    const aNorm = (slotA || '').replace(/-\d+$/, '');
    const aIsC = aNorm === 'C';
    const aRaw = getFieldingFromSlot(pb.positions || [], slotA);
    pb.fielding = aIsC ? 0 : aRaw;
    pb.arm = aIsC ? aRaw : 0;

    lineup[a] = pa;
    lineup[b] = pb;
    team.lineup = lineup;
    const totals = computeFieldingTotals(lineup);
    team.totalInfieldFielding = totals.totalInfieldFielding;
    team.totalOutfieldFielding = totals.totalOutfieldFielding;
    team.catcherArm = totals.catcherArm;
    team.fieldingAt = buildFieldingAt(team);
    team.roster = buildRoster(team);

    return {
        ...state,
        [defSide]: team,
        gameLog: [...state.gameLog, `Defense swap: ${pa.name} ↔ ${pb.name}`],
    };
}
