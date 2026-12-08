// @vitest-environment node
/**
 * Runner movements are worked out twice: server/engine/movements.js builds
 * the list sent with every state an action produced, and movements.ts
 * rebuilds it on the client for a state that arrives without one (join or
 * rejoin). The board animates whichever it has, so the two must agree on
 * every pair of states. This suite plays seeded games with the server
 * engine, through the same drivers the server's own fuzz tests use (built
 * on server/test/helpers.js), and compares both answers after every action.
 */

import { describe, it, expect } from 'vitest';
import type { GameState } from './gameEngine';
import { computeRunnerMovements as clientMovements } from './movements';
// The server modules are plain JS without type declarations.
// @ts-ignore
import { computeRunnerMovements as serverMovementsJs } from '../../../server/engine/movements.js';
// @ts-ignore
import { playGame } from '../../../server/test/atbat-fuzz.js';
// @ts-ignore
import { playGameWithSubs } from '../../../server/test/support-fuzz.js';

const serverMovements = serverMovementsJs as typeof clientMovements;

type OnAction = (prev: GameState, action: { type: string }, next: GameState) => void;

/**
 * Compare both copies on every action of the game, and on the span of the
 * last few actions: a client back from a dropped connection diffs the
 * rejoin state against the last state it showed, which can be several
 * actions old. Returns what was seen.
 */
function comparePlayedGame(play: (seed: number, options: { onAction: OnAction }) => unknown, seed: number) {
    const seen = { pairs: 0, moved: 0, pinchRuns: 0 };
    const recent: GameState[] = [];
    play(seed, {
        onAction: (prev, action, next) => {
            const where = `seed ${seed}: ${JSON.stringify(action)} in ${prev.phase}`;
            const fromServer = serverMovements(prev, next);
            expect(clientMovements(prev, next), where).toEqual(fromServer);
            recent.push(prev);
            if (recent.length > 3) recent.shift();
            expect(clientMovements(recent[0], next), `${where}, ${recent.length} actions back`)
                .toEqual(serverMovements(recent[0], next));
            seen.pairs++;
            seen.moved += fromServer.length;
            if (action.type === 'PINCH_RUN') seen.pinchRuns++;
        },
    });
    return seen;
}

// Plays forty seeded games through the server engine: a second or two
// alone, more under load, so the default 5 s timeout is too tight.
describe('runner movements: client copy against the server', { timeout: 60_000 }, () => {
    it('agree after every action of seeded games', () => {
        let pairs = 0;
        let moved = 0;
        for (let seed = 1; seed <= 25; seed++) {
            const seen = comparePlayedGame(playGame, seed);
            pairs += seen.pairs;
            moved += seen.moved;
        }
        // Guard against a driver that stopped playing real games.
        expect(pairs).toBeGreaterThan(2000);
        expect(moved).toBeGreaterThan(1000);
    });

    it('agree in seeded games with pinch hitters, pinch runners and defensive subs', () => {
        let pinchRuns = 0;
        for (let seed = 1; seed <= 15; seed++) {
            pinchRuns += comparePlayedGame(playGameWithSubs, seed).pinchRuns;
        }
        expect(pinchRuns).toBeGreaterThan(0);
    });
});
