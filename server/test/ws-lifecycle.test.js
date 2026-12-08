/**
 * Connection lifecycle: reconnects, replaced sockets, room cleanup and
 * liveness. A player's seat belongs to their newest connection, and nothing
 * an older or dead socket does may disturb it.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, join, uuid, sleep, waitFor } from './ws-harness.js';
import { buildLineup } from './helpers.js';

/** Two players in a freshly started game (phase sp_roll, home to act). */
async function startGame(server) {
    const game = { gameId: uuid(), homeId: uuid(), awayId: uuid() };
    game.home = await join(server, { gameId: game.gameId, userId: game.homeId, role: 'home', lineupData: buildLineup() });
    game.away = await join(server, { gameId: game.gameId, userId: game.awayId, role: 'away', lineupData: buildLineup({ offset: 12 }) });
    await game.home.next('game_state');
    await game.away.next('game_state');
    return game;
}

describe('replaced connections', () => {
    let server;
    before(async () => { server = await startServer(); });
    after(async () => { await server.stop(); });

    test('an older socket closing does not evict the connection that replaced it', async () => {
        const { gameId, homeId, home: oldHome, away } = await startGame(server);

        // Same player joins again (reconnect, second tab) while the first
        // socket is still open, as happens when a phone drops off wifi.
        const newHome = await join(server, { gameId, userId: homeId, role: 'home' });
        await newHome.next('game_state');

        oldHome.close();
        await oldHome.closed;
        await sleep(50);
        await away.sync();
        assert.equal(away.peek('player_left').length, 0, 'opponent must not be told the player left');

        // The live connection still holds the seat: it can act and both see it.
        newHome.action({ type: 'ROLL_STARTERS' });
        assert.notEqual((await away.next('game_state')).state.phase, 'sp_roll');
        assert.notEqual((await newHome.next('game_state')).state.phase, 'sp_roll');
        newHome.close();
        away.close();
    });

    test('the replaced socket is told, and can no longer act for the player', async () => {
        const { gameId, homeId, home: oldHome, away } = await startGame(server);
        const newHome = await join(server, { gameId, userId: homeId, role: 'home' });
        await newHome.next('game_state');

        const notice = await oldHome.next('error');
        assert.match(notice.message, /another tab or device/i);
        assert.equal(notice.fatal, true, 'the old tab must stop, not join again and take the seat back');

        oldHome.action({ type: 'ROLL_STARTERS' });
        assert.equal((await oldHome.next('action_rejected')).message, '', 'answered, so its lock is released');
        await oldHome.sync();
        await away.sync();
        assert.equal(away.peek('game_state').length, 0, 'the replaced socket must not move the game');
        oldHome.close();
        newHome.close();
        away.close();
    });

    test('a socket that joins another game gives up its seat in the first', async () => {
        const first = await startGame(server);
        const otherGame = uuid();

        first.home.send({ type: 'join_game', gameId: otherGame, userId: first.homeId, role: 'home' });
        await first.home.next('joined');
        assert.equal((await first.away.next('player_left')).userId, first.homeId);

        // Its close must not be attributed to the first game a second time.
        first.away.drain();
        first.home.close();
        await first.home.closed;
        await sleep(50);
        await first.away.sync();
        assert.equal(first.away.peek('player_left').length, 0);
        first.away.close();
    });
});

describe('presence', () => {
    let server;
    before(async () => { server = await startServer(); });
    after(async () => { await server.stop(); });

    test('a reconnect is announced to the opponent, not echoed to the player who reconnected', async () => {
        const { gameId, homeId, home, away } = await startGame(server);
        home.close();
        assert.equal((await away.next('player_left')).userId, homeId);

        const homeAgain = await join(server, { gameId, userId: homeId, role: 'home' });
        await homeAgain.next('game_state');
        assert.equal((await away.next('player_joined')).userId, homeId);
        await homeAgain.sync();
        assert.equal(homeAgain.peek('player_joined').length, 0);
        assert.equal(homeAgain.peek('player_left').length, 0, 'the opponent is here');
        homeAgain.close();
        away.close();
    });

    test('a player who reconnects while the opponent is away is told so, after the state', async () => {
        const { gameId, homeId, awayId, home, away } = await startGame(server);
        away.close();
        await home.next('player_left');
        home.close();

        // The client clears its "opponent disconnected" flag on game_state,
        // so the notice has to follow it.
        const homeAgain = await join(server, { gameId, userId: homeId, role: 'home' });
        await homeAgain.sync();
        const types = homeAgain.drain().map(m => m.type);
        assert.deepEqual(types.filter(t => t === 'game_state' || t === 'player_left'), ['game_state', 'player_left']);

        // When the opponent returns the notice is lifted.
        const awayAgain = await join(server, { gameId, userId: awayId, role: 'away' });
        await awayAgain.next('game_state');
        assert.equal((await homeAgain.next('player_joined')).userId, awayId);
        homeAgain.close();
        awayAgain.close();
    });
});

describe('heartbeat', () => {
    let server;
    before(async () => { server = await startServer({ WS_HEARTBEAT_MS: '100' }); });
    after(async () => { await server.stop(); });

    test('a connection that stops answering pings is dropped and the opponent is told', async () => {
        const gameId = uuid();
        const homeId = uuid();
        // autoPong off stands in for a phone that went to sleep or lost
        // signal: the TCP connection looks open but nothing answers.
        const home = await join(server, { gameId, userId: homeId, role: 'home', lineupData: buildLineup() }, { autoPong: false });
        const away = await join(server, { gameId, userId: uuid(), role: 'away', lineupData: buildLineup({ offset: 12 }) });
        await away.next('game_state');

        assert.equal((await away.next('player_left', 2000)).userId, homeId);
        await home.closed;
        away.close();
    });

    test('connections that answer pings stay up', async () => {
        const { home, away } = await startGame(server);
        await sleep(450);   // several heartbeat rounds
        home.action({ type: 'ROLL_STARTERS' });
        assert.notEqual((await away.next('game_state')).state.phase, 'sp_roll');
        assert.equal(away.peek('player_left').length, 0);
        home.close();
        away.close();
    });
});

describe('room cleanup', () => {
    let server;
    before(async () => { server = await startServer({ ROOM_IDLE_MS: '200' }); });
    after(async () => { await server.stop(); });

    test('an empty room is dropped after the idle period', async () => {
        const before = (await server.health()).rooms;
        const { home, away } = await startGame(server);
        assert.equal((await server.health()).rooms, before + 1);
        home.close();
        away.close();
        await waitFor(async () => (await server.health()).rooms === before, 'the idle room to be dropped', 2000);
    });

    test('a timer left over from an earlier disconnect never drops a room that is in use again', async () => {
        const { gameId, homeId, awayId, home, away } = await startGame(server);

        // Staggered departures used to arm one timer each; the second timer
        // fired after both players were back and deleted their room.
        home.close();
        await sleep(120);
        away.close();
        await sleep(120);   // first timer has fired by now

        const home2 = await join(server, { gameId, userId: homeId, role: 'home', lineupData: buildLineup() });
        const away2 = await join(server, { gameId, userId: awayId, role: 'away', lineupData: buildLineup({ offset: 12 }) });
        await home2.next('game_state');
        await away2.next('game_state');
        await sleep(300);   // well past the second timer

        // A reconnect must land in the same room: it gets the game straight
        // away instead of 'waiting' in a fresh, empty one.
        home2.close();
        const home3 = await join(server, { gameId, userId: homeId, role: 'home' });
        assert.equal((await home3.next('game_state')).state.phase, 'sp_roll');
        home3.action({ type: 'ROLL_STARTERS' });
        assert.notEqual((await away2.next('game_state')).state.phase, 'sp_roll');
        home3.close();
        away2.close();
    });
});
