/**
 * The random-play net from atbat-fuzz.js with the steal contracts switched
 * on: double steals are played, a caught stealing that ends the inning must
 * leave the batter due up, a steal result replaces any other pending
 * fielding result, and runnerResponsiblePitcher lists exactly the runners on
 * base after every action.
 *
 * A second run (support-fuzz.js) adds pinch hitters, pinch runners and
 * defensive changes, and checks each team's roster after every action.
 * A failure names the seed and the action; replay it with playGame(seed, …)
 * or playGameWithSubs(seed).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playGame, STEAL_STRICT } from './atbat-fuzz.js';
import { playGameWithSubs } from './support-fuzz.js';

const GAMES = 120;
const SUB_GAMES = 80;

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

test(`${SUB_GAMES} seeded random games with substitutions hold every engine and roster invariant`, () => {
    const seen = {};
    const count = (kind) => { seen[kind] = (seen[kind] || 0) + 1; };
    const phases = new Set();

    for (let seed = 1; seed <= SUB_GAMES; seed++) {
        playGameWithSubs(seed, {
            onAction: (prev, action, next) => {
                phases.add(prev.phase);
                phases.add(next.phase);
                count(action.type);
                if (prev.phase === 'defense_setup') count('forced defense setup');
                if (action.type === 'PINCH_HIT' && prev.bases.first !== next.bases.first) count('pinch hit for a runner');
                if (action.type === 'DEFENSE_SETUP_COMMIT') {
                    const side = prev.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
                    const entered = next[side].usedPlayers.length - prev[side].usedPlayers.length;
                    if (entered === 1) count('one-player defensive change');
                    if (entered > 1) count('multi-player defensive change');
                }
            },
        });
    }

    for (const kind of [
        'PINCH_HIT', 'PINCH_RUN', 'PITCHING_CHANGE', 'DEFENSE_SETUP_COMMIT', 'DEFENSIVE_SUB', 'POSITION_SWAP',
        'forced defense setup', 'pinch hit for a runner', 'one-player defensive change', 'multi-player defensive change',
    ]) {
        assert.ok(seen[kind] > 0, `never played: ${kind}`);
    }

    // The server keeps a list of legal actions per phase (VALID_ACTIONS in
    // index.js) and the client a set of buttons. These are the phases a game
    // passes through: a phase missing here is unreachable, and one the engine
    // entered without being listed here would leave both players stuck.
    assert.deepEqual([...phases].sort(), [
        'sp_roll', 'defense_setup', 'pre_atbat', 'defense_sub', 'bunt_decision', 'pitch', 'swing',
        'result_icons', 'gb_decision', 'steal_sb', 'steal_trailing_decision', 'steal_resolve',
        'extra_base_offer', 'extra_base', 'game_over',
    ].sort());
});

test('the same seed replays the same game with substitutions', () => {
    const first = playGameWithSubs(11);
    const second = playGameWithSubs(11);
    assert.equal(first.actions, second.actions);
    assert.deepEqual(second.state, first.state);
});
