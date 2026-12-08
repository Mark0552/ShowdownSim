import { describe, test, expect } from 'vitest';
import type { Card, HitterCard, PitcherCard, PitcherRole } from '../types/cards';
import { parsePositions } from './parsePosition';
import { DEFAULT_FILTERS, filterCards, getFilterOptions, type FilterState } from './filters';

function hitter(name: string, position: string, extra: Partial<HitterCard> = {}): HitterCard {
    return {
        id: name, name, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points: 100, onBase: 8, speed: 12, hand: 'R',
        positions: parsePositions(position), icons: [],
        chart: { SO: null, GB: null, FB: null, W: null, S: null, SPlus: null, DB: null, TR: null, HR: null },
        imagePath: '', type: 'hitter', ...extra,
    };
}

function pitcher(name: string, role: PitcherRole, extra: Partial<PitcherCard> = {}): PitcherCard {
    return {
        id: name, name, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points: 100, control: 4, ip: 6, role, hand: 'R', icons: [],
        chart: { PU: null, SO: null, GB: null, FB: null, W: null, S: null, DB: null, HR: null },
        imagePath: '', type: 'pitcher', ...extra,
    };
}

const POOL: Card[] = [
    hitter('catcher', 'C+9, 1B+0', { points: 300, onBase: 11, icons: ['G'] }),
    hitter('shortstop', 'SS+4', { points: 250, speed: 18 }),
    hitter('left fielder', 'LF-RF+1', { points: 200 }),
    hitter('center fielder', 'CF+3', { points: 150 }),
    hitter('utility outfielder', 'OF+0', { points: 120 }),
    hitter('designated hitter', 'DH', { points: 400, onBase: 13 }),
    pitcher('ace', 'Starter', { points: 600, control: 6, ip: 8, icons: ['CY', '20'] }),
    pitcher('setup man', 'Reliever', { points: 90, control: 3, ip: 1 }),
    pitcher('closer', 'Closer', { points: 180, control: 5, ip: 1 }),
];

const names = (filters: Partial<FilterState>) =>
    filterCards(POOL, { ...DEFAULT_FILTERS, ...filters }).map(c => c.name);

describe('position filter', () => {
    test('a field position keeps the hitters who can play it', () => {
        expect(names({ position: 'C' })).toEqual(['catcher']);
        expect(names({ position: '1B' })).toEqual(['catcher']);
        expect(names({ position: 'CF' })).toEqual(['center fielder', 'utility outfielder']);
    });

    test('LF-RF keeps anyone who can play a corner outfield spot', () => {
        expect(names({ position: 'LF-RF' })).toEqual(['left fielder', 'utility outfielder']);
    });

    test('DH and AllHitters keep every hitter', () => {
        const hitters = ['designated hitter', 'catcher', 'shortstop', 'left fielder', 'center fielder', 'utility outfielder'];
        expect(names({ position: 'DH' })).toEqual(hitters);
        expect(names({ position: 'AllHitters' })).toEqual(hitters);
    });

    test('Starter and Bullpen split the pitchers by role', () => {
        expect(names({ position: 'Starter' })).toEqual(['ace']);
        expect(names({ position: 'Bullpen' })).toEqual(['closer', 'setup man']);
    });
});

describe('type, search and sort', () => {
    test('defaults list every card by points, highest first', () => {
        expect(names({})[0]).toBe('ace');
        expect(names({})).toHaveLength(POOL.length);
    });

    test('type narrows to hitters or pitchers', () => {
        expect(names({ type: 'pitcher' })).toEqual(['ace', 'closer', 'setup man']);
    });

    test('search matches the name, ignoring case', () => {
        expect(names({ search: 'FIELDER' })).toEqual(['left fielder', 'center fielder', 'utility outfielder']);
    });

    test('sort by name ascending', () => {
        expect(names({ type: 'pitcher', sortBy: 'name', sortDir: 'asc' })).toEqual(['ace', 'closer', 'setup man']);
    });
});

describe('rule builder', () => {
    test('a range on a pitcher stat leaves only pitchers in range', () => {
        expect(names({ rules: [{ kind: 'range', field: 'control', min: 5, max: null }] })).toEqual(['ace', 'closer']);
    });

    test('a range on a hitter stat leaves only hitters in range', () => {
        expect(names({ rules: [{ kind: 'range', field: 'onBase', min: 11, max: 12 }] })).toEqual(['catcher']);
    });

    test('rules are ANDed', () => {
        expect(names({
            rules: [{ kind: 'range', field: 'points', min: 150, max: null }, { kind: 'icon', icon: 'G' }],
        })).toEqual(['catcher']);
    });
});

test('getFilterOptions reports the real stat bounds and the icons in the pool', () => {
    const options = getFilterOptions(POOL);
    expect(options.statBounds.control).toEqual({ min: 3, max: 6 });
    expect(options.statBounds.points).toEqual({ min: 90, max: 600 });
    expect(options.icons).toEqual(['20', 'CY', 'G']);
});
