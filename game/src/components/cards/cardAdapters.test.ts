import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hitterFinalToCard, pitcherFinalToCard } from './cardAdapters';
import type { HitterFinal, PitcherFinal } from '../../sim/simStats';
import { parsePositions } from '../../data/parsePosition';

interface RawCard { Name: string; 'Yr.': string; Ed: string; '#': number; Team: string; Position: string }

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../../simulation');
const load = (file: string): RawCard[] => JSON.parse(readFileSync(join(DATA_DIR, file), 'utf8'));
const hitters = load('hitters.json');
const pitchers = load('pitchers.json');

/** The row name the simulator builds for every card (sim/simEngine.ts). */
const simName = (c: RawCard) => `${c.Name} ${c['Yr.']} ${c.Ed} ${c['#']} ${c.Team}`;

describe('sim row -> card adapters', () => {
    it('recovers name, number, year, edition and team for every hitter', () => {
        for (const raw of hitters) {
            // Only the combined name is given, so every piece must come from parsing it.
            const card = hitterFinalToCard({ name: simName(raw), Position: raw.Position, chart: {} } as unknown as HitterFinal);
            expect([card.name, card.cardNum, card.year, card.edition, card.team])
                .toEqual([raw.Name, raw['#'], raw['Yr.'], raw.Ed, raw.Team]);
        }
    });

    it('recovers name, number, year, edition and team for every pitcher', () => {
        for (const raw of pitchers) {
            const card = pitcherFinalToCard({ name: simName(raw), Position: raw.Position, chart: {} } as unknown as PitcherFinal);
            expect([card.name, card.cardNum, card.year, card.edition, card.team])
                .toEqual([raw.Name, raw['#'], raw['Yr.'], raw.Ed, raw.Team]);
        }
    });

    it('handles a two-word team', () => {
        const card = hitterFinalToCard({ name: "Carlos Delgado '04 P 4 Blue Jays", Position: '1B+0', chart: {} } as unknown as HitterFinal);
        expect(card.name).toBe('Carlos Delgado');
        expect(card.cardNum).toBe(4);
        expect(card.team).toBe('Blue Jays');
    });

    it('expands group positions the way the catalog does', () => {
        const positionsOf = (position: string) =>
            hitterFinalToCard({ name: "Any Hitter '04 UL 1 Mets", Position: position, chart: {} } as unknown as HitterFinal).positions;
        expect(positionsOf('LF-RF+2')).toEqual([{ position: 'LF', fielding: 2 }, { position: 'RF', fielding: 2 }]);
        expect(positionsOf('OF+1')).toEqual([
            { position: 'LF', fielding: 1 }, { position: 'CF', fielding: 1 }, { position: 'RF', fielding: 1 },
        ]);
        expect(positionsOf('3B+3, IF+1')).toEqual([
            { position: '3B', fielding: 3 }, { position: '2B', fielding: 1 }, { position: 'SS', fielding: 1 },
        ]);
        expect(positionsOf('DH')).toEqual([{ position: 'DH', fielding: 0 }]);
        for (const raw of hitters) {
            expect(positionsOf(raw.Position), raw.Name).toEqual(parsePositions(raw.Position));
        }
    });

    it('maps every raw pitcher Position to its role, including "Closer+0"', () => {
        const roleOf = (position: string) =>
            pitcherFinalToCard({ name: "Any Pitcher '04 UL 1 Mets", Position: position, chart: {} } as unknown as PitcherFinal).role;
        expect(roleOf('Starter')).toBe('Starter');
        expect(roleOf('Reliever')).toBe('Reliever');
        expect(roleOf('Closer')).toBe('Closer');
        expect(roleOf('Closer+0')).toBe('Closer');
        // Every Position string in the data is one of the cases above.
        expect([...new Set(pitchers.map(p => p.Position))].sort()).toEqual(['Closer', 'Closer+0', 'Reliever', 'Starter']);
    });
});
