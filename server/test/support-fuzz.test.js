/**
 * The random-play net from atbat-fuzz.js with the steal contracts switched
 * on: double steals are played, a caught stealing that ends the inning must
 * leave the batter due up, a steal result replaces any other pending
 * fielding result, and runnerResponsiblePitcher lists exactly the runners on
 * base after every action.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playGame, STEAL_STRICT } from './atbat-fuzz.js';

const GAMES = 120;

test(`${GAMES} seeded random games hold the steal contracts`, () => {
    let doubleSteals = 0;
    let caughtForThirdOut = 0;
    let throws = 0;

    for (let seed = 1; seed <= GAMES; seed++) {
        playGame(seed, {
            ...STEAL_STRICT,
            onAction: (prev, action, next) => {
                if (action.type === 'STEAL_TRAILING_DECISION' && action.attempt) doubleSteals++;
                if (action.type !== 'STEAL_G_DECISION') return;
                throws++;
                assert.equal(next.lastRollType, 'steal');
                if (prev.outs === 2 && next.pendingStealResult?.safe === false) caughtForThirdOut++;
            },
        });
    }

    // The contracts are only exercised if the games reach them.
    assert.ok(throws > GAMES, 'too few steal throws');
    assert.ok(doubleSteals > 0, 'no double steal was attempted');
    assert.ok(caughtForThirdOut > 0, 'no caught stealing ended an inning');
});
