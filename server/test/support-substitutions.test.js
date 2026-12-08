/**
 * Substitutions: pinch hitters, pinch runners, pitching changes, and who may
 * substitute whom.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, refusalOf, battingTeam, fieldingTeam, currentBatter, whoseTurn } from './helpers.js';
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

test('the matchup is logged again only when the pinch hitter is the batter', () => {
    const scene = { ...atPreAtBat(late(plainGame())), matchupLogged: true };
    const [first, second] = battingTeam(scene).bench;
    const pitcher = fieldingTeam(scene).pitcher;

    const forBatter = act(scene, { type: 'PINCH_HIT', benchCardId: first.cardId, lineupIndex: 0 });
    assert.deepEqual(forBatter.gameLog.slice(scene.gameLog.length),
        [`${first.name} pinch-hits for ${currentBatter(scene).name}`, `${first.name} vs ${pitcher.name}`]);

    const downTheOrder = act(scene, { type: 'PINCH_HIT', benchCardId: second.cardId, lineupIndex: 6 });
    assert.deepEqual(downTheOrder.gameLog.slice(scene.gameLog.length),
        [`${second.name} pinch-hits for ${battingTeam(scene).lineup[6].name}`]);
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
    const action = { type: 'PINCH_HIT', benchCardId: sub.cardId, lineupIndex: 0 };
    assert.equal(act(scene, action), scene);
    assert.match(refusalOf(scene, action), /Backup players cannot enter/);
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
    const refused = (action) => {
        assert.equal(act(scene, action), scene);
        return refusalOf(scene, action);
    };
    assert.match(refused({ type: 'PINCH_RUN', base: 'first', benchCardId: sub.cardId }), /No runner on first/);
    assert.equal(refused({ type: 'PINCH_RUN', base: 'home', benchCardId: sub.cardId }), '');
    assert.match(refused({ type: 'PINCH_RUN', base: 'second', benchCardId: 'nobody' }), /not on bench/);
});

// ---------------------------------------------------------------------------
// No skip-only menu after a substitution
// ---------------------------------------------------------------------------

test('after the last bench player pinch-runs with nothing left to do, the defense is up', () => {
    // Runner on 3rd cannot steal; the only bench player is the pinch runner.
    let scene = atPreAtBat(late(withRunners(plainGame(), { third: 6 })));
    const sub = battingTeam(scene).bench[0];
    scene = { ...scene, awayTeam: { ...scene.awayTeam, bench: [sub] } };
    const after = act(scene, { type: 'PINCH_RUN', base: 'third', benchCardId: sub.cardId });

    assert.equal(after.bases.third, sub.cardId);
    assert.equal(after.phase, 'defense_sub', 'the offense has no option left, so it is not asked');
    assert.equal(whoseTurn(after), 'home');
});

test('after a pinch runner comes in with a steal available, the offense keeps its menu', () => {
    let scene = atPreAtBat(late(withRunners(plainGame(), { first: 6 })));
    const sub = battingTeam(scene).bench[0];
    scene = { ...scene, awayTeam: { ...scene.awayTeam, bench: [sub] } };
    const after = act(scene, { type: 'PINCH_RUN', base: 'first', benchCardId: sub.cardId });
    assert.equal(after.phase, 'pre_atbat');
    assert.equal(whoseTurn(after), 'away');
});

test('a pitching change with nothing for the offense to do goes back to the defense', () => {
    // Empty bases and (before the 7th) no eligible bench: nothing but NO ACTION.
    const scene = atDefenseSub({ ...plainGame(), inning: 5 });
    const reliever = relieverOf(scene);
    const after = act(scene, { type: 'PITCHING_CHANGE', bullpenCardId: reliever.cardId });

    assert.equal(fieldingTeam(after).pitcher.cardId, reliever.cardId);
    assert.equal(after.phase, 'defense_sub');
    assert.equal(whoseTurn(after), 'home');
});

test('a pitching change gives the offense its menu back when it has an option', () => {
    const scene = atDefenseSub(late(plainGame()));
    const reliever = relieverOf(scene);
    const after = act(scene, { type: 'PITCHING_CHANGE', bullpenCardId: reliever.cardId });
    assert.equal(after.phase, 'pre_atbat', 'a pinch hitter is available against the new pitcher');
    assert.equal(whoseTurn(after), 'away');
    assert.equal(after.controlModifier, 0);
});

test('declining in pre_atbat passes the turn to the defense whatever sub-step the state names', () => {
    // subPhaseStep is a label, not a switch. A game saved by an earlier
    // server version can come back with one this version never writes
    // ('offense_re', after a pitching change), or with none.
    for (const subPhaseStep of ['offense_first', 'offense_re', null, undefined]) {
        const scene = { ...atPreAtBat(late(plainGame())), subPhaseStep };
        const after = act(scene, { type: 'SKIP_SUB' });
        assert.equal(after.phase, 'defense_sub', `subPhaseStep ${subPhaseStep}`);
        assert.equal(whoseTurn(after), 'home');
    }
});

test('a pitching change clears the departing pitcher\'s RP bonus', () => {
    let scene = atDefenseSub(late(plainGame()));
    const starter = fieldingTeam(scene).pitcher;
    scene = { ...scene, controlModifier: 3, rpActivePitcherId: starter.cardId };
    const after = act(scene, { type: 'PITCHING_CHANGE', bullpenCardId: relieverOf(scene).cardId });
    assert.equal(after.controlModifier, 0);
    assert.equal(after.rpActivePitcherId, null);
});

test('a starter cannot be relieved before the 5th unless he has allowed 10 runs', () => {
    const scene = atDefenseSub({ ...plainGame(), inning: 4 });
    const reliever = relieverOf(scene);
    const change = { type: 'PITCHING_CHANGE', bullpenCardId: reliever.cardId };
    assert.equal(act(scene, change), scene, 'the starter stays in');
    assert.match(refusalOf(scene, change), /before inning 5/);

    const blowout = { ...scene, score: { home: 0, away: 10 } };
    const allowed = act(blowout, change);
    assert.equal(fieldingTeam(allowed).pitcher.cardId, reliever.cardId);
});

test('another starter cannot be brought in from the bullpen', () => {
    const scene = atDefenseSub(late(plainGame()));
    const spare = fieldingTeam(scene).bullpen.find(p => p.role === 'Starter');
    const change = { type: 'PITCHING_CHANGE', bullpenCardId: spare.cardId };
    assert.equal(act(scene, change), scene);
    assert.match(refusalOf(scene, change), /relievers or closers/);
});

test('a reliever is stamped with the inning and the lead he came in with', () => {
    assert.equal(plainGame().homeTeam.pitcherEntryLead, 0, 'a starter comes in level');

    // Top of the 8th, home in the field and ahead 5-3.
    const ahead = atDefenseSub({ ...plainGame(), inning: 8, score: { home: 5, away: 3 } });
    const inWithLead = act(ahead, { type: 'PITCHING_CHANGE', bullpenCardId: relieverOf(ahead).cardId });
    assert.equal(inWithLead.homeTeam.pitcherEntryInning, 8);
    assert.equal(inWithLead.homeTeam.pitcherEntryLead, 2);
    assert.equal(inWithLead.awayTeam.pitcherEntryLead, 0, 'the other team\'s pitcher is untouched');

    // Bottom of the 8th, away in the field and behind 3-5.
    const behind = atDefenseSub({ ...plainGame(), inning: 8, halfInning: 'bottom', score: { home: 5, away: 3 } });
    const inBehind = act(behind, { type: 'PITCHING_CHANGE', bullpenCardId: relieverOf(behind).cardId });
    assert.equal(inBehind.awayTeam.pitcherEntryLead, -2);
});

// ---------------------------------------------------------------------------
// A pinch runner and the pitcher responsible for him
// ---------------------------------------------------------------------------

test('a pinch runner is the responsibility of the pitcher who put the original runner on', () => {
    // The starter walks the leadoff man; a reliever comes in; a pinch runner
    // replaces the man on 1st and scores on a triple.
    let state = playOutcome(atDefenseSub(late(plainGame())), 'W');
    const starter = fieldingTeam(state).pitcher;
    const walked = state.bases.first;
    assert.equal(state.runnerResponsiblePitcher[walked], starter.cardId);

    if (state.phase === 'pre_atbat') state = act(state, { type: 'SKIP_SUB' });
    const reliever = relieverOf(state);
    state = act(state, { type: 'PITCHING_CHANGE', bullpenCardId: reliever.cardId });
    assert.equal(state.phase, 'pre_atbat');

    const sub = battingTeam(state).bench[0];
    state = act(state, { type: 'PINCH_RUN', base: 'first', benchCardId: sub.cardId });
    assert.deepEqual(state.runnerResponsiblePitcher, { [sub.cardId]: starter.cardId },
        'the entry moves from the replaced runner to the pinch runner');

    const after = playOutcome(state, 'TR');
    assert.equal(after.score.away, 1);
    assert.equal(after.awayTeam.batterStats[sub.cardId].r, 1);
    assert.equal(after.homeTeam.pitcherStats[starter.cardId].r, 1, 'charged to the starter');
    assert.equal(after.homeTeam.pitcherStats[reliever.cardId].r || 0, 0);
});

test('a pinch run in a game without the responsibility map does not create one', () => {
    let scene = atPreAtBat(late(withRunners(plainGame(), { first: 6 })));
    scene = { ...scene, runnerResponsiblePitcher: undefined };
    const sub = battingTeam(scene).bench[0];
    const after = act(scene, { type: 'PINCH_RUN', base: 'first', benchCardId: sub.cardId });
    assert.equal(after.bases.first, sub.cardId);
    assert.equal(after.runnerResponsiblePitcher, undefined);
});

// ---------------------------------------------------------------------------
// Defensive changes go through DEFENSE_SETUP_COMMIT (support-defense-setup)
// ---------------------------------------------------------------------------

test('the single-step defensive actions of older clients are not actions any more', () => {
    // Either would let a defensive change slip past the rule the alignment
    // commit enforces (no out-of-position fielder while a native
    // arrangement exists).
    for (const scene of [atDefenseSub(late(plainGame())), atPreAtBat(late(plainGame())), { ...late(plainGame()), phase: 'defense_setup' }]) {
        const sub = scene.homeTeam.bench[0];
        assert.equal(act(scene, { type: 'DEFENSIVE_SUB', benchCardId: sub.cardId, position: 'DH' }), scene);
        assert.equal(act(scene, { type: 'POSITION_SWAP', slotA: '2B', slotB: 'SS' }), scene);
    }
});
