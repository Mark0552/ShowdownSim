/**
 * Draft-mode games over the WebSocket: ready-up, picks, the set-lineup step
 * and the handoff to play. Draft mode is detected from the games row, so
 * these run against the PostgREST stand-in.
 */

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, startFakeSupabase, join, uuid, sleep } from './ws-harness.js';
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
