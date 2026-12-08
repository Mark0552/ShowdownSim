import { useReducer, useCallback, useMemo } from 'react';
import type { Card } from '../types/cards';
import type { RosterSlot, Team } from '../types/team';
import { LINEUP_SLOT_DEFS } from '../types/team';
import { validateTeam, calculateTotalPoints } from '../logic/teamRules';

export type TeamAction =
    | { type: 'ADD_TO_SLOT'; card: Card; slotKey: string }
    | { type: 'REMOVE_CARD'; cardId: string }
    | { type: 'SET_SLOT_ORDER'; lineupOrder: string[] }
    | { type: 'SWAP_SLOTS'; slotA: string; slotB: string }
    | { type: 'CLEAR' }
    | { type: 'LOAD'; team: Team };

// Slots where only one card can be assigned (replace on re-add)
const UNIQUE_SLOTS = new Set([
    'C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH',
    'Starter-1', 'Starter-2', 'Starter-3', 'Starter-4',
]);

const DEFAULT_LINEUP_ORDER: readonly string[] = LINEUP_SLOT_DEFS.map(d => d.key);

export function emptyTeam(): Team {
    return { name: '', slots: [], rules: 'AL', lineupOrder: [...DEFAULT_LINEUP_ORDER] };
}

function isLineupOrder(value: unknown): value is string[] {
    return Array.isArray(value)
        && value.length === DEFAULT_LINEUP_ORDER.length
        && DEFAULT_LINEUP_ORDER.every(key => value.includes(key));
}

/** The nine lineup slot keys in batting order. A team without a usable
 *  lineupOrder falls back to its stored battingOrder numbers, so the order
 *  its owner chose survives a load; slots with no number go last. */
export function resolveLineupOrder(team: Team): string[] {
    if (isLineupOrder(team.lineupOrder)) return team.lineupOrder;
    const numbered = team.slots
        .filter(s => s.battingOrder != null && DEFAULT_LINEUP_ORDER.includes(s.assignedPosition))
        .sort((a, b) => a.battingOrder! - b.battingOrder!)
        .map(s => s.assignedPosition);
    const seen = new Set(numbered);
    return [...seen, ...DEFAULT_LINEUP_ORDER.filter(key => !seen.has(key))];
}

/** battingOrder is derived, never set directly: the filled lineup slots are
 *  numbered 1..n in lineupOrder and every other slot gets null. Applied after
 *  every action, so no edit (add, replace, move, load) can leave a starter
 *  without a number or a bench player with one. */
function withBattingOrder(team: Team): Team {
    const lineupOrder = resolveLineupOrder(team);
    const filled = new Set(team.slots.map(s => s.assignedPosition));
    const numberBySlot = new Map<string, number>();
    for (const key of lineupOrder) {
        if (filled.has(key)) numberBySlot.set(key, numberBySlot.size + 1);
    }
    let changed = lineupOrder !== team.lineupOrder;
    const slots = team.slots.map(s => {
        const battingOrder = numberBySlot.get(s.assignedPosition) ?? null;
        if (s.battingOrder === battingOrder) return s;
        changed = true;
        return { ...s, battingOrder };
    });
    return changed ? { ...team, lineupOrder, slots } : team;
}

export function teamReducer(state: Team, action: TeamAction): Team {
    return withBattingOrder(applyAction(state, action));
}

function applyAction(state: Team, action: TeamAction): Team {
    switch (action.type) {
        case 'ADD_TO_SLOT': {
            if (state.slots.some(s => s.card.id === action.card.id)) return state;
            const slot: RosterSlot = {
                card: action.card,
                assignedPosition: action.slotKey,
                battingOrder: null,
                isBackup: action.slotKey === 'bench',
            };
            // For unique slots, replace any existing card there
            if (UNIQUE_SLOTS.has(action.slotKey)) {
                const filtered = state.slots.filter(s => s.assignedPosition !== action.slotKey);
                return { ...state, slots: [...filtered, slot] };
            }
            return { ...state, slots: [...state.slots, slot] };
        }
        case 'REMOVE_CARD': {
            return { ...state, slots: state.slots.filter(s => s.card.id !== action.cardId) };
        }
        case 'SET_SLOT_ORDER':
            return isLineupOrder(action.lineupOrder)
                ? { ...state, lineupOrder: action.lineupOrder }
                : state;
        case 'SWAP_SLOTS': {
            // Trade the occupants of two single-card slots. Either may be
            // empty, which makes this a plain move.
            const { slotA, slotB } = action;
            if (slotA === slotB || !UNIQUE_SLOTS.has(slotA) || !UNIQUE_SLOTS.has(slotB)) return state;
            return {
                ...state,
                slots: state.slots.map(s =>
                    s.assignedPosition === slotA ? { ...s, assignedPosition: slotB }
                    : s.assignedPosition === slotB ? { ...s, assignedPosition: slotA }
                    : s
                ),
            };
        }
        case 'CLEAR':
            return emptyTeam();
        case 'LOAD':
            return action.team;
        default:
            return state;
    }
}

export function useTeamStore() {
    const [team, dispatch] = useReducer(teamReducer, undefined, emptyTeam);

    const validation = useMemo(() => validateTeam(team), [team]);
    const totalPoints = useMemo(() => calculateTotalPoints(team.slots), [team.slots]);
    const rosterCardIds = useMemo(() => new Set(team.slots.map(s => s.card.id)), [team.slots]);
    const lineupOrder = useMemo(() => resolveLineupOrder(team), [team]);

    const addToSlot = useCallback((card: Card, slotKey: string) =>
        dispatch({ type: 'ADD_TO_SLOT', card, slotKey }), []);
    const removeCard = useCallback((cardId: string) =>
        dispatch({ type: 'REMOVE_CARD', cardId }), []);
    const setSlotOrder = useCallback((lineupOrder: string[]) =>
        dispatch({ type: 'SET_SLOT_ORDER', lineupOrder }), []);
    const swapSlots = useCallback((slotA: string, slotB: string) =>
        dispatch({ type: 'SWAP_SLOTS', slotA, slotB }), []);
    const clearTeam = useCallback(() => dispatch({ type: 'CLEAR' }), []);

    // Slot lookup: key -> slot
    const slotMap = useMemo(() => {
        const m = new Map<string, RosterSlot>();
        for (const s of team.slots) m.set(s.assignedPosition, s);
        return m;
    }, [team.slots]);

    const starterSlots = useMemo(() =>
        [1, 2, 3, 4].map(i => slotMap.get(`Starter-${i}`)).filter(Boolean) as RosterSlot[], [slotMap]);

    const bullpenSlots = useMemo(() =>
        team.slots.filter(s => s.assignedPosition === 'Reliever' || s.assignedPosition === 'Closer'), [team.slots]);

    const benchSlots = useMemo(() =>
        team.slots.filter(s => s.assignedPosition === 'bench'), [team.slots]);

    return {
        team, validation, totalPoints, rosterCardIds, slotMap, lineupOrder,
        starterSlots, bullpenSlots, benchSlots,
        addToSlot, removeCard, setSlotOrder, swapSlots,
        clearTeam, dispatch,
    };
}

export type TeamStore = ReturnType<typeof useTeamStore>;
