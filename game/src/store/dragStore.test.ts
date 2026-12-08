import { describe, test, expect } from 'vitest';
import type { HitterCard, PitcherCard, ParsedPosition, PitcherRole } from '../types/cards';
import { getEligibleSlots } from './dragStore';

function hitter(positions: ParsedPosition[]): HitterCard {
    return {
        id: 'h', name: 'h', team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points: 100, onBase: 8, speed: 12, hand: 'R',
        positions, icons: [],
        chart: { SO: null, GB: null, FB: null, W: null, S: null, SPlus: null, DB: null, TR: null, HR: null },
        imagePath: '', type: 'hitter',
    };
}

function pitcher(role: PitcherRole): PitcherCard {
    return {
        id: 'p', name: 'p', team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points: 100, control: 4, ip: 6, role, hand: 'R', icons: [],
        chart: { PU: null, SO: null, GB: null, FB: null, W: null, S: null, DB: null, HR: null },
        imagePath: '', type: 'pitcher',
    };
}

const sorted = (set: Set<string>) => [...set].sort();

describe('getEligibleSlots', () => {
    test('no card, no slots', () => {
        expect(getEligibleSlots(null).size).toBe(0);
    });

    test('a hitter fits his own position, 1B, DH and the bench', () => {
        expect(sorted(getEligibleSlots(hitter([{ position: 'SS', fielding: 3 }]))))
            .toEqual(['1B', 'DH', 'SS', 'bench']);
    });

    test('a corner outfielder fits both LF-RF slots', () => {
        expect(sorted(getEligibleSlots(hitter([{ position: 'RF', fielding: 1 }]))))
            .toEqual(['1B', 'DH', 'LF-RF-1', 'LF-RF-2', 'bench']);
    });

    test('a starter fits the rotation and nothing else', () => {
        expect(sorted(getEligibleSlots(pitcher('Starter'))))
            .toEqual(['Starter-1', 'Starter-2', 'Starter-3', 'Starter-4']);
    });

    test.each<PitcherRole>(['Reliever', 'Closer'])('a %s fits the bullpen and nothing else', (role) => {
        expect(sorted(getEligibleSlots(pitcher(role)))).toEqual(['Closer', 'Reliever', 'bullpen']);
    });

    test.each<PitcherRole>(['Starter', 'Reliever', 'Closer'])('a %s cannot go on the bench', (role) => {
        expect(getEligibleSlots(pitcher(role)).has('bench')).toBe(false);
    });
});
