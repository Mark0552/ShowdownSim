import { describe, test, expect } from 'vitest';
import type { HitterCard, PitcherCard, FieldPosition, PitcherRole } from '../types/cards';
import type { Team } from '../types/team';
import { LINEUP_SLOT_DEFS } from '../types/team';
import { teamReducer, emptyTeam, resolveLineupOrder, type TeamAction } from './teamStore';

function hitter(id: string, position: FieldPosition = 'DH'): HitterCard {
    return {
        id, name: id, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points: 100, onBase: 8, speed: 12, hand: 'R',
        positions: [{ position, fielding: 1 }], icons: [],
        chart: { SO: null, GB: null, FB: null, W: null, S: null, SPlus: null, DB: null, TR: null, HR: null },
        imagePath: '', type: 'hitter',
    };
}

function pitcher(id: string, role: PitcherRole = 'Starter'): PitcherCard {
    return {
        id, name: id, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points: 100, control: 4, ip: 6, role, hand: 'R', icons: [],
        chart: { PU: null, SO: null, GB: null, FB: null, W: null, S: null, DB: null, HR: null },
        imagePath: '', type: 'pitcher',
    };
}

const LINEUP_KEYS = LINEUP_SLOT_DEFS.map(d => d.key);

function run(actions: TeamAction[], from: Team = emptyTeam()): Team {
    return actions.reduce(teamReducer, from);
}

/** A lineup with one hitter per slot, ids `h-<slotKey>`. */
function fullLineup(): Team {
    return run(LINEUP_KEYS.map(key => ({ type: 'ADD_TO_SLOT' as const, card: hitter(`h-${key}`), slotKey: key })));
}

/** cardId -> battingOrder for every slot that has one. */
function battingOrders(team: Team): Record<string, number> {
    const out: Record<string, number> = {};
    for (const s of team.slots) if (s.battingOrder != null) out[s.card.id] = s.battingOrder;
    return out;
}

/** Card ids in batting order, the way the server reads a lineup. */
function battersInOrder(team: Team): string[] {
    return team.slots
        .filter(s => s.battingOrder != null)
        .sort((a, b) => a.battingOrder! - b.battingOrder!)
        .map(s => s.card.id);
}

describe('batting order', () => {
    test('filling the lineup numbers the hitters 1-9 in slot order', () => {
        const team = fullLineup();
        expect(battersInOrder(team)).toEqual(LINEUP_KEYS.map(k => `h-${k}`));
        expect(Object.values(battingOrders(team)).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    test('replacing a hitter in a filled slot gives the replacement that batting spot', () => {
        const team = run([{ type: 'ADD_TO_SLOT', card: hitter('new-ss'), slotKey: 'SS' }], fullLineup());
        expect(team.slots).toHaveLength(9);
        expect(battingOrders(team)['new-ss']).toBe(5);
        expect(battersInOrder(team)).toHaveLength(9);
    });

    test('moving a bench hitter into an empty lineup slot gives him a batting spot', () => {
        const bench = hitter('bench-guy');
        const eight = run([{ type: 'REMOVE_CARD', cardId: 'h-CF' }, { type: 'ADD_TO_SLOT', card: bench, slotKey: 'bench' }], fullLineup());
        expect(battingOrders(eight)['bench-guy']).toBeUndefined();
        // Same slot count before and after: the drag handlers remove then re-add.
        const moved = run([{ type: 'REMOVE_CARD', cardId: 'bench-guy' }, { type: 'ADD_TO_SLOT', card: bench, slotKey: 'CF' }], eight);
        expect(moved.slots).toHaveLength(eight.slots.length);
        expect(battingOrders(moved)['bench-guy']).toBe(8);
        expect(battersInOrder(moved)).toHaveLength(9);
    });

    test('only lineup slots get a batting order', () => {
        const team = run([
            { type: 'ADD_TO_SLOT', card: hitter('h'), slotKey: 'C' },
            { type: 'ADD_TO_SLOT', card: hitter('b'), slotKey: 'bench' },
            { type: 'ADD_TO_SLOT', card: pitcher('sp'), slotKey: 'Starter-1' },
            { type: 'ADD_TO_SLOT', card: pitcher('rp', 'Reliever'), slotKey: 'Reliever' },
        ]);
        expect(battingOrders(team)).toEqual({ h: 1 });
    });

    test('a partly filled lineup is numbered without gaps', () => {
        const team = run([
            { type: 'ADD_TO_SLOT', card: hitter('dh'), slotKey: 'DH' },
            { type: 'ADD_TO_SLOT', card: hitter('ss'), slotKey: 'SS' },
        ]);
        expect(battersInOrder(team)).toEqual(['ss', 'dh']);
        expect(battingOrders(team)).toEqual({ ss: 1, dh: 2 });
    });
});

describe('slot order', () => {
    test('SET_SLOT_ORDER reorders the lineup and renumbers it', () => {
        const order = [...LINEUP_KEYS].reverse();
        const team = run([{ type: 'SET_SLOT_ORDER', lineupOrder: order }], fullLineup());
        expect(team.lineupOrder).toEqual(order);
        expect(battersInOrder(team)).toEqual(order.map(k => `h-${k}`));
    });

    test('SET_SLOT_ORDER ignores anything that is not a permutation of the nine slots', () => {
        const before = fullLineup();
        expect(run([{ type: 'SET_SLOT_ORDER', lineupOrder: ['C', '1B'] }], before)).toBe(before);
        expect(run([{ type: 'SET_SLOT_ORDER', lineupOrder: [...LINEUP_KEYS.slice(1), 'C2'] }], before)).toBe(before);
    });

    test('Clear resets the order, and the rebuilt lineup carries it', () => {
        const order = [...LINEUP_KEYS].reverse();
        const cleared = run([{ type: 'SET_SLOT_ORDER', lineupOrder: order }, { type: 'CLEAR' }], fullLineup());
        expect(cleared.slots).toEqual([]);
        expect(cleared.lineupOrder).toEqual(LINEUP_KEYS);
        const rebuilt = run([{ type: 'ADD_TO_SLOT', card: hitter('c'), slotKey: 'C' }], cleared);
        expect(rebuilt.lineupOrder).toEqual(LINEUP_KEYS);
    });

    test('adding a card that is already on the roster is a no-op', () => {
        const before = fullLineup();
        expect(teamReducer(before, { type: 'ADD_TO_SLOT', card: hitter('h-C'), slotKey: 'bench' })).toBe(before);
    });
});

describe('loading a saved team', () => {
    test('uses the saved slot order and repairs a starter saved without a batting order', () => {
        const order = ['DH', 'CF', 'LF-RF-2', 'LF-RF-1', 'SS', '3B', '2B', '1B', 'C'];
        const saved: Team = {
            name: '', rules: 'AL', lineupOrder: order,
            slots: fullLineup().slots.map(s => ({ ...s, battingOrder: s.assignedPosition === 'SS' ? null : 9 })),
        };
        const team = teamReducer(emptyTeam(), { type: 'LOAD', team: saved });
        expect(battersInOrder(team)).toEqual(order.map(k => `h-${k}`));
    });

    test('without a saved slot order, keeps the saved batting order', () => {
        const batting = ['CF', 'SS', 'DH', '1B', 'C', '3B', 'LF-RF-1', '2B', 'LF-RF-2'];
        const saved: Team = {
            name: '', rules: 'AL',
            slots: fullLineup().slots.map(s => ({ ...s, battingOrder: batting.indexOf(s.assignedPosition) + 1 })),
        };
        const team = teamReducer(emptyTeam(), { type: 'LOAD', team: saved });
        expect(team.lineupOrder).toEqual(batting);
        expect(battersInOrder(team)).toEqual(batting.map(k => `h-${k}`));
    });

    test('without a saved slot order, unnumbered slots go last in default order', () => {
        const saved: Team = {
            name: '', rules: 'AL',
            slots: fullLineup().slots.map(s => ({
                ...s,
                battingOrder: s.assignedPosition === 'DH' ? 1 : s.assignedPosition === 'SS' ? 2 : null,
            })),
        };
        expect(resolveLineupOrder(saved)).toEqual(['DH', 'SS', 'C', '1B', '2B', '3B', 'LF-RF-1', 'LF-RF-2', 'CF']);
    });

    test('a batting order left on a bench player is dropped', () => {
        const saved: Team = {
            name: '', rules: 'AL',
            slots: [{ card: hitter('b'), assignedPosition: 'bench', battingOrder: 3, isBackup: true }],
        };
        const team = teamReducer(emptyTeam(), { type: 'LOAD', team: saved });
        expect(team.slots[0].battingOrder).toBeNull();
    });
});

describe('swapping slots', () => {
    /** slotKey -> cardId for the rotation. */
    function rotation(team: Team): Record<string, string> {
        const out: Record<string, string> = {};
        for (const s of team.slots) if (s.assignedPosition.startsWith('Starter-')) out[s.assignedPosition] = s.card.id;
        return out;
    }
    const twoStarters = () => run([
        { type: 'ADD_TO_SLOT', card: pitcher('a'), slotKey: 'Starter-1' },
        { type: 'ADD_TO_SLOT', card: pitcher('b'), slotKey: 'Starter-2' },
    ]);

    test('two filled slots trade occupants and nobody leaves the roster', () => {
        const team = run([{ type: 'SWAP_SLOTS', slotA: 'Starter-1', slotB: 'Starter-2' }], twoStarters());
        expect(rotation(team)).toEqual({ 'Starter-1': 'b', 'Starter-2': 'a' });
    });

    test('swapping with an empty slot moves the card there', () => {
        const team = run([{ type: 'SWAP_SLOTS', slotA: 'Starter-2', slotB: 'Starter-4' }], twoStarters());
        expect(rotation(team)).toEqual({ 'Starter-1': 'a', 'Starter-4': 'b' });
    });

    test('slots that hold several cards cannot be swapped', () => {
        const before = run([{ type: 'ADD_TO_SLOT', card: pitcher('rp', 'Reliever'), slotKey: 'Reliever' }], twoStarters());
        expect(teamReducer(before, { type: 'SWAP_SLOTS', slotA: 'Reliever', slotB: 'Starter-1' })).toBe(before);
        expect(teamReducer(before, { type: 'SWAP_SLOTS', slotA: 'Starter-1', slotB: 'Starter-1' })).toBe(before);
    });
});
