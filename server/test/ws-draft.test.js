/**
 * Draft-mode games over the WebSocket: ready-up, picks, the set-lineup step
 * and the handoff to play. Draft mode is detected from the games row, so
 * these run against the PostgREST stand-in.
 */

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, startFakeSupabase, join, uuid, sleep, waitFor } from './ws-harness.js';
import { gameRow, settingLineupState, completedDraft } from './ws-fixtures.js';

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

/** A draft-mode games row in the fake database. */
function seedDraftGame(fields = {}) {
    const game = { gameId: uuid(), homeId: uuid(), awayId: uuid() };
    game.row = gameRow({
        id: game.gameId,
        mode: 'draft',
        home_user_id: game.homeId,
        away_user_id: game.awayId,
        ...fields,
    });
    fake.tables.games.push(game.row);
    return game;
}

/** Both players seated in a game that is at the set-lineup step. */
async function atSetLineup() {
    const game = seedDraftGame({ status: 'setting_lineup', state: settingLineupState() });
    game.home = await join(server, { gameId: game.gameId, userId: game.homeId, role: 'home' });
    game.away = await join(server, { gameId: game.gameId, userId: game.awayId, role: 'away' });
    game.homeView = (await game.home.next('draft_complete')).state;
    game.awayView = (await game.away.next('draft_complete')).state;
    return game;
}

/** What DraftPage does: ready up as soon as the server says it is waiting. */
async function joinAndReady(game, role) {
    const client = await join(server, { gameId: game.gameId, userId: game[`${role}Id`], role });
    await client.next('draft_waiting');
    client.action({ type: 'READY_FOR_DRAFT' });
    return client;
}

describe('readying up', () => {
    test('the first player in can ready up before the opponent has connected', async () => {
        const game = seedDraftGame({ status: 'lineup_select' });
        const home = await joinAndReady(game, 'home');
        await home.sync();
        assert.equal(home.peek('error').length, 0, 'readying up alone is not an error');
        assert.equal(home.peek('draft_state').length, 0, 'but the draft waits for both players');

        const away = await joinAndReady(game, 'away');
        const started = await home.next('draft_state');
        assert.equal(started.state.pickIndex, 0);
        assert.equal(started.turn, 'home');
        assert.equal((await away.next('draft_state')).turn, 'home');
        home.close();
        away.close();
    });

    test('a player waiting before the draft is told when the opponent connects', async () => {
        const game = seedDraftGame({ status: 'lineup_select' });
        const home = await join(server, { gameId: game.gameId, userId: game.homeId, role: 'home' });
        assert.equal((await home.next('draft_waiting')).players, 1);

        // The opponent connects and has not readied up yet.
        const away = await join(server, { gameId: game.gameId, userId: game.awayId, role: 'away' });
        assert.equal((await away.next('draft_waiting')).players, 2);
        assert.equal((await home.next('player_joined')).userId, game.awayId);
        await away.sync();
        assert.equal(away.peek('player_joined').length, 0, 'nobody is told about their own arrival');
        home.close();
        away.close();
    });

    test('the draft does not start while a player who readied up is away', async () => {
        const game = seedDraftGame({ status: 'lineup_select' });
        const home = await joinAndReady(game, 'home');
        // Keep home's flag: the room stays alive because away is in it.
        const away = await join(server, { gameId: game.gameId, userId: game.awayId, role: 'away' });
        await away.next('draft_waiting');
        home.close();
        await away.next('player_left');

        away.action({ type: 'READY_FOR_DRAFT' });
        await away.sync();
        assert.equal(away.peek('draft_state').length, 0);

        const homeAgain = await joinAndReady(game, 'home');
        assert.equal((await homeAgain.next('draft_state')).state.pickIndex, 0);
        assert.equal((await away.next('draft_state')).state.pickIndex, 0);
        homeAgain.close();
        away.close();
    });
});

describe('draft picks', () => {
    /** Both players seated in a draft that has just started. */
    async function startedDraft() {
        const game = seedDraftGame({ status: 'lineup_select' });
        game.home = await joinAndReady(game, 'home');
        game.away = await joinAndReady(game, 'away');
        await game.home.next('draft_state');
        await game.away.next('draft_state');
        return game;
    }
    // The fixture's opening pick is legal for home on an empty board.
    const openingPick = () => {
        const { cardId, bucket } = completedDraft().picks[0];
        return { type: 'DRAFT_PICK', cardId, bucket };
    };

    test('a pick is applied, broadcast and saved', async () => {
        const { home, away, row } = await startedDraft();
        home.action(openingPick());
        const next = await away.next('draft_state');
        assert.equal(next.state.pickIndex, 1);
        assert.equal(next.state.picks[0].cardId, openingPick().cardId);
        await waitFor(() => row.status === 'drafting' && row.state.pickIndex === 1, 'the pick to be saved');
        home.close();
        away.close();
    });

    test('a pick out of turn, or the same pick twice, is refused without an error', async () => {
        const { home, away } = await startedDraft();
        away.action(openingPick());
        assert.match((await away.next('action_rejected')).message, /not your pick/i);

        // Double click on the confirm button.
        home.action(openingPick());
        home.action(openingPick());
        await home.next('action_rejected');
        await away.sync();
        assert.equal(home.latestOf('draft_state').state.pickIndex, 1, 'the pick counted once');
        assert.equal(home.peek('error').length + away.peek('error').length, 0);
        home.close();
        away.close();
    });

    test('readying up again once the draft has started is answered with an empty refusal', async () => {
        const { home, away } = await startedDraft();
        home.action({ type: 'READY_FOR_DRAFT' });
        assert.equal((await home.next('action_rejected')).message, '', 'a duplicate has nothing to show');
        await home.sync();
        await away.sync();
        assert.equal(home.peek('error').length, 0);
        assert.equal(home.peek('draft_state').length + away.peek('draft_state').length, 0, 'the draft did not move');
        home.close();
        away.close();
    });

    test('picks pause while the opponent is away, without an error', async () => {
        const { home, away } = await startedDraft();
        away.close();
        await home.next('player_left');
        home.action(openingPick());
        assert.match((await home.next('action_rejected')).message, /paused/i);
        await home.sync();
        assert.equal(home.peek('error').length, 0);
        assert.equal(home.peek('draft_state').length, 0);
        home.close();
    });
});

/** The lineup with two slots' positions (and batting orders) exchanged. */
function swapSlots(lineup, positionA, positionB) {
    const a = lineup.slots.find(s => s.assignedPosition === positionA);
    const b = lineup.slots.find(s => s.assignedPosition === positionB);
    return {
        ...lineup,
        slots: lineup.slots.map((s) => {
            if (s === a) return { ...s, assignedPosition: b.assignedPosition, battingOrder: b.battingOrder, isBackup: b.isBackup };
            if (s === b) return { ...s, assignedPosition: a.assignedPosition, battingOrder: a.battingOrder, isBackup: a.isBackup };
            return s;
        }),
    };
}
const cardAt = (lineup, position) => lineup.slots.find(s => s.assignedPosition === position).card.id;

describe('setting lineups after the draft', () => {
    test('a submitted lineup is not shown to the opponent', async () => {
        const game = await atSetLineup();
        // Rotation order is the hidden information: the starting-pitcher
        // roll picks the same rotation slot for both teams.
        const mine = swapSlots(game.homeView.homeLineup, 'Starter-1', 'Starter-2');
        game.home.action({ type: 'SUBMIT_LINEUP', lineup: mine });

        const homeUpdate = await game.home.next('set_lineup_update');
        assert.equal(homeUpdate.state.homeSubmitted, true);
        assert.equal(cardAt(homeUpdate.state.homeLineup, 'Starter-1'), cardAt(mine, 'Starter-1'));

        const awayUpdate = await game.away.next('set_lineup_update');
        assert.equal(awayUpdate.state.homeSubmitted, true);
        assert.equal(awayUpdate.state.awaySubmitted, false);
        assert.equal('homeLineup' in awayUpdate.state, false, "the opponent's submission stays private");
        assert.ok(awayUpdate.state.awayLineup.slots.length === 20, 'their own lineup is still there');

        // The same holds when the opponent reconnects.
        game.away.close();
        const awayAgain = await join(server, { gameId: game.gameId, userId: game.awayId, role: 'away' });
        const rejoined = (await awayAgain.next('draft_complete')).state;
        assert.equal(rejoined.homeSubmitted, true);
        assert.equal('homeLineup' in rejoined, false);
        awayAgain.close();
        game.home.close();
    });

    test('a lineup cannot be submitted a second time', async () => {
        const game = await atSetLineup();
        const first = game.homeView.homeLineup;
        game.home.action({ type: 'SUBMIT_LINEUP', lineup: first });
        await game.home.next('set_lineup_update');

        game.home.action({ type: 'SUBMIT_LINEUP', lineup: swapSlots(first, 'Starter-1', 'Starter-2') });
        assert.match((await game.home.next('action_rejected')).message, /already submitted/i);
        await game.away.sync();
        assert.equal(game.home.peek('error').length, 0, 'a double-clicked submit is not an error');

        // Play starts from the first submission.
        game.away.action({ type: 'SUBMIT_LINEUP', lineup: game.awayView.awayLineup });
        const started = (await game.away.next('game_state')).state;
        assert.equal(cardAt(started.homeLineup, 'Starter-1'), cardAt(first, 'Starter-1'));
        game.home.close();
        game.away.close();
    });

    test('card stats come from the server, whatever the submission claims', async () => {
        const game = await atSetLineup();
        const honest = game.homeView.homeLineup;
        const leadoff = honest.slots.find(s => s.battingOrder === 1);
        const doctored = {
            ...honest,
            slots: honest.slots.map(s => (s !== leadoff ? s : {
                ...s,
                card: { ...s.card, onBase: 20, speed: 30, icons: ['V', 'S', 'HR'], chart: { ...s.card.chart, SO: null, GB: null, FB: null, HR: '1+' } },
            })),
        };
        game.home.action({ type: 'SUBMIT_LINEUP', lineup: doctored });
        game.away.action({ type: 'SUBMIT_LINEUP', lineup: game.awayView.awayLineup });

        const started = (await game.home.next('game_state')).state;
        const batter = started.homeTeam.lineup.find(p => p.cardId === leadoff.card.id);
        assert.equal(batter.onBase, leadoff.card.onBase);
        assert.equal(batter.speed, leadoff.card.speed);
        assert.deepEqual(batter.icons, leadoff.card.icons);
        assert.deepEqual(batter.chart, leadoff.card.chart);
        game.home.close();
        game.away.close();
    });

    test("the game's cards keep the image paths the web client shows them at", async () => {
        const game = await atSetLineup();
        // The web client serves card images under its deployment base and
        // writes paths with forward slashes; the pool's raw paths have
        // neither. A path pointing anywhere else is not kept.
        const webPath = (card) => `/ShowdownSim/${card.imagePath.replace(/\\/g, '/')}`;
        const fromClient = game.homeView.homeLineup;
        const [first, second] = fromClient.slots;
        const submitted = {
            ...fromClient,
            slots: fromClient.slots.map(s => ({
                ...s,
                card: { ...s.card, imagePath: s === second ? 'https://example.invalid/pixel.gif' : webPath(s.card) },
            })),
        };
        game.home.action({ type: 'SUBMIT_LINEUP', lineup: submitted });
        game.away.action({ type: 'SUBMIT_LINEUP', lineup: game.awayView.awayLineup });

        const started = (await game.home.next('game_state')).state;
        const pathOf = (id) => started.homeLineup.slots.find(s => s.card.id === id).card.imagePath;
        assert.equal(pathOf(first.card.id), webPath(first.card));
        assert.equal(pathOf(second.card.id), second.card.imagePath.replace(/\\/g, '/'));
        const players = [...started.homeTeam.lineup, ...started.homeTeam.bench, ...started.homeTeam.bullpen, started.homeTeam.pitcher];
        assert.equal(players.find(p => p.cardId === first.card.id).imagePath, webPath(first.card));
        game.home.close();
        game.away.close();
    });

    test('a bench pick cannot be submitted as a starter', async () => {
        const game = await atSetLineup();
        // Bench hitters are drafted at a fifth of their cost; the set-lineup
        // screen keeps them on the bench.
        const promoted = swapSlots(game.homeView.homeLineup, 'DH', 'bench');
        game.home.action({ type: 'SUBMIT_LINEUP', lineup: promoted });
        // A refusal, not an error: the clients treat `error` as the end of
        // the connection, and this player only has to fix the lineup.
        assert.match((await game.home.next('action_rejected')).message, /drafted (to the bench|as a starter)/);
        await game.away.sync();
        assert.equal(game.home.peek('error').length, 0);
        assert.equal(game.away.peek('set_lineup_update').length, 0);

        // The seat is still open for a legal lineup.
        game.home.action({ type: 'SUBMIT_LINEUP', lineup: game.homeView.homeLineup });
        assert.equal((await game.home.next('set_lineup_update')).state.homeSubmitted, true);
        game.home.close();
        game.away.close();
    });

    test('the game starts once, with the row saved as in progress', async () => {
        const game = await atSetLineup();
        game.home.action({ type: 'SUBMIT_LINEUP', lineup: game.homeView.homeLineup });
        // Double-clicked submit from the second player.
        game.away.action({ type: 'SUBMIT_LINEUP', lineup: game.awayView.awayLineup });
        game.away.action({ type: 'SUBMIT_LINEUP', lineup: game.awayView.awayLineup });

        const started = await game.home.next('game_state');
        assert.equal(started.state.phase, 'sp_roll');
        assert.equal(started.state.homeTeam.userId, game.homeId);
        assert.equal(started.state.awayTeam.userId, game.awayId);
        await game.away.sync();
        await game.home.sync();
        assert.equal(game.home.peek('game_state').length, 0, 'one start, one broadcast');
        assert.equal(game.home.peek('error').length + game.away.peek('error').length, 0);

        await waitFor(() => game.row.status === 'in_progress', 'the play state to be saved');
        assert.equal(game.row.state.phase, 'sp_roll');
        game.home.close();
        game.away.close();
    });
});

describe('joining a draft-mode game', () => {
    test('before the draft, a joiner is told to ready up', async () => {
        const { gameId, homeId } = seedDraftGame();
        const home = await join(server, { gameId, userId: homeId, role: 'home' });
        const waiting = await home.next('draft_waiting');
        assert.deepEqual(waiting.ready, { home: false, away: false });
        home.close();
    });

    test('a draft in progress is resumed from the row', async () => {
        const draft = completedDraft();
        // Rewind to after pick 10.
        const partial = { ...draft, pickIndex: 10, picks: draft.picks.slice(0, 10) };
        const { gameId, awayId } = seedDraftGame({ status: 'drafting', state: partial });
        const away = await join(server, { gameId, userId: awayId, role: 'away' });
        const resumed = await away.next('draft_state');
        assert.equal(resumed.state.pickIndex, 10);
        assert.equal(resumed.turn, partial.pickOrder[10]);
        away.close();
    });

    test('a rejoin right after play starts gets the game, even while the row still says setting_lineup', async () => {
        const game = await atSetLineup();
        // Hold every write back: the row keeps status 'setting_lineup' while
        // both clients move to the game page and join again.
        fake.intercept = async ({ method }) => { if (method === 'PATCH') await sleep(400); };

        game.home.action({ type: 'SUBMIT_LINEUP', lineup: game.homeView.homeLineup });
        game.away.action({ type: 'SUBMIT_LINEUP', lineup: game.awayView.awayLineup });
        assert.equal((await game.home.next('game_state')).state.phase, 'sp_roll');
        assert.equal(game.row.status, 'setting_lineup');

        const gamePage = await join(server, { gameId: game.gameId, userId: game.homeId, role: 'home' });
        assert.equal((await gamePage.next('game_state')).state.phase, 'sp_roll');
        assert.equal(gamePage.peek('draft_waiting').length, 0);
        gamePage.close();
        game.home.close();
        game.away.close();
    });
});
