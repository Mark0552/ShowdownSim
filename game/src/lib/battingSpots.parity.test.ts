// @vitest-environment node
/**
 * stagedBattingSpots lets the defensive-setup editor show where each
 * substitute will bat before the change is accepted. The server decides
 * (handleDefenseSetupCommit); this suite checks the client's answer
 * against the lineup the server actually builds, in seeded games that make
 * defensive changes with substitutes, and on the hand-made cases the rule
 * is about.
 */

import { describe, it, expect } from 'vitest';
import type { GameState } from '../engine/gameEngine';
import { stagedBattingSpots } from './fielding';
// The server modules are plain JS without type declarations.
// @ts-ignore
import { playGameWithSubs } from '../../../server/test/support-fuzz.js';

const SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH'];

/** Nine players in batting order p1..p9, at the slots in SLOTS order. */
const lineup = SLOTS.map((slot, i) => ({ cardId: `p${i + 1}`, assignedPosition: slot }));
const current = Object.fromEntries(lineup.map(p => [p.assignedPosition, p.cardId]));

describe('stagedBattingSpots', () => {
    it('leaves everyone where he bats when nobody changes', () => {
        const spots = stagedBattingSpots(lineup, current);
        expect([...spots.entries()]).toEqual(lineup.map((p, i) => [p.cardId, i + 1]));
    });

    it('keeps a player\'s spot when he only changes position', () => {
        const spots = stagedBattingSpots(lineup, { ...current, '2B': 'p5', SS: 'p3' });
        expect(spots.get('p3')).toBe(3);
        expect(spots.get('p5')).toBe(5);
    });

    it('bats a substitute where the player he replaces batted', () => {
        const spots = stagedBattingSpots(lineup, { ...current, CF: 'b1' });
        expect(spots.get('b1')).toBe(8);
        expect(spots.has('p8')).toBe(false);
    });

    it('follows a substitute back through the players who only moved', () => {
        // b1 takes first base, the first baseman (p2) moves to DH, and the
        // DH (p9) leaves the game: b1 is in for p9 and bats ninth.
        const spots = stagedBattingSpots(lineup, { ...current, '1B': 'b1', DH: 'p2' });
        expect(spots.get('b1')).toBe(9);
        expect(spots.get('p2')).toBe(2);
    });

    it('does not swap spots between two substitutes (no double switch)', () => {
        const spots = stagedBattingSpots(lineup, { ...current, C: 'b1', CF: 'b2' });
        expect(spots.get('b1')).toBe(1);
        expect(spots.get('b2')).toBe(8);
    });
});

// Plays forty seeded games through the server engine: two seconds alone,
// more under load, so the default 5 s timeout is too tight.
describe('stagedBattingSpots against the server', { timeout: 60_000 }, () => {
    it('predicts the batting order of every defensive change in seeded games', () => {
        let withSubstitutes = 0;
        for (let seed = 1; seed <= 40; seed++) {
            playGameWithSubs(seed, {
                onAction: (prev: GameState, action: { type: string; alignment?: Record<string, string> }, next: GameState) => {
                    if (action.type !== 'DEFENSE_SETUP_COMMIT' || !action.alignment) return;
                    const side = prev.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
                    const before = prev[side].lineup;
                    const spots = stagedBattingSpots(before, action.alignment);
                    const built = next[side].lineup.map((p, i) => [p.cardId, i + 1]);
                    expect([...spots.entries()].sort(), `seed ${seed}`).toEqual(built.sort());
                    if (Object.values(action.alignment).some(id => !before.some(p => p.cardId === id))) withSubstitutes++;
                },
            });
        }
        expect(withSubstitutes).toBeGreaterThan(10);
    });
});
