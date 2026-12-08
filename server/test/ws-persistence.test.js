/**
 * How the server reads and writes the games table, against an in-process
 * PostgREST stand-in. The row is the only copy of a game once its room is
 * gone, so the rule under test is: a saved game is restored exactly, and
 * nothing short of "the row has no play state" ever starts a new one.
 */

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { startServer, startFakeSupabase, connect, join, uuid, sleep, waitFor } from './ws-harness.js';
import { buildLineup } from './helpers.js';
import { playState, lateGameState, finishedGameState, gameRow, legalAction } from './ws-fixtures.js';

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
        assert.equal(fake.gameWrites(gameId).length, 0);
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
            const reply = await client.next('error');
            assert.match(reply.message, /could not load/i);
            assert.equal(reply.fatal, false, 'a database outage does not end the session');
            assert.equal(reply.retryable, true);
            assert.equal(client.peek('game_state').length, 0);
            client.close();
        }
        await sleep(50);
        assert.equal(fake.gameWrites(gameId).length, 0, 'the saved game must not be overwritten');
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

    test('after a retryable join failure the same socket can join again', async () => {
        const { gameId, homeId, awayId } = seedSavedGame();
        fake.intercept = ({ method }) => (method === 'GET' ? 'fail' : undefined);

        const home = await connect(server);
        home.send({ type: 'join_game', gameId, userId: homeId, role: 'home' });
        assert.equal((await home.next('error')).retryable, true);
        // Not seated: the opponent arriving now does not see home.
        const away = await connect(server);
        fake.intercept = null;
        away.send({ type: 'join_game', gameId, userId: awayId, role: 'away' });
        await away.next('joined');
        assert.equal((await away.next('game_state')).state.inning, 7);
        assert.equal((await away.next('player_left')).userId, homeId);

        // What the client does: join again on the socket it kept.
        home.send({ type: 'join_game', gameId, userId: homeId, role: 'home' });
        await home.next('joined');
        assert.equal((await home.next('game_state')).state.inning, 7);
        assert.equal((await away.next('player_joined')).userId, homeId);
        await home.sync();
        assert.equal(home.peek('error').length, 0);
        home.close();
        away.close();
    });

    test('a read the database refuses outright ends the session', async () => {
        // A 4xx (here an id PostgREST cannot parse) will fail the same way
        // however often it is asked, so joining again cannot help.
        const { gameId, homeId } = seedSavedGame();
        fake.intercept = ({ method }) => (method === 'GET' ? 'reject' : undefined);

        const client = await connect(server);
        client.send({ type: 'join_game', gameId, userId: homeId, role: 'home' });
        const reply = await client.next('error');
        assert.equal(reply.fatal, true);
        assert.ok(!reply.retryable);
        assert.equal(fake.reads('games').length, 1, 'not retried either');
        client.close();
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
        // Whoever gets there first restores the game; the other join finds
        // it in the room. A second snapshot, read by the slower join, could
        // land late and roll the room back.
        assert.equal(fake.reads('games').length, 1);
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

    test('a player returning alone gets the saved game and is told the opponent is away', async () => {
        const { gameId, homeId, awayId } = seedSavedGame();
        const home = await join(server, { gameId, userId: homeId, role: 'home' });
        assert.equal((await home.next('game_state')).state.inning, 7);
        assert.equal((await home.next('player_left')).userId, awayId);
        assert.equal(home.peek('waiting').length, 0);

        // Acting alone is still refused; the game waits for the opponent.
        home.action({ type: 'SKIP_SUB' });
        await home.sync();
        assert.equal(home.peek('game_state').length, 0);

        const away = await join(server, { gameId, userId: awayId, role: 'away' });
        assert.equal((await away.next('game_state')).state.inning, 7);
        assert.equal((await home.next('player_joined')).userId, awayId);
        assert.equal(fake.gameWrites(gameId).length, 0);
        home.close();
        away.close();
    });

    test('a finished game can be reopened by one player', async () => {
        const game = seedSavedGame();
        game.row.status = 'finished';
        game.row.winner_user_id = game.awayId;
        game.row.state = { ...game.row.state, isOver: true, winnerId: game.awayId };

        const away = await join(server, { gameId: game.gameId, userId: game.awayId, role: 'away' });
        const restored = await away.next('game_state');
        assert.equal(restored.state.isOver, true);
        assert.equal(restored.state.winnerId, game.awayId);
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

        // A late click on a finished game is refused, not treated as a fault.
        home.action({ type: 'ROLL_PITCH' });
        assert.match((await home.next('action_rejected')).message, /game is over/i);
        assert.equal(home.peek('error').length, 0);
        await sleep(50);
        assert.equal(fake.gameWrites(game.gameId).length, 0);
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
        const reply = await client.next('error');
        assert.equal(reply.message, 'Game not found');
        assert.equal(reply.fatal, true, 'no retry can find it');
        assert.equal((await server.health()).rooms, roomsBefore);
        client.close();
    });
});

describe('series games', () => {
    /**
     * A series whose creator is home throughout: games 1 and 2 finished,
     * game 3 created by a client with only the two lineups on its row.
     * The same home reliever pitched in both finished games.
     */
    function seedSeriesAtGame3(seriesFields) {
        const series = { id: uuid(), creatorId: uuid(), opponentId: uuid() };
        const game1 = finishedGameState(series.creatorId, series.opponentId, { spRoll: 6 });   // SP2 started
        series.relieverId = game1.homeTeam.bullpen.find(p => p.role === 'Reliever').cardId;
        const used = { spRoll: 6, homeRelieversUsed: [series.relieverId] };
        const players = { home_user_id: series.creatorId, away_user_id: series.opponentId, series_id: series.id };

        fake.tables.series.push({ id: series.id, home_user_id: series.creatorId, ...seriesFields(series) });
        fake.tables.games.push(
            gameRow({ id: uuid(), ...players, game_number: 1, status: 'finished', state: finishedGameState(series.creatorId, series.opponentId, used) }),
            gameRow({ id: uuid(), ...players, game_number: 2, status: 'finished', state: finishedGameState(series.creatorId, series.opponentId, used) }),
        );
        series.game3 = gameRow({
            id: uuid(), ...players, game_number: 3,
            state: { homeLineup: game1.homeLineup, awayLineup: game1.awayLineup },
        });
        fake.tables.games.push(series.game3);
        return series;
    }

    async function startGame3(series) {
        const home = await join(server, { gameId: series.game3.id, userId: series.creatorId, role: 'home' });
        const away = await join(server, { gameId: series.game3.id, userId: series.opponentId, role: 'away' });
        const state = (await away.next('game_state')).state;
        home.close();
        away.close();
        return state;
    }

    test('rotation and reliever fatigue come from the finished games when the series row was never synced', async () => {
        const series = seedSeriesAtGame3(() => ({ starter_offset: null, reliever_history: null }));
        const state = await startGame3(series);

        assert.notEqual(state.phase, 'sp_roll', 'a series game 2+ never rolls for starters');
        // SP2 started game 1, so game 3 is SP4's turn.
        assert.equal(state.homeTeam.pitcher.assignedPosition, 'Starter-4');
        assert.equal(state.awayTeam.pitcher.assignedPosition, 'Starter-4');
        const reliever = state.homeTeam.bullpen.find(p => p.cardId === series.relieverId);
        assert.equal(reliever.ipPenalty, 2, 'pitched in games 1 and 2');
    });

    test('a reliever history that is one game behind does not hide the latest appearance', async () => {
        // The clients write these columns after each game; here the sync
        // after game 2 never happened.
        const series = seedSeriesAtGame3(s => ({
            starter_offset: 2,
            reliever_history: { creator: { [s.relieverId]: [1] }, opponent: {} },
        }));
        const state = await startGame3(series);

        const reliever = state.homeTeam.bullpen.find(p => p.cardId === series.relieverId);
        assert.equal(reliever.ipPenalty, 2);
        assert.equal(state.homeTeam.pitcher.assignedPosition, 'Starter-4');
    });

    test('a player who drops while the game is being set up is reported to the one who stayed', async () => {
        const series = seedSeriesAtGame3(() => ({ starter_offset: 2, reliever_history: null }));
        const home = await join(server, { gameId: series.game3.id, userId: series.creatorId, role: 'home' });
        await home.next('waiting');

        // Away is seated, then disconnects while the series rows are loading.
        fake.intercept = async ({ method, table }) => { if (method === 'GET' && table === 'series') await sleep(250); };
        const away = await join(server, { gameId: series.game3.id, userId: series.opponentId, role: 'away' });
        away.close();

        await waitFor(() => home.peek('game_state').length > 0, 'the game to start');
        await home.sync();
        // The client clears its "opponent disconnected" flag on game_state,
        // so the notice that arrived before the state is not enough.
        const order = home.drain().map(m => m.type).filter(t => t === 'game_state' || t === 'player_left');
        assert.deepEqual(order.slice(-2), ['game_state', 'player_left']);
        home.close();
    });

    test('a failed series read does not start the game with a guessed rotation', async () => {
        const series = seedSeriesAtGame3(() => ({ starter_offset: 2, reliever_history: null }));
        fake.intercept = ({ method, table }) => (method === 'GET' && table === 'series' ? 'fail' : undefined);

        const home = await join(server, { gameId: series.game3.id, userId: series.creatorId, role: 'home' });
        const away = await connect(server);
        away.send({ type: 'join_game', gameId: series.game3.id, userId: series.opponentId, role: 'away' });
        const reply = await away.next('error');
        assert.match(reply.message, /could not load/i);
        assert.equal(reply.fatal, false);
        assert.equal(reply.retryable, true, 'the series read can work next time');
        await home.sync();
        assert.equal(home.peek('game_state').length, 0);
        assert.equal(fake.gameWrites(series.game3.id).length, 0);

        // Once the series can be read, the retried join starts the game with
        // the rotation the finished games give.
        fake.intercept = null;
        away.send({ type: 'join_game', gameId: series.game3.id, userId: series.opponentId, role: 'away' });
        const started = (await away.next('game_state')).state;
        assert.equal((await home.next('game_state')).state.homeTeam.pitcher.cardId, started.homeTeam.pitcher.cardId);
        assert.notEqual(started.phase, 'sp_roll', 'series game 3 takes its starter from the rotation');
        home.close();
        away.close();
    });
});

describe('acting with cards the sender does not hold', () => {
    /**
     * A saved game in the 7th (bench players may enter, RP may be used),
     * defence to act. `edit` may adjust the state before it is saved.
     */
    async function seventhInningDefence(edit = state => state) {
        const game = { gameId: uuid(), homeId: uuid(), awayId: uuid() };
        const base = playState(game.homeId, game.awayId, { inning: 7 });
        assert.equal(base.phase, 'defense_sub');
        let state = edit(base);
        fake.tables.games.push(gameRow({
            id: game.gameId, status: 'in_progress', home_user_id: game.homeId, away_user_id: game.awayId, state,
        }));
        game.home = await join(server, { gameId: game.gameId, userId: game.homeId, role: 'home' });
        game.away = await join(server, { gameId: game.gameId, userId: game.awayId, role: 'away' });
        await game.home.next('game_state');
        state = (await game.away.next('game_state')).state;   // top of the inning: home fields
        return { ...game, state };
    }

    test('the single-step defensive actions of older clients change nothing', async () => {
        // A defensive change is one DEFENSE_SETUP_COMMIT, which checks whose
        // players it names and where they may field. An older client's
        // single-step action must not be a way around those checks.
        const { home, away, state } = await seventhInningDefence();
        const batter = state.awayTeam.lineup[state.awayTeam.currentBatterIndex];
        home.action({ type: 'DEFENSIVE_SUB', position: batter.assignedPosition, benchCardId: state.awayTeam.bench[0].cardId });
        home.action({ type: 'DEFENSIVE_SUB', position: 'DH', benchCardId: state.homeTeam.bench[0].cardId });
        home.action({ type: 'POSITION_SWAP', slotA: '2B', slotB: 'SS' });
        await home.sync();
        await away.sync();
        assert.equal(away.peek('game_state').length, 0, 'no new state: neither lineup changed');
        assert.equal(home.peek('error').length, 0);
        home.close();
        away.close();
    });

    test('an action the engine refuses is answered to its sender alone and changes nothing', async () => {
        const { gameId, home, away, state } = await seventhInningDefence();
        const writesBefore = fake.gameWrites(gameId).length;
        const row = fake.tables.games.find(g => g.id === gameId);

        // The offence's bench player is not the defence's to field.
        const alignment = Object.fromEntries(state.homeTeam.lineup.map(p => [p.assignedPosition, p.cardId]));
        alignment.DH = state.awayTeam.bench[0].cardId;
        for (let i = 0; i < 5; i++) home.action({ type: 'DEFENSE_SETUP_COMMIT', alignment });
        // A bullpen card that does not exist: refused without a reason.
        home.action({ type: 'PITCHING_CHANGE', bullpenCardId: 'nobody' });
        await home.sync();
        await away.sync();

        const refusals = home.peek('action_rejected');
        assert.equal(refusals.length, 6);
        assert.match(refusals[0].message, /unknown card/);
        assert.equal(typeof refusals[5].message, 'string');
        assert.ok(refusals[5].message.length > 0, 'the sender is always told something');
        assert.equal(home.peek('error').length, 0);
        assert.equal(home.peek('game_state').length, 0);
        assert.equal(away.peek('game_state').length + away.peek('action_rejected').length, 0, 'the opponent hears nothing');

        // Nothing to save either: the log did not grow and no write went out.
        await sleep(100);
        assert.equal(fake.gameWrites(gameId).length, writesBefore);
        assert.deepEqual(row.state.gameLog, state.gameLog);

        // The game goes on from where it was.
        home.action({ type: 'SKIP_SUB' });
        const next = (await away.next('game_state')).state;
        assert.equal(next.gameLog.filter(line => /rejected/i.test(line)).length, 0);
        home.close();
        away.close();
    });

    test('the RP icon cannot be spent by a pitcher who lacks it, or under a made-up card id', async () => {
        const { home, away, state } = await seventhInningDefence();
        assert.deepEqual(state.homeTeam.pitcher.icons, [], 'the fixture starter has no RP icon');

        // Each made-up id would otherwise count as a fresh, unused icon and
        // add +3 control again.
        for (const cardId of [state.homeTeam.pitcher.cardId, 'made-up-1', 'made-up-2']) {
            home.action({ type: 'USE_ICON', cardId, icon: 'RP' });
        }
        await home.sync();
        await away.sync();
        assert.equal(away.peek('game_state').length, 0);
        assert.deepEqual(home.peek('action_rejected').map(m => m.message), ['', '', ''],
            'each one is answered, so the sender is not left waiting');
        home.close();
        away.close();
    });

    test('a pitcher who has the RP icon can still use it', async () => {
        const { home, away, state } = await seventhInningDefence(s => ({
            ...s,
            homeTeam: { ...s.homeTeam, pitcher: { ...s.homeTeam.pitcher, icons: ['RP'] } },
        }));
        home.action({ type: 'USE_ICON', cardId: state.homeTeam.pitcher.cardId, icon: 'RP' });
        const after = (await away.next('game_state')).state;
        assert.equal(after.controlModifier, 3);
        home.close();
        away.close();
    });

    /** The same game one step earlier: offence to act, its leadoff man on first. */
    const runnerOnFirst = (icons) => (s) => {
        const [runner, ...rest] = s.awayTeam.lineup;
        return {
            ...s,
            phase: 'pre_atbat',
            subPhaseStep: 'offense_first',
            bases: { first: runner.cardId, second: null, third: null },
            awayTeam: { ...s.awayTeam, currentBatterIndex: 1, lineup: [{ ...runner, icons }, ...rest] },
        };
    };

    test('the SB icon cannot be spent by a runner who lacks it', async () => {
        const { home, away, state } = await seventhInningDefence(runnerOnFirst([]));
        away.action({ type: 'USE_ICON', cardId: state.bases.first, icon: 'SB' });
        await away.sync();
        await home.sync();
        assert.equal(home.peek('game_state').length, 0, 'no free stolen base');
        home.close();
        away.close();
    });

    test('a runner who has the SB icon can still use it', async () => {
        const { home, away, state } = await seventhInningDefence(runnerOnFirst(['SB']));
        away.action({ type: 'USE_ICON', cardId: state.bases.first, icon: 'SB' });
        const after = (await home.next('game_state')).state;
        assert.equal(after.bases.second, state.bases.first);
        assert.equal(after.bases.first, null);
        home.close();
        away.close();
    });
});

describe('who may join', () => {
    test('a seat is only given to the user the games row names for it', async () => {
        const { gameId, homeId, awayId } = seedSavedGame();
        const refused = [
            { userId: uuid(), role: 'home' },     // a stranger
            { userId: awayId, role: 'home' },     // the opponent taking the other seat
            { userId: homeId, role: 'away' },
        ];
        for (const claim of refused) {
            const client = await connect(server);
            client.send({ type: 'join_game', gameId, ...claim });
            const reply = await client.next('error');
            assert.match(reply.message, /not a participant/i);
            assert.equal(reply.fatal, true);
            assert.equal(client.peek('joined').length, 0);
            assert.equal(client.peek('game_state').length, 0, 'no state for someone outside the game');
            client.close();
        }

        const home = await join(server, { gameId, userId: homeId, role: 'home' });
        assert.equal((await home.next('game_state')).state.inning, 7);
        home.close();
    });

    test('the check also holds once the room is in memory, without a database read', async () => {
        const { gameId, homeId, awayId } = seedSavedGame();
        const home = await join(server, { gameId, userId: homeId, role: 'home' });
        const away = await join(server, { gameId, userId: awayId, role: 'away' });
        await away.next('game_state');
        await home.sync();
        home.drain();
        away.drain();
        fake.requests.length = 0;

        const intruder = await connect(server);
        intruder.send({ type: 'join_game', gameId, userId: awayId, role: 'home' });
        assert.match((await intruder.next('error')).message, /not a participant/i);
        assert.equal(fake.requests.length, 0);

        // Nobody was displaced or notified.
        await home.sync();
        await away.sync();
        assert.equal(home.peek('error').length + away.peek('error').length, 0);
        assert.equal(home.peek('player_joined').length + away.peek('player_joined').length, 0);
        intruder.close();
        home.close();
        away.close();
    });
});

/** A new game with both players seated; resolves once its first state is out. */
async function startNewGame(onServer = server) {
    const game = { gameId: uuid(), homeId: uuid(), awayId: uuid() };
    game.row = gameRow({ id: game.gameId, home_user_id: game.homeId, away_user_id: game.awayId });
    fake.tables.games.push(game.row);
    game.home = await join(onServer, { gameId: game.gameId, userId: game.homeId, role: 'home', lineupData: homeLineup() });
    game.away = await join(onServer, { gameId: game.gameId, userId: game.awayId, role: 'away', lineupData: awayLineup() });
    await game.home.next('game_state');
    await game.away.next('game_state');
    return game;
}

describe('saving', () => {
    test('a slow write cannot land after, and overwrite, a newer state', async () => {
        // Hold back the very first save (the freshly initialised game) while
        // two more actions are played and saved.
        let heldBack = false;
        fake.intercept = async ({ method }) => {
            if (method === 'PATCH' && !heldBack) { heldBack = true; await sleep(300); }
        };
        const { gameId, home, away, row } = await startNewGame();

        home.action({ type: 'ROLL_STARTERS' });
        let latest = await away.next('game_state');
        await home.next('game_state');
        const actor = latest.turn === 'home' ? home : away;
        actor.action(legalAction(latest.state));
        latest = await away.next('game_state');

        await waitFor(() => isDeepStrictEqual(row.state, latest.state), 'the row to hold the latest state');
        await sleep(400);   // anything still in flight has landed by now
        assert.deepEqual(row.state, latest.state);

        const logLengths = fake.gameWrites(gameId).map(w => w.body.state.gameLog.length);
        assert.deepEqual(logLengths, [...logLengths].sort((a, b) => a - b), 'writes went out oldest first');
        home.close();
        away.close();
    });

    test('a failed write is retried', async () => {
        let failures = 1;
        fake.intercept = ({ method }) => (method === 'PATCH' && failures-- > 0 ? 'fail' : undefined);
        const { gameId, home, away, row } = await startNewGame();

        await waitFor(() => row.status === 'in_progress', 'the retried save to land', 3000);
        assert.equal(row.state.phase, 'sp_roll');
        assert.equal(fake.gameWrites(gameId).length, 2);
        home.close();
        away.close();
    });

    test('the last save of a game marks the row finished, with its winner', async () => {
        const gameId = uuid();
        const homeId = uuid();
        const awayId = uuid();
        const row = gameRow({
            id: gameId, status: 'in_progress', home_user_id: homeId, away_user_id: awayId,
            state: lateGameState(homeId, awayId),
        });
        fake.tables.games.push(row);
        const clients = {
            home: await join(server, { gameId, userId: homeId, role: 'home' }),
            away: await join(server, { gameId, userId: awayId, role: 'away' }),
        };
        let latest = await clients.away.next('game_state');
        await clients.home.next('game_state');

        for (let step = 0; !latest.state.isOver; step++) {
            assert.ok(step < 500, 'the game should have ended by now');
            clients[latest.turn].action(legalAction(latest.state));
            latest = await clients.away.next('game_state');
        }

        await waitFor(() => row.status === 'finished', 'the final save');
        assert.equal(row.winner_user_id, latest.state.winnerId);
        assert.ok([homeId, awayId].includes(row.winner_user_id));
        assert.equal(row.state.isOver, true);
        clients.home.close();
        clients.away.close();
    });
});

describe('shutdown', () => {
    test('SIGTERM lets the pending save finish, then closes the sockets and exits cleanly', async () => {
        const ownServer = await startServer(fake.env);
        try {
            const { home, away, row } = await startNewGame(ownServer);
            await waitFor(() => row.status === 'in_progress', 'the first save');

            fake.intercept = async ({ method }) => { if (method === 'PATCH') await sleep(300); };
            home.action({ type: 'ROLL_STARTERS' });
            const latest = await away.next('game_state');

            ownServer.child.kill('SIGTERM');
            const { code, signal } = await ownServer.exited;
            assert.deepEqual({ code, signal }, { code: 0, signal: null }, ownServer.output());
            assert.deepEqual(row.state, latest.state, 'the save in flight must land before exit');
            assert.equal((await home.closed).code, 1001);
            assert.equal((await away.closed).code, 1001);
        } finally {
            await ownServer.stop();
        }
    });
});
