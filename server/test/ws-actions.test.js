/**
 * What the server does with actions it will not apply. Older browser
 * clients treat any `error` message as fatal and replace the board with an
 * error page, so a mistimed click (double tap, turn just changed, opponent
 * just dropped) must never be answered with one; it gets action_rejected.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, join, uuid } from './ws-harness.js';
import { buildLineup } from './helpers.js';
import { legalAction } from './ws-fixtures.js';

let server;
// These tests play a game as fast as the server answers, three messages a
// step from one socket, which is well over the per-socket limit meant for
// people clicking. The limit has its own test in ws-hardening.
before(async () => { server = await startServer({ WS_MAX_MESSAGES_PER_SECOND: '1000000' }); });
after(async () => { await server.stop(); });

/** Two players in a freshly started game (phase sp_roll, home to act). */
async function startGame() {
    const game = { gameId: uuid(), homeId: uuid(), awayId: uuid() };
    game.home = await join(server, { gameId: game.gameId, userId: game.homeId, role: 'home', lineupData: buildLineup() });
    game.away = await join(server, { gameId: game.gameId, userId: game.awayId, role: 'away', lineupData: buildLineup({ offset: 12 }) });
    await game.home.next('game_state');
    await game.away.next('game_state');
    return game;
}

describe('client-supplied game setup', () => {
    test('a series context sent by a client does not shape the game', async () => {
        const gameId = uuid();
        // Claiming to be game 2 of a series would skip the starting-pitcher
        // roll, pick each side's starter and tire the opponent's bullpen.
        const seriesContext = {
            gameNumber: 2,
            homeStarterOffset: 1,
            awayStarterOffset: 4,
            relieverHistory: { creator: {}, opponent: {} },
        };
        const home = await join(server, { gameId, userId: uuid(), role: 'home', lineupData: buildLineup(), seriesContext });
        const away = await join(server, { gameId, userId: uuid(), role: 'away', lineupData: buildLineup({ offset: 12 }), seriesContext });
        const started = (await away.next('game_state')).state;
        assert.equal(started.phase, 'sp_roll');
        assert.ok(!started.gameLog.some(line => /Series Game/.test(line)));
        home.close();
        away.close();
    });
});

describe('runner movements', () => {
    test('every state an action produces carries the movement list, even an empty one', async () => {
        // The client animates exactly this list when the field is there and
        // works the movements out for itself only when it is not.
        const { home, away } = await startGame();
        assert.equal('runnerMovements' in home.latestState(), false, 'a state sent on join has no list');

        home.action({ type: 'ROLL_STARTERS' });
        for (const client of [home, away]) {
            const message = await client.next('game_state');
            assert.deepEqual(message.runnerMovements, [], 'nobody moves on the starting-pitcher roll');
        }
        home.close();
        away.close();
    });
});

describe('actions outside their phase or side', () => {
    /** Play legal actions until `reached(state)`; returns that game_state message. */
    async function playUntil(clients, reached) {
        let latest = clients.home.latestState();
        for (let step = 0; !reached(latest.state); step++) {
            assert.ok(step < 400 && !latest.state.isOver, 'the phase under test was never reached');
            const actor = clients[latest.turn];
            actor.action(legalAction(latest.state));
            await actor.sync();
            await clients.home.sync();
            latest = clients.home.latestState();
        }
        return latest;
    }

    test('USE_ICON cannot hand the defence a 20 icon', async () => {
        const { home, away } = await startGame();
        const clients = { home, away };
        const before = await playUntil(clients, state => state.phase === 'defense_sub' || state.phase === 'pitch');
        const defence = clients[before.turn];
        const fielding = before.state.halfInning === 'top' ? before.state.homeTeam : before.state.awayTeam;

        // The 20 icon is spent with ROLL_PITCH { useIcon20 }, which checks
        // the pitcher and the once-an-inning limit. This path checked neither.
        for (let i = 0; i < 4; i++) {
            defence.action({ type: 'USE_ICON', cardId: fielding.pitcher.cardId, icon: '20' });
        }
        await defence.sync();
        await home.sync();
        assert.equal(home.latestState(), before, 'nothing was applied');
        assert.equal(before.state.controlModifier, 0);
        assert.deepEqual(defence.peek('action_rejected').map(m => m.message), ['', '', '', ''],
            'each one is answered, without a notice');
        home.close();
        away.close();
    });

    test("the offence cannot use the defence's icons or substitutions before the at-bat", async () => {
        const { home, away } = await startGame();
        const clients = { home, away };
        // pre_atbat is only offered when the offence has something to
        // decide, which takes a runner on base this early in a game.
        const before = await playUntil(clients, state => state.phase === 'pre_atbat');
        const offence = clients[before.turn];
        const fielding = before.state.halfInning === 'top' ? before.state.homeTeam : before.state.awayTeam;

        offence.action({ type: 'USE_ICON', cardId: fielding.pitcher.cardId, icon: '20' });
        offence.action({ type: 'USE_ICON', cardId: fielding.pitcher.cardId, icon: 'RP' });
        offence.action({ type: 'DEFENSIVE_SUB', position: fielding.lineup[0].assignedPosition, benchCardId: fielding.bench[0].cardId });
        await offence.sync();
        await home.sync();
        assert.equal(home.latestState(), before, 'the defence still has its turn to come');
        assert.equal(home.peek('error').length + away.peek('error').length, 0);

        // The offence's own step still works.
        offence.action({ type: 'SKIP_SUB' });
        await offence.sync();
        await home.sync();
        assert.equal(home.latestState().state.phase, 'defense_sub');
        home.close();
        away.close();
    });
});

describe('mistimed actions', () => {
    test('acting out of turn is refused without an error', async () => {
        const { home, away } = await startGame();
        away.action({ type: 'ROLL_STARTERS' });   // home rolls for starters
        const refusal = await away.next('action_rejected');
        assert.match(refusal.message, /not your turn/i);
        await home.sync();
        assert.equal(away.peek('error').length, 0);
        assert.equal(home.peek('game_state').length, 0, 'the game did not move');
        home.close();
        away.close();
    });

    test('a double tap never produces an error, whichever way the turn went', async () => {
        const { home, away } = await startGame();
        const clients = { home, away };
        let latest = home.latestState();

        for (let step = 0; step < 12; step++) {
            const actor = clients[latest.turn];
            const action = legalAction(latest.state);
            actor.action(action);
            actor.action(action);
            await actor.sync();
            await home.sync();
            assert.notEqual(home.latestState(), latest, `the first ${action.type} was applied`);
            latest = home.latestState();
        }
        assert.equal(home.peek('error').length + away.peek('error').length, 0);
        home.close();
        away.close();
    });

    test('an action the phase does not offer is answered with an empty refusal', async () => {
        // The client holds its buttons until the server answers an action.
        // A click left over from the previous phase (the turn stayed on this
        // side) has nothing to show, but it still needs that answer.
        const { home, away } = await startGame();
        home.action({ type: 'ROLL_SWING' });    // sp_roll is home's, but only ROLL_STARTERS belongs to it
        const refusal = await home.next('action_rejected');
        assert.equal(refusal.message, '', 'a stale action has nothing to show');
        await home.sync();
        await away.sync();
        assert.equal(home.peek('error').length, 0);
        assert.equal(home.peek('game_state').length + away.peek('game_state').length, 0, 'the game did not move');
        assert.equal(away.peek('action_rejected').length, 0, 'only the sender is answered');
        home.close();
        away.close();
    });

    test('a double tap is answered twice: the state, then a refusal', async () => {
        const { home, away } = await startGame();
        home.action({ type: 'ROLL_STARTERS' });
        home.action({ type: 'ROLL_STARTERS' });
        await home.sync();
        assert.equal(home.peek('game_state').length, 1);
        assert.equal(home.peek('action_rejected').length, 1, 'the second tap gets an answer too');
        assert.equal(home.peek('error').length, 0);
        home.close();
        away.close();
    });

    test('acting while the opponent is away is refused without an error', async () => {
        const { home, away } = await startGame();
        away.close();
        await home.next('player_left');

        home.action({ type: 'ROLL_STARTERS' });
        const refusal = await home.next('action_rejected');
        assert.match(refusal.message, /opponent/i);
        await home.sync();
        assert.equal(home.peek('error').length, 0);
        assert.equal(home.peek('game_state').length, 0);
        home.close();
    });
});
