import { describe, test, expect } from 'vitest';
import type { HitterCard, PitcherCard, FieldPosition, PitcherRole } from '../types/cards';
import type { RosterSlot, Team } from '../types/team';
import { validateTeam } from './teamRules';

function hitter(id: string, position: FieldPosition): HitterCard {
    return {
        id, name: id, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points: 100, onBase: 8, speed: 12, hand: 'R',
        positions: [{ position, fielding: 1 }], icons: [],
        chart: { SO: null, GB: null, FB: null, W: null, S: null, SPlus: null, DB: null, TR: null, HR: null },
        imagePath: '', type: 'hitter',
    };
}

function pitcher(id: string, role: PitcherRole): PitcherCard {
    return {
        id, name: id, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points: 100, control: 4, ip: 6, role, hand: 'R', icons: [],
        chart: { PU: null, SO: null, GB: null, FB: null, W: null, S: null, DB: null, HR: null },
        imagePath: '', type: 'pitcher',
    };
}

const LINEUP: [string, FieldPosition][] = [
    ['C', 'C'], ['1B', '1B'], ['2B', '2B'], ['3B', '3B'], ['SS', 'SS'],
    ['LF-RF-1', 'LF'], ['LF-RF-2', 'RF'], ['CF', 'CF'], ['DH', 'DH'],
];

/** A legal 20-player team: 9 starters batting 1-9, 4 SP, 3 RP, 4 bench hitters. */
function validTeam(): Team {
    const slots: RosterSlot[] = [
        ...LINEUP.map(([key, pos], i) => ({
            card: hitter(`h-${key}`, pos), assignedPosition: key, battingOrder: i + 1, isBackup: false,
        })),
        ...[1, 2, 3, 4].map(i => ({
            card: pitcher(`sp-${i}`, 'Starter'), assignedPosition: `Starter-${i}`, battingOrder: null, isBackup: false,
        })),
        ...[1, 2, 3].map(i => ({
            card: pitcher(`rp-${i}`, 'Reliever'), assignedPosition: 'Reliever', battingOrder: null, isBackup: false,
        })),
        ...[1, 2, 3, 4].map(i => ({
            card: hitter(`bench-${i}`, 'DH'), assignedPosition: 'bench', battingOrder: null, isBackup: true,
        })),
    ];
    return { name: '', rules: 'AL', slots };
}

function withSlot(team: Team, cardId: string, patch: Partial<RosterSlot>): Team {
    return { ...team, slots: team.slots.map(s => (s.card.id === cardId ? { ...s, ...patch } : s)) };
}

test('a complete, legal team is valid', () => {
    expect(validateTeam(validTeam())).toMatchObject({ valid: true, errors: [], playerCount: 20 });
});

test('each empty required slot is named the way the builder labels it', () => {
    const team = validTeam();
    const without = (ids: string[]): Team => ({ ...team, slots: team.slots.filter(s => !ids.includes(s.card.id)) });
    expect(validateTeam(without(['sp-3', 'h-LF-RF-2', 'h-C'])).errors).toEqual([
        'Need exactly 20 players (have 17)',
        'Empty slot: C',
        'Empty slot: LF-RF',
        'Empty slot: SP3',
    ]);
});

test('two empty slots with the same label are one issue, not the same line twice', () => {
    const team = validTeam();
    const slots = team.slots.filter(s => !['h-LF-RF-1', 'h-LF-RF-2'].includes(s.card.id));
    expect(validateTeam({ ...team, slots }).errors).toEqual([
        'Need exactly 20 players (have 18)',
        'Empty slot: LF-RF (2)',
    ]);
});

describe('batting order', () => {
    test('a starter with no batting order makes the team invalid', () => {
        const result = validateTeam(withSlot(validTeam(), 'h-SS', { battingOrder: null }));
        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([expect.stringContaining('h-SS has no batting order')]);
    });

    test('two starters sharing a batting order make the team invalid', () => {
        const result = validateTeam(withSlot(validTeam(), 'h-SS', { battingOrder: 1 }));
        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([expect.stringContaining('Batting order 1 is used twice')]);
    });

    test('a lineup with no batting orders at all stays valid: the game bats the starters in roster order', () => {
        const team = validTeam();
        const unnumbered: Team = { ...team, slots: team.slots.map(s => ({ ...s, battingOrder: null })) };
        expect(validateTeam(unnumbered)).toMatchObject({ valid: true, errors: [] });
    });

    test('a bench hitter carrying a batting order makes the team invalid', () => {
        const result = validateTeam(withSlot(validTeam(), 'bench-1', { battingOrder: 4 }));
        expect(result.valid).toBe(false);
        expect(result.errors).toEqual(['bench-1 has a batting order but is not in the lineup']);
    });
});

describe('pitchers', () => {
    test('a pitcher on the bench makes the team invalid, with one error saying why', () => {
        const result = validateTeam(withSlot(validTeam(), 'rp-1', { assignedPosition: 'bench', isBackup: true }));
        expect(result.valid).toBe(false);
        expect(result.errors).toEqual(['Pitcher rp-1 cannot be on the bench']);
    });

    test('the bench rule follows the slot, as pricing does, not the isBackup flag', () => {
        const result = validateTeam(withSlot(validTeam(), 'rp-1', { assignedPosition: 'bench', isBackup: false }));
        expect(result.errors).toEqual(['Pitcher rp-1 cannot be on the bench']);
    });

    test('a pitcher in a field slot is rejected', () => {
        const result = validateTeam(withSlot(validTeam(), 'rp-1', { assignedPosition: 'DH' }));
        expect(result.errors).toContain('Pitcher rp-1 in invalid slot');
    });
});
