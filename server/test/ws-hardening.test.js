/**
 * Bad input must never take the server down: every live game shares one
 * process, so a hostile or malformed message gets an error reply (or is
 * ignored) and the process keeps serving.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, connect, join, uuid, sleep } from './ws-harness.js';
import { buildLineup } from './helpers.js';
import { legalAction } from './ws-fixtures.js';

describe('malformed messages', () => {
    let server;
    before(async () => { server = await startServer(); });
    after(async () => { await server.stop(); });

    test('JSON that is not an object gets an error reply', async () => {
        const client = await connect(server);
        for (const frame of ['null', '42', '"join_game"', '[]', 'true']) {
            client.sendRaw(frame);
            const reply = await client.next('error');
            assert.match(reply.message, /invalid/i, `reply to ${frame}`);
            assert.equal(reply.fatal, false, 'the connection is still usable');
        }
        client.close();
        assert.equal((await server.health()).ok, true);
    });

    test('invalid JSON gets an error reply', async () => {
        const client = await connect(server);
        client.sendRaw('{not json');
        const reply = await client.next('error');
        assert.equal(reply.message, 'Invalid JSON');
        assert.equal(reply.fatal, false);
        client.close();
    });

    test('an action on a socket that has not joined is a notice: the socket can still join', async () => {
        const client = await connect(server);
        client.action({ type: 'ROLL_STARTERS' });
        const reply = await client.next('error');
        assert.equal(reply.message, 'Not in a game');
        assert.equal(reply.fatal, false);
        client.close();
    });

    test('an unknown message type is a notice, not the end of the session', async () => {
        const client = await connect(server);
        client.send({ type: 'hello' });
        const reply = await client.next('error');
        assert.match(reply.message, /unknown type/i);
        assert.equal(reply.fatal, false);
        client.close();
    });

    test('an action without a usable payload gets an error reply', async () => {
        const gameId = uuid();
        const home = await join(server, { gameId, userId: uuid(), role: 'home', lineupData: buildLineup() });
        const away = await join(server, { gameId, userId: uuid(), role: 'away', lineupData: buildLineup({ offset: 12 }) });
        await home.next('game_state');
        await away.next('game_state');

        for (const action of [undefined, null, 7, 'ROLL_STARTERS', [], {}, { type: 5 }]) {
            home.send({ type: 'action', action });
            const reply = await home.next('error');
            assert.match(reply.message, /invalid action/i, `reply to ${JSON.stringify(action)}`);
            assert.equal(reply.fatal, false, 'the game goes on');
        }
        // The game is untouched and still playable.
        home.action({ type: 'ROLL_STARTERS' });
        const next = await away.next('game_state');
        assert.notEqual(next.state.phase, 'sp_roll');
        home.close();
        away.close();
    });

    test('join_game with missing or malformed fields is refused', async () => {
        const client = await connect(server);
        const roomsBefore = (await server.health()).rooms;
        const bad = [
            {},
            { gameId: uuid(), userId: uuid() },
            { gameId: 5, userId: uuid(), role: 'home' },
            { gameId: uuid(), userId: { id: 1 }, role: 'home' },
            { gameId: uuid(), userId: uuid(), role: 'umpire' },
            { gameId: uuid(), userId: uuid(), role: ['home'] },
        ];
        for (const fields of bad) {
            client.send({ type: 'join_game', ...fields });
            assert.equal((await client.next('error')).fatal, true, `no retry of ${JSON.stringify(fields)} can succeed`);
        }
        assert.equal((await server.health()).rooms, roomsBefore, 'refused joins must not leave rooms behind');
        client.close();
    });

    test('lineup data the engine cannot build a team from does not start (or crash) a game', async () => {
        const gameId = uuid();
        const homeId = uuid();
        const awayId = uuid();
        const badLineups = [{ slots: [{}] }, { slots: [null] }, { slots: 'nine' }, 'lineup', { slots: [{ card: { type: 'hitter', positions: 'C' } }] }];
        for (const lineupData of badLineups) {
            const home = await join(server, { gameId, userId: homeId, role: 'home', lineupData });
            const away = await join(server, { gameId, userId: awayId, role: 'away', lineupData });
            await away.sync();
            assert.equal(away.peek('game_state').length, 0, `no game from ${JSON.stringify(lineupData)}`);
            home.close();
            away.close();
        }
        assert.equal((await server.health()).ok, true);

        // The same game still starts once both players send real lineups.
        const home = await join(server, { gameId, userId: homeId, role: 'home', lineupData: buildLineup() });
        const away = await join(server, { gameId, userId: awayId, role: 'away', lineupData: buildLineup({ offset: 12 }) });
        assert.equal((await home.next('game_state')).state.phase, 'sp_roll');
        assert.equal((await away.next('game_state')).state.phase, 'sp_roll');
        home.close();
        away.close();
    });
});

// Every action type the engine routes, sent with payloads of the wrong shape,
// followed by the types it used to route, which an old client may still send.
const ACTION_TYPES = [
    'ROLL_STARTERS', 'ROLL_PITCH', 'ROLL_SWING', 'PINCH_HIT', 'PITCHING_CHANGE', 'PINCH_RUN',
    'DEFENSE_SETUP_COMMIT', 'USE_ICON', 'GB_DECISION', 'STEAL',
    'STEAL_SB_DECISION', 'STEAL_TRAILING_DECISION', 'STEAL_G_DECISION', 'SEND_RUNNERS',
    'HOLD_RUNNERS', 'EXTRA_BASE_THROW', 'SKIP_SUB', 'SKIP_ICONS',
    'INTENTIONAL_WALK', 'SAC_BUNT', 'SKIP_BUNT',
    'DEFENSIVE_SUB', 'POSITION_SWAP', 'SKIP_EXTRA_BASE', 'SKIP_IBB',
];
const JUNK_PAYLOADS = [
    { runnerIds: 1, runnerId: {} },
    { alignment: 7 },
    { alignment: { C: null, '1B': [] } },
    { cardId: {}, icon: 'SB' },
    { cardId: [], icon: 'RP', targetId: 0 },
    { benchCardId: [], lineupIndex: 'x', position: null, base: 9 },
    { choice: {}, goldGloveCardId: {}, targetRunnerId: [] },
    { slotA: 1, slotB: null, bullpenCardId: {}, pitcherId: [] },
];

describe('hostile action payloads', () => {
    let server;
    // The bot sends hundreds of messages per phase; the per-socket limit is
    // covered separately below.
    before(async () => { server = await startServer({ WS_MAX_MESSAGES_PER_SECOND: '1000000' }); });
    after(async () => { await server.stop(); });

    test('wrong-shaped payloads in every phase a game reaches never stop the server or the game', async () => {
        const gameId = uuid();
        const clients = {
            home: await join(server, { gameId, userId: uuid(), role: 'home', lineupData: buildLineup() }),
            away: await join(server, { gameId, userId: uuid(), role: 'away', lineupData: buildLineup({ offset: 12 }) }),
        };
        await clients.home.next('game_state');
        await clients.away.next('game_state');

        const seenPhases = new Set();
        let legalSteps = 0;
        // Dice are random, so which phases come up varies; the claim under
        // test (nothing a client sends stops the server) holds for all of them.
        while (legalSteps < 80) {
            let current = clients.home.latestState();
            if (current.state.isOver) break;

            if (!seenPhases.has(current.state.phase)) {
                seenPhases.add(current.state.phase);
                for (const client of [clients.home, clients.away]) {
                    for (const type of ACTION_TYPES) {
                        for (const junk of JUNK_PAYLOADS) client.action({ type, ...junk });
                    }
                    await client.sync();
                }
                await clients.home.sync();
                assert.equal(server.isRunning(), true, `server died in phase ${current.state.phase}:\n${server.output()}`);
                // Some junk is a legal action in disguise and moves the game on.
                current = clients.home.latestState();
                if (current.state.isOver) break;
            }

            const actor = clients[current.turn];
            actor.action(legalAction(current.state));
            await actor.sync();
            await clients.home.sync();
            assert.notEqual(clients.home.latestState(), current,
                `a legal ${current.state.phase} action no longer advances the game`);
            legalSteps++;
        }

        assert.equal(server.isRunning(), true, server.output());
        assert.equal((await server.health()).ok, true);
        assert.ok(seenPhases.has('pitch') && seenPhases.has('swing'), `phases reached: ${[...seenPhases]}`);
        clients.home.close();
        clients.away.close();
    });
});

describe('startup', () => {
    test('a production start without the Supabase service key fails fast', async () => {
        // Running without persistence is a development convenience; deployed,
        // it would silently accept games that are never saved.
        await assert.rejects(
            startServer({ NODE_ENV: 'production', SUPABASE_SERVICE_KEY: '' }),
            /exited before listening \(code 1[\s\S]*SUPABASE_SERVICE_KEY/,
        );
    });

    test('a production start with the key comes up', async () => {
        const server = await startServer({
            NODE_ENV: 'production',
            SUPABASE_URL: 'http://127.0.0.1:9',
            SUPABASE_SERVICE_KEY: 'test-service-key',
        });
        try {
            const health = await server.health();
            assert.equal(health.ok, true);
            assert.equal(health.persistence, true);
        } finally {
            await server.stop();
        }
    });

    test('a development start without the key says so in /health', async () => {
        // The process answers either way; this is how a monitor tells a
        // server that saves games from one that does not.
        const server = await startServer();
        try {
            const health = await server.health();
            assert.equal(health.ok, true);
            assert.equal(health.persistence, false);
        } finally {
            await server.stop();
        }
    });
});

describe('protocol-level abuse', () => {
    let server;
    before(async () => { server = await startServer(); });
    after(async () => { await server.stop(); });

    test('an invalid WebSocket frame only costs that connection', async () => {
        const bystander = await connect(server);
        const attacker = await connect(server);
        // Unmasked frame with a reserved opcode: the server-side receiver
        // raises a protocol error on this socket.
        attacker.ws._socket.write(Buffer.from([0x83, 0x00]));
        await attacker.closed;

        await sleep(50);
        assert.equal(server.isRunning(), true, server.output());
        await bystander.sync();
        bystander.close();
    });

    test('an oversized message closes only the sender', async () => {
        const bystander = await connect(server);
        const attacker = await connect(server);
        attacker.send({ type: 'join_game', gameId: uuid(), userId: uuid(), role: 'home', lineupData: 'x'.repeat(300 * 1024) });
        assert.equal((await attacker.closed).code, 1009);

        assert.equal(server.isRunning(), true, server.output());
        await bystander.sync();
        bystander.close();
    });

    test('a message flood closes only the sender', async () => {
        const bystander = await connect(server);
        const attacker = await connect(server);
        const roomsBefore = (await server.health()).rooms;
        for (let i = 0; i < 400; i++) {
            attacker.send({ type: 'join_game', gameId: uuid(), userId: uuid(), role: 'home' });
        }
        assert.equal((await attacker.closed).code, 1008);

        await bystander.sync();
        const { rooms } = await server.health();
        assert.ok(rooms - roomsBefore <= 1, `flood left ${rooms - roomsBefore} rooms behind`);
        bystander.close();
    });

    test('a normal game stays well under the message limit', async () => {
        const gameId = uuid();
        const home = await join(server, { gameId, userId: uuid(), role: 'home', lineupData: buildLineup() });
        const away = await join(server, { gameId, userId: uuid(), role: 'away', lineupData: buildLineup({ offset: 12 }) });
        await home.next('game_state');
        // A burst of clicks far faster than a person manages.
        for (let i = 0; i < 20; i++) home.action({ type: 'ROLL_STARTERS' });
        await home.sync();
        assert.notEqual(home.latestState().state.phase, 'sp_roll');
        home.close();
        away.close();
    });
});
