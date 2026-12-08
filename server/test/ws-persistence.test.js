/**
 * How the server reads and writes the games table, against an in-process
 * PostgREST stand-in. The row is the only copy of a game once its room is
 * gone, so the rule under test is: a saved game is restored exactly, and
 * nothing short of "the row has no play state" ever starts a new one.
 */

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, startFakeSupabase, connect, join, uuid, sleep, waitFor } from './ws-harness.js';
import { buildLineup } from './helpers.js';
import { playState, gameRow } from './ws-fixtures.js';

let fake;
let server;
before(async () => {
    fake = await startFakeSupabase();
    server = await startServer(fake.env);
});
after(async () => {
    await server.stop();
    await fake.stop();
});
beforeEach(() => {
    fake.intercept = null;
    fake.requests.length = 0;
});

/** Put an in-progress game (inning 7) in the fake database. */
function seedSavedGame() {
    const game = { gameId: uuid(), homeId: uuid(), awayId: uuid() };
    game.row = gameRow({
        id: game.gameId,
        status: 'in_progress',
        home_user_id: game.homeId,
        away_user_id: game.awayId,
        state: playState(game.homeId, game.awayId, { inning: 7 }),
    });
    fake.tables.games.push(game.row);
    return game;
}

const homeLineup = () => buildLineup();
const awayLineup = () => buildLineup({ offset: 12 });

describe('restoring a saved game', () => {
    test('both players get the saved state back, and nothing is rewritten', async () => {
        const { gameId, homeId, awayId } = seedSavedGame();
        const home = await join(server, { gameId, userId: homeId, role: 'home' });
        const away = await join(server, { gameId, userId: awayId, role: 'away' });

        assert.equal((await home.next('game_state')).state.inning, 7);
        assert.equal((await away.next('game_state')).state.inning, 7);
        await sleep(50);
        assert.equal(fake.writes('games').length, 0);
        home.close();
        away.close();
    });

    test('a failed read is never taken to mean "no saved game"', async () => {
        const { gameId, homeId, awayId, row } = seedSavedGame();
        fake.intercept = ({ method }) => (method === 'GET' ? 'fail' : undefined);

        // Both players arrive with lineups, which is everything a new game
        // needs. Only the row says there already is one.
        for (const [userId, role, lineupData] of [[homeId, 'home', homeLineup()], [awayId, 'away', awayLineup()]]) {
            const client = await connect(server);
            client.send({ type: 'join_game', gameId, userId, role, lineupData });
            assert.match((await client.next('error')).message, /could not load/i);
            assert.equal(client.peek('game_state').length, 0);
            client.close();
        }
        await sleep(50);
        assert.equal(fake.writes('games').length, 0, 'the saved game must not be overwritten');
        assert.equal(row.state.inning, 7);

        // Once the database answers again the same game comes back.
        fake.intercept = null;
        const home = await join(server, { gameId, userId: homeId, role: 'home', lineupData: homeLineup() });
        const away = await join(server, { gameId, userId: awayId, role: 'away', lineupData: awayLineup() });
        assert.equal((await home.next('game_state')).state.inning, 7);
        assert.equal((await away.next('game_state')).state.inning, 7);
        home.close();
        away.close();
    });

    test('a read that fails once is retried without the player noticing', async () => {
        const { gameId, homeId, awayId } = seedSavedGame();
        let failures = 1;
        fake.intercept = ({ method }) => (method === 'GET' && failures-- > 0 ? 'fail' : undefined);

        const home = await join(server, { gameId, userId: homeId, role: 'home' });
        const away = await join(server, { gameId, userId: awayId, role: 'away' });
        assert.equal((await away.next('game_state')).state.inning, 7);
        assert.equal(home.peek('error').length, 0);
        home.close();
        away.close();
    });

    test('two players joining at the same moment restore the game once', async () => {
        const { gameId, homeId, awayId } = seedSavedGame();
        fake.intercept = async ({ method }) => { if (method === 'GET') await sleep(150); };

        const home = await connect(server);
        const away = await connect(server);
        home.send({ type: 'join_game', gameId, userId: homeId, role: 'home' });
        away.send({ type: 'join_game', gameId, userId: awayId, role: 'away' });

        assert.equal((await home.next('game_state')).state.inning, 7);
        assert.equal((await away.next('game_state')).state.inning, 7);
        // Home restores nothing on its own (its opponent is not seated yet)
        // and away restores for both: one read each, no second snapshot that
        // could land late and roll the room back.
        assert.equal(fake.reads('games').length, 2);
        home.close();
        away.close();
    });

    test('reconnecting to a room that is still in memory does not touch the database', async () => {
        const { gameId, homeId, awayId } = seedSavedGame();
        const home = await join(server, { gameId, userId: homeId, role: 'home' });
        const away = await join(server, { gameId, userId: awayId, role: 'away' });
        await away.next('game_state');
        fake.requests.length = 0;

        home.close();
        const homeAgain = await join(server, { gameId, userId: homeId, role: 'home' });
        assert.equal((await homeAgain.next('game_state')).state.inning, 7);
        assert.equal(fake.requests.length, 0);
        homeAgain.close();
        away.close();
    });

    test('a finished game is restored, not replayed', async () => {
        const game = seedSavedGame();
        game.row.status = 'finished';
        game.row.winner_user_id = game.homeId;
        game.row.state = { ...game.row.state, isOver: true, winnerId: game.homeId };

        const home = await join(server, { gameId: game.gameId, userId: game.homeId, role: 'home', lineupData: homeLineup() });
        const away = await join(server, { gameId: game.gameId, userId: game.awayId, role: 'away', lineupData: awayLineup() });
        const restored = await away.next('game_state');
        assert.equal(restored.state.isOver, true);
        assert.equal(restored.turn, null);
        await sleep(50);
        assert.equal(fake.writes('games').length, 0);
        home.close();
        away.close();
    });
});

describe('starting a new game', () => {
    test('a row with no play state is initialised from the two lineups and saved', async () => {
        const gameId = uuid();
        const homeId = uuid();
        const awayId = uuid();
        const row = gameRow({ id: gameId, home_user_id: homeId, away_user_id: awayId });
        fake.tables.games.push(row);

        const home = await join(server, { gameId, userId: homeId, role: 'home', lineupData: homeLineup() });
        assert.equal((await home.next('waiting')).message, 'Waiting for opponent...');
        const away = await join(server, { gameId, userId: awayId, role: 'away', lineupData: awayLineup() });
        assert.equal((await home.next('game_state')).state.phase, 'sp_roll');
        assert.equal((await away.next('game_state')).state.phase, 'sp_roll');

        await waitFor(() => row.status === 'in_progress', 'the new game to be saved');
        assert.equal(row.state.phase, 'sp_roll');
        assert.ok(row.state.homeLineup && row.state.awayLineup, 'lineups are kept on the saved state');
        home.close();
        away.close();
    });

    test('a game id with no row is refused and leaves no room behind', async () => {
        const roomsBefore = (await server.health()).rooms;
        const client = await connect(server);
        client.send({ type: 'join_game', gameId: uuid(), userId: uuid(), role: 'home', lineupData: homeLineup() });
        assert.equal((await client.next('error')).message, 'Game not found');
        assert.equal((await server.health()).rooms, roomsBefore);
        client.close();
    });
});
