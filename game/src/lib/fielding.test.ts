import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    canBackupEnter, fieldingPenalty, gIconEligible, penaltyForAssignment,
    rawFieldingForAssignment, validPossible,
} from './fielding';
import type { Card } from '../types/cards';
import { parsePositions } from '../data/parsePosition';

// The server engine is plain JS with no type declarations.
// @ts-ignore
import * as serverFielding from '../../../server/engine/fielding.js';
// @ts-ignore
import * as serverDefense from '../../../server/engine/defense.js';
// @ts-ignore
import { getAllCards } from '../../../server/cards.js';

type Positions = { position: string; fielding: number }[];
interface ServerCard { id: string; name: string; type: 'hitter' | 'pitcher'; positions?: Positions }
interface RawHitter { Name: string; 'Yr.': string; Ed: string; '#': number; Team: string; Position: string }

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../server');

const serverCards: ServerCard[] = getAllCards();
const hitters = serverCards.filter(c => c.type === 'hitter');
const pitchers = serverCards.filter(c => c.type === 'pitcher');

// Every slot key a lineup uses, plus the bare position names.
const SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'LF-RF', 'LF', 'CF', 'RF', 'DH', 'bench'];

describe('client fielding rules match the server engine', () => {
    it('loads the whole card pool', () => {
        expect(hitters.length).toBeGreaterThan(700);
        expect(pitchers.length).toBeGreaterThan(400);
    });

    it('parses every hitter\'s Position string into the same native positions', () => {
        // Everything below is computed from these arrays, so the client's
        // parser has to produce what the server's does.
        const raw: RawHitter[] = JSON.parse(readFileSync(join(SERVER_DIR, 'data/hitters.json'), 'utf8'));
        expect(raw.length).toBe(hitters.length);
        const serverById = new Map(hitters.map(c => [c.id, c]));
        for (const r of raw) {
            const id = `${r.Name}|${r['Yr.']}|${r.Ed}|${r['#']}|${r.Team}`;
            expect(parsePositions(r.Position), id).toEqual(serverById.get(id)?.positions);
        }
    });

    it('penaltyForAssignment agrees for every hitter at every slot', () => {
        for (const card of hitters) {
            for (const slot of SLOTS) {
                expect(penaltyForAssignment(card.positions, slot), `${card.id} at ${slot}`)
                    .toBe(serverFielding.fieldingPenalty(card, slot).penalty);
            }
        }
    });

    it('fieldingPenalty returns the server\'s penalty, validity and reason', () => {
        // Pitchers too: they are invalid anywhere in the field.
        for (const card of [...hitters, ...pitchers.slice(0, 25)]) {
            for (const slot of SLOTS) {
                expect(fieldingPenalty(card as unknown as Card, slot), `${card.id} at ${slot}`)
                    .toEqual(serverFielding.fieldingPenalty(card, slot));
            }
        }
        expect(fieldingPenalty(null, 'SS')).toEqual(serverFielding.fieldingPenalty(null, 'SS'));
    });

    it('gIconEligible agrees for every hitter at every slot', () => {
        for (const card of hitters) {
            for (const slot of SLOTS) {
                expect(gIconEligible(card.positions, slot), `${card.id} at ${slot}`)
                    .toBe(serverFielding.gIconEligible(card, slot));
            }
        }
    });

    it('rawFieldingForAssignment agrees with getFieldingFromSlot', () => {
        for (const card of hitters) {
            for (const slot of SLOTS) {
                expect(rawFieldingForAssignment(card.positions, slot), `${card.id} at ${slot}`)
                    .toBe(serverFielding.getFieldingFromSlot(card.positions, slot));
            }
        }
    });

    it('validPossible agrees on thousands of sampled rosters', () => {
        // Deterministic LCG so a failure is reproducible.
        let seed = 20040401;
        const next = (n: number) => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed % n;
        };
        const outcomes = { possible: 0, impossible: 0 };
        for (let i = 0; i < 4000; i++) {
            // 6 to 12 cards: below, at and above the seven native slots.
            const size = 6 + next(7);
            const roster = Array.from({ length: size }, () => hitters[next(hitters.length)]);
            const expected: boolean = serverDefense.validPossible(roster);
            expect(validPossible(roster), roster.map(c => c.id).join(' / ')).toBe(expected);
            outcomes[expected ? 'possible' : 'impossible']++;
        }
        // The sample has to exercise both answers to mean anything.
        expect(outcomes.possible).toBeGreaterThan(100);
        expect(outcomes.impossible).toBeGreaterThan(100);
    });
});

describe('gIconEligible', () => {
    const cf: Positions = [{ position: 'CF', fielding: 3 }];
    const corner: Positions = [{ position: 'LF', fielding: 1 }, { position: 'RF', fielding: 1 }];

    it('is true only on-card', () => {
        expect(gIconEligible(cf, 'CF')).toBe(true);
        expect(gIconEligible(corner, 'LF-RF-2')).toBe(true);
        // A corner outfielder forced into centre keeps his glove at home.
        expect(gIconEligible(corner, 'CF')).toBe(false);
        expect(gIconEligible(cf, 'C')).toBe(false);
    });
});

describe('canBackupEnter', () => {
    it('lets home backups in from the bottom of the 6th', () => {
        expect(canBackupEnter(5, 'bottom', true)).toBe(false);
        expect(canBackupEnter(6, 'top', true)).toBe(false);
        expect(canBackupEnter(6, 'bottom', true)).toBe(true);
        expect(canBackupEnter(7, 'top', true)).toBe(true);
    });

    it('lets away backups in from the top of the 7th', () => {
        expect(canBackupEnter(6, 'top', false)).toBe(false);
        expect(canBackupEnter(6, 'bottom', false)).toBe(false);
        expect(canBackupEnter(7, 'top', false)).toBe(true);
        expect(canBackupEnter(12, 'bottom', false)).toBe(true);
    });
});
