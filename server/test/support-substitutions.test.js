/**
 * Substitutions: pinch hitters, pinch runners, pitching changes, and who may
 * substitute whom.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, battingTeam, fieldingTeam, currentBatter, whoseTurn } from './helpers.js';
import { plainGame, withRunners, playOutcome } from './atbat-fixtures.js';
import { atPreAtBat, atDefenseSub, late } from './support-fixtures.js';

const onBase = (state) => [state.bases.first, state.bases.second, state.bases.third].filter(Boolean);

/** Every runner must be a player in the batting lineup. */
function assertNoGhostRunners(state) {
    const ids = new Set(battingTeam(state).lineup.map(p => p.cardId));
    for (const id of onBase(state)) assert.ok(ids.has(id), `runner ${id} is not in the lineup`);
}

/** A reliever from the fielding team's bullpen. */
const relieverOf = (state) => fieldingTeam(state).bullpen.find(p => p.role === 'Reliever');

// ---------------------------------------------------------------------------
// Pinch hitters
// ---------------------------------------------------------------------------

test('a pinch hitter takes the batter\'s spot in the order and his position', () => {
    const scene = atPreAtBat(late(plainGame()));
    const out = currentBatter(scene);
    const sub = battingTeam(scene).bench[0];
    const after = act(scene, { type: 'PINCH_HIT', benchCardId: sub.cardId, lineupIndex: 0 });

    const team = battingTeam(after);
    assert.equal(team.lineup[0].cardId, sub.cardId);
    assert.equal(team.lineup[0].assignedPosition, out.assignedPosition);
    assert.ok(!team.bench.some(p => p.cardId === sub.cardId));
    assert.ok(team.usedPlayers.includes(out.cardId));
    assert.equal(team.archivedPlayers[out.cardId].name, out.name);
    assert.equal(team.fieldingAt[out.assignedPosition], sub.cardId);
    assert.equal(after.phase, 'pre_atbat', 'another bench player is still available');
});

test('a pinch hitter without a lineupIndex bats for the current batter', () => {
    let scene = atPreAtBat(late(plainGame()));
    scene = { ...scene, awayTeam: { ...scene.awayTeam, currentBatterIndex: 4 } };
    const sub = battingTeam(scene).bench[0];
    const after = act(scene, { type: 'PINCH_HIT', benchCardId: sub.cardId });
    assert.equal(battingTeam(after).lineup[4].cardId, sub.cardId);
});

test('a pinch hit with a lineupIndex that is not a lineup spot is refused', () => {
    const scene = atPreAtBat(late(plainGame()));
    const sub = battingTeam(scene).bench[0];
    for (const lineupIndex of [42, 9, -1, 1.5, '3', {}, NaN]) {
        const after = act(scene, { type: 'PINCH_HIT', benchCardId: sub.cardId, lineupIndex });
        assert.equal(after, scene, `lineupIndex ${JSON.stringify(lineupIndex)}`);
    }
});

test('pinch-hitting for a player who is on base puts the substitute on that base', () => {
    const scene = atPreAtBat(late(withRunners(plainGame(), { first: 5 })));
    const runner = battingTeam(scene).lineup[5];
    const sub = battingTeam(scene).bench[0];
    const after = act(scene, { type: 'PINCH_HIT', benchCardId: sub.cardId, lineupIndex: 5 });

    assert.equal(after.bases.first, sub.cardId, 'the substitute takes over the base');
    assert.equal(battingTeam(after).lineup[5].cardId, sub.cardId);
    assert.ok(battingTeam(after).usedPlayers.includes(runner.cardId));
    assertNoGhostRunners(after);
});

test('a backup cannot pinch-hit before the 7th', () => {
    const scene = atPreAtBat(plainGame());
    const sub = battingTeam(scene).bench[0];
    const after = act(scene, { type: 'PINCH_HIT', benchCardId: sub.cardId, lineupIndex: 0 });
    assert.equal(battingTeam(after).lineup[0].cardId, currentBatter(scene).cardId);
    assert.match(after.gameLog.at(-1), /Backup players cannot enter/);
});

// ---------------------------------------------------------------------------
// Pinch runners
// ---------------------------------------------------------------------------

test('a pinch runner takes the base, the lineup spot and the position', () => {
    const scene = atPreAtBat(late(withRunners(plainGame(), { second: 6 })));
    const runner = battingTeam(scene).lineup[6];
    const sub = battingTeam(scene).bench[1];
    const after = act(scene, { type: 'PINCH_RUN', base: 'second', benchCardId: sub.cardId });

    assert.equal(after.bases.second, sub.cardId);
    assert.equal(battingTeam(after).lineup[6].cardId, sub.cardId);
    assert.equal(battingTeam(after).lineup[6].assignedPosition, runner.assignedPosition);
    assert.ok(battingTeam(after).usedPlayers.includes(runner.cardId));
    assertNoGhostRunners(after);
});

test('a pinch run is refused for an empty base, an unknown base or an unknown bench card', () => {
    const scene = atPreAtBat(late(withRunners(plainGame(), { second: 6 })));
    const sub = battingTeam(scene).bench[0];
    const unchanged = (action) => {
        const after = act(scene, action);
        assert.deepEqual(after.bases, scene.bases);
        assert.deepEqual(battingTeam(after).lineup, battingTeam(scene).lineup);
        assert.deepEqual(battingTeam(after).bench, battingTeam(scene).bench);
    };
    unchanged({ type: 'PINCH_RUN', base: 'first', benchCardId: sub.cardId });
    unchanged({ type: 'PINCH_RUN', base: 'home', benchCardId: sub.cardId });
    unchanged({ type: 'PINCH_RUN', base: 'second', benchCardId: 'nobody' });
});
