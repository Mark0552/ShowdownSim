/**
 * Extra-base attempts: which runners may be sent, what a throw does to the
 * bases, the score and the log.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, battingTeam } from './helpers.js';
import { plainGame, withRunners, playOutcome, batterAt } from './atbat-fixtures.js';

/** Single with runners on 1st and 2nd: lead runner now on 3rd, trailing on 2nd. */
function singleWithTwoOn() {
    const start = withRunners(plainGame(), { first: 5, second: 6 });
    const batter = batterAt(start, 0);
    const trail = batterAt(start, 5);
    const lead = batterAt(start, 6);
    const offer = playOutcome(start, 'S');
    assert.equal(offer.phase, 'extra_base_offer');
    assert.deepEqual(offer.bases, { first: batter.cardId, second: trail.cardId, third: lead.cardId });
    return { offer, batter, trail, lead };
}

const onBase = (state) => Object.values(state.bases).filter(Boolean);

test('the trailing runner cannot be sent into a base the lead runner still holds', () => {
    const { offer, trail } = singleWithTwoOn();
    const after = act(offer, { type: 'SEND_RUNNERS', runnerIds: [trail.cardId] });
    assert.equal(after, offer, 'the send is rejected and the offer stays open');
});

test('the lead runner can be sent alone and the trailing runner stays put', () => {
    const { offer, batter, trail, lead } = singleWithTwoOn();
    let state = act(offer, { type: 'SEND_RUNNERS', runnerIds: [lead.cardId] });
    assert.equal(state.phase, 'extra_base');
    state = act(state, { type: 'EXTRA_BASE_THROW', runnerId: lead.cardId }, [1]);
    assert.equal(state.score.away, 1);
    assert.deepEqual(state.bases, { first: batter.cardId, second: trail.cardId, third: null });
});

test('sending both runners moves each one base and loses nobody', () => {
    const { offer, batter, trail, lead } = singleWithTwoOn();
    let state = act(offer, { type: 'SEND_RUNNERS', runnerIds: [lead.cardId, trail.cardId] });
    state = act(state, { type: 'EXTRA_BASE_THROW', runnerId: trail.cardId }, [1]);
    assert.equal(state.score.away, 1, 'the lead runner scores without a throw');
    assert.deepEqual(state.bases, { first: batter.cardId, second: null, third: trail.cardId });
    assert.equal(state.outs, 0);
});

test('on a fly-ball tag-up the runner on 2nd cannot go unless the runner on 3rd goes', () => {
    const start = withRunners(plainGame(), { second: 5, third: 6 });
    const trail = batterAt(start, 5);
    const lead = batterAt(start, 6);
    const offer = playOutcome(start, 'FB');
    assert.equal(offer.phase, 'extra_base_offer');

    assert.equal(act(offer, { type: 'SEND_RUNNERS', runnerIds: [trail.cardId] }), offer);

    let state = act(offer, { type: 'SEND_RUNNERS', runnerIds: [trail.cardId, lead.cardId] });
    state = act(state, { type: 'EXTRA_BASE_THROW', runnerId: lead.cardId }, [1]);
    assert.equal(state.score.away, 1);
    assert.deepEqual(onBase(state), [trail.cardId]);
    assert.equal(state.bases.third, trail.cardId);
});

test('every outcome of a throw logs the die and the fielding it was added to', () => {
    // The Dice Rolls overlay counts a throw by the d20(N) in its log line.
    const throwLine = (state, before) => state.gameLog.slice(before).filter(line => /d20\(\d+\)\+OF\(-?\d+\)=-?\d+/.test(line));
    const outfield = (state) => state.homeTeam.totalOutfieldFielding;

    // Safe at 3rd.
    {
        const { offer, trail, lead } = singleWithTwoOn();
        const sent = act(offer, { type: 'SEND_RUNNERS', runnerIds: [lead.cardId, trail.cardId] });
        const after = act(sent, { type: 'EXTRA_BASE_THROW', runnerId: trail.cardId }, [1]);
        assert.equal(after.bases.third, trail.cardId);
        assert.deepEqual(throwLine(after, sent.gameLog.length),
            [`${trail.name} advances to third! Target ${trail.speed} vs d20(1)+OF(${outfield(sent)})=${1 + outfield(sent)}`]);
    }
    // Out at 3rd while the runner ahead of him scores.
    {
        const { offer, trail, lead } = singleWithTwoOn();
        let sent = act(offer, { type: 'SEND_RUNNERS', runnerIds: [lead.cardId, trail.cardId] });
        sent = { ...sent, extraBaseEligible: sent.extraBaseEligible.map(e => (e.runnerId === trail.cardId ? { ...e, targetWithBonuses: 1 } : e)) };
        const after = act(sent, { type: 'EXTRA_BASE_THROW', runnerId: trail.cardId }, [20]);
        assert.equal(after.outs, 1);
        assert.equal(after.score.away, 1);
        assert.deepEqual(throwLine(after, sent.gameLog.length),
            [`${trail.name} thrown out at 3rd, but ${lead.name}'s run still scores! Target 1 vs d20(20)+OF(${outfield(sent)})=${20 + outfield(sent)}`]);
    }
    // Safe at home and out at home already carried it.
    for (const [roll, target] of [[1, 99], [20, 1]]) {
        const { offer, lead } = singleWithTwoOn();
        let sent = act(offer, { type: 'SEND_RUNNERS', runnerIds: [lead.cardId] });
        sent = { ...sent, extraBaseEligible: sent.extraBaseEligible.map(e => ({ ...e, targetWithBonuses: target })) };
        const after = act(sent, { type: 'EXTRA_BASE_THROW', runnerId: lead.cardId }, [roll]);
        assert.equal(throwLine(after, sent.gameLog.length).length, 1);
    }
});

test('an extra-base throw is logged once', () => {
    const start = withRunners(plainGame(), { second: 5 });
    const runner = batterAt(start, 5);
    let state = playOutcome(start, 'S');
    state = act(state, { type: 'SEND_RUNNERS', runnerIds: [runner.cardId] });
    const before = state.gameLog.length;
    state = act(state, { type: 'EXTRA_BASE_THROW', runnerId: runner.cardId }, [1]);

    const added = state.gameLog.slice(before);
    const throwLines = added.filter(line => line.includes('d20(1)'));
    assert.equal(throwLines.length, 1, `expected one throw line, got: ${JSON.stringify(added)}`);
    assert.equal(new Set(added).size, added.length, 'no log line is repeated');
    assert.equal(battingTeam(state).runsPerInning[0], 1);
});
