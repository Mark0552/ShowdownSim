import { describe, test, expect } from 'vitest';
import { parsePositions, parsePitcherRole, canPlayPosition } from './parsePosition';

/** "SS+4" style summary of a parsed list, in order. */
const parsed = (positionStr: string) => parsePositions(positionStr).map(p => `${p.position}+${p.fielding}`);

describe('parsePositions', () => {
    test('single and multiple positions', () => {
        expect(parsed('SS+4')).toEqual(['SS+4']);
        expect(parsed('C+9, 1B+0')).toEqual(['C+9', '1B+0']);
    });

    test('groups expand to their positions', () => {
        expect(parsed('OF+1')).toEqual(['LF+1', 'CF+1', 'RF+1']);
        expect(parsed('IF+0')).toEqual(['2B+0', '3B+0', 'SS+0']);
        expect(parsed('LF-RF+2')).toEqual(['LF+2', 'RF+2']);
    });

    test('a position without a rating counts as +0', () => {
        expect(parsed('DH')).toEqual(['DH+0']);
    });

    test('empty, dash and pitcher roles yield no field positions', () => {
        expect(parsed('')).toEqual([]);
        expect(parsed('-')).toEqual([]);
        expect(parsed('Starter')).toEqual([]);
        expect(parsed('Closer+0')).toEqual([]);
    });

    // The two cards in the pool that list a position and a group containing it.
    test("a position also covered by a group is listed once, at its best rating (Shane Halter '04)", () => {
        expect(parsed('3B+3, IF+1')).toEqual(['3B+3', '2B+1', 'SS+1']);
    });

    test("overlapping groups are merged (Roger Cedeno '04)", () => {
        expect(parsed('LF-RF+1, OF+0')).toEqual(['LF+1', 'RF+1', 'CF+0']);
    });

    test('the best rating wins even when the group comes first', () => {
        expect(parsed('IF+1, 3B+3')).toEqual(['2B+1', '3B+3', 'SS+1']);
    });
});

describe('canPlayPosition', () => {
    test('LF-RF means either corner', () => {
        expect(canPlayPosition(parsePositions('LF-RF+1'), 'LF-RF')).toBe(true);
        expect(canPlayPosition([{ position: 'RF', fielding: 0 }], 'LF-RF')).toBe(true);
        expect(canPlayPosition(parsePositions('OF+0'), 'LF-RF')).toBe(true);
        expect(canPlayPosition(parsePositions('CF+2'), 'LF-RF')).toBe(false);
    });

    test('other positions need an exact match', () => {
        expect(canPlayPosition(parsePositions('IF+1'), 'SS')).toBe(true);
        expect(canPlayPosition(parsePositions('IF+1'), '1B')).toBe(false);
    });
});

test('parsePitcherRole', () => {
    expect(parsePitcherRole('Starter')).toBe('Starter');
    expect(parsePitcherRole('Reliever')).toBe('Reliever');
    expect(parsePitcherRole('Closer+0')).toBe('Closer');
});
