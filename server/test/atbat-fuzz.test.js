/**
 * Random-play regression net: whole games of random legal actions with
 * seeded dice, checked against the invariants in atbat-fuzz.js after every
 * action. A failure names the seed and the action; replay it with
 * playGame(seed) to debug.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playGame } from './atbat-fuzz.js';

const GAMES = 120;

/** What kind of thing an action is, e.g. 'GB_DECISION:dp', 'USE_ICON:RP', 'ROLL_PITCH:20'. */
function kindOf(action) {
    if (action.type === 'USE_ICON') return `USE_ICON:${action.icon}`;
    if (action.type === 'GB_DECISION') return `GB_DECISION:${action.choice}${action.goldGloveCardId ? '+G' : ''}`;
    if (action.type === 'EXTRA_BASE_THROW') return `EXTRA_BASE_THROW${action.goldGloveCardId ? '+G' : ''}`;
    if (action.type === 'ROLL_PITCH' && action.useIcon20) return 'ROLL_PITCH:20';
    return action.type;
}

test(`${GAMES} seeded random games hold every engine invariant`, () => {
    const seen = new Set();
    let walkOffs = 0;
    let extraInnings = 0;
    let actions = 0;

    for (let seed = 1; seed <= GAMES; seed++) {
        const { state, actions: n } = playGame(seed, { onAction: (_prev, action) => seen.add(kindOf(action)) });
        actions += n;
        if (state.inning > 9) extraInnings++;
        if (state.halfInning === 'bottom' && state.outs < 3) walkOffs++;
    }

    // The net is only worth something if the games reach the code it guards.
    const expected = [
        'ROLL_STARTERS', 'ROLL_PITCH', 'ROLL_PITCH:20', 'ROLL_SWING', 'SKIP_SUB', 'SKIP_ICONS',
        'USE_ICON:K', 'USE_ICON:HR', 'USE_ICON:V', 'USE_ICON:S', 'USE_ICON:SB', 'USE_ICON:RP',
        'GB_DECISION:dp', 'GB_DECISION:dp+G', 'GB_DECISION:force_home', 'GB_DECISION:hold', 'GB_DECISION:advance',
        'SEND_RUNNERS', 'HOLD_RUNNERS', 'EXTRA_BASE_THROW', 'EXTRA_BASE_THROW+G',
        'SAC_BUNT', 'SKIP_BUNT', 'INTENTIONAL_WALK', 'PITCHING_CHANGE',
        'STEAL', 'STEAL_SB_DECISION', 'STEAL_TRAILING_DECISION', 'STEAL_G_DECISION',
    ];
    const missing = expected.filter(kind => !seen.has(kind));
    assert.deepEqual(missing, [], 'these actions were never played');
    assert.ok(walkOffs > 0, 'no game ended on a walk-off');
    assert.ok(extraInnings > 0, 'no game went to extra innings');
    assert.ok(actions > GAMES * 150, 'games ended suspiciously early');
});

test('the same seed replays the same game', () => {
    const first = playGame(7);
    const second = playGame(7);
    assert.equal(first.actions, second.actions);
    assert.deepEqual(second.state, first.state);
});
