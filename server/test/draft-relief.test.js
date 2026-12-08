/**
 * Cap relief: when the team on the clock has no card that fits under its
 * remaining points, the draft must not stall. The cap gives way by the least
 * amount possible instead.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allCards } from './helpers.js';
import { cheapestFirst, priciestFirst, draftedIds, tryPick } from './draft-helpers.js';
import {
    initializeDraft, applyDraftPick, whoseDraftTurn, isDraftComplete,
} from '../engine/draft.js';
import { teamEligibility, checkEligibility, hitterFitsSlot } from '../engine/draftConstraints.js';

const cards = allCards();
const cheap = cheapestFirst();
const hitters = cheap.filter(c => c.type === 'hitter');
const plays = (pos) => (c) => c.type === 'hitter' && c.positions.some(p => p.position === pos);
const cannotPlay = (pos) => (c) => c.type === 'hitter' && !plays(pos)(c);

/** Eight starters covering every slot but CF, none of whom can play CF. */
function eightWithoutCentreField() {
    const picked = [];
    const take = (pred) => {
        const card = hitters.find(c => !picked.includes(c) && cannotPlay('CF')(c) && pred(c));
        assert.ok(card, 'fixture: no card for slot');
        picked.push(card);
    };
    for (const slot of ['C', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2']) take(c => hitterFitsSlot(c, slot));
    take(() => true); // 1B
    take(() => true); // DH
    return picked;
}

/**
 * A team whose only open lineup slot is CF, with every centre fielder under
 * 40 points already drafted by someone. `flexOpen` flex slots are open too.
 */
function needsCentreFielder(pointsRemaining, flexOpen = 0) {
    const starters = eightWithoutCentreField();
    const drafted = new Set(starters.map(c => c.id));
    for (const c of hitters.filter(c => plays('CF')(c) && c.points < 40)) drafted.add(c.id);
    const team = {
        pointsRemaining,
        starterHitters: starters.map(c => c.id),
        starterPitchers: ['a', 'b', 'c', 'd'],
        benchHitters: Array(7 - flexOpen).fill('x'),
        reliefPitchers: [],
    };
    return { team, drafted };
}

const relaxed = (results) => [...results.entries()].filter(([, r]) => r.capRelaxed);
const byId = new Map(cards.map(c => [c.id, c]));

test('with no affordable card left, the cheapest legal completion becomes pickable', () => {
    const { team, drafted } = needsCentreFielder(16);
    const results = teamEligibility(team, cards, drafted);

    const open = [...results.entries()].filter(([, r]) => r.eligible);
    assert.ok(open.length > 0, 'the team must have something to pick');
    for (const [id, r] of open) {
        const card = byId.get(id);
        assert.equal(r.capRelaxed, true);
        assert.deepEqual(r.buckets, ['starterHitter']);
        assert.ok(plays('CF')(card), `${card.name} cannot fill the open slot`);
        assert.equal(card.points, 40, 'only the cheapest centre fielders are offered');
    }
    // Every 40-point centre fielder still on the board is offered.
    const expected = cards.filter(c => !drafted.has(c.id) && plays('CF')(c) && c.points === 40);
    assert.equal(open.length, expected.length);
});

test('relief keeps seating and bucket limits: a card that cannot fill the open slot stays out', () => {
    const { team, drafted } = needsCentreFielder(16);
    const results = teamEligibility(team, cards, drafted);
    const tenPointShortstop = cards.find(c => !drafted.has(c.id) && c.points === 10 && cannotPlay('CF')(c));
    const pricierCf = cards.find(c => !drafted.has(c.id) && plays('CF')(c) && c.points > 40);
    const sp = cards.find(c => c.type === 'pitcher' && c.role === 'Starter');

    assert.deepEqual(results.get(tenPointShortstop.id), { eligible: false, buckets: [], reason: 'matching' });
    assert.deepEqual(results.get(pricierCf.id), { eligible: false, buckets: [], reason: 'budget' });
    assert.deepEqual(results.get(sp.id), { eligible: false, buckets: [], reason: 'no-bucket' });
});

test('with several slots open, any pick on a cheapest completion is allowed', () => {
    // CF (40 at best) and one flex slot (2 at best) to fill with 30 points.
    const { team, drafted } = needsCentreFielder(30, 1);
    const results = teamEligibility(team, cards, drafted);
    const options = relaxed(results).map(([id, r]) => ({ card: byId.get(id), buckets: r.buckets }));

    assert.ok(options.length > 0);
    for (const { card, buckets } of options) {
        if (buckets.includes('starterHitter')) {
            assert.equal(card.points, 40);
            assert.ok(plays('CF')(card));
        } else {
            assert.deepEqual(buckets, ['benchHitter']);
            assert.equal(card.points, 10);
        }
    }
    assert.ok(options.some(o => o.buckets.includes('starterHitter')));
    assert.ok(options.some(o => o.buckets.includes('benchHitter')));
    // A 20-point bench bat (4) or a 10-point reliever would cost more than needed.
    const twenty = cards.find(c => !drafted.has(c.id) && c.type === 'hitter' && c.points === 20);
    const reliever = cards.find(c => !drafted.has(c.id) && c.type === 'pitcher' && c.role !== 'Starter');
    assert.equal(results.get(twenty.id).eligible, false);
    assert.equal(results.get(reliever.id).eligible, false);
});

test('the cap is not relaxed while any card fits under it', () => {
    // 42 points cover the 40-point centre fielder and a 2-point bench bat.
    const { team, drafted } = needsCentreFielder(42, 1);
    const results = teamEligibility(team, cards, drafted);
    assert.ok([...results.values()].some(r => r.eligible));
    assert.equal(relaxed(results).length, 0);

    const fresh = teamEligibility(initializeDraft().home, cards, new Set());
    assert.equal(relaxed(fresh).length, 0);
});

test('a complete roster has nothing to pick, relaxed or not', () => {
    const { team, drafted } = needsCentreFielder(0);
    const full = { ...team, starterHitters: [...team.starterHitters, hitters.find(plays('CF')).id] };
    const results = teamEligibility(full, cards, drafted);
    assert.ok([...results.values()].every(r => !r.eligible));
});

test('checkEligibility gives the same relaxed answers as the pool pass', () => {
    const { team, drafted } = needsCentreFielder(16);
    const results = teamEligibility(team, cards, drafted);
    const offered = cards.find(c => results.get(c.id).capRelaxed);
    const refused = cards.find(c => !drafted.has(c.id) && plays('CF')(c) && c.points > 40);
    assert.deepEqual(checkEligibility(offered, team, cards, drafted), results.get(offered.id));
    assert.deepEqual(checkEligibility(refused, team, cards, drafted), results.get(refused.id));
});

test('a draft cannot be stalled by an opponent taking the last affordable card', () => {
    // Home spends as much as the engine allows and leaves centre field for
    // its last pick, so its final points are just enough for the cheapest
    // centre fielder on the board. Away then drafts every centre fielder at
    // that price with its last two picks. Every pick goes through
    // applyDraftPick; without relief home has no legal final pick.
    const pricey = priciestFirst();
    const cf = plays('CF');
    const cfLeft = (state, pred) => cards.filter(c => cf(c) && pred(c) && !draftedIds(state).has(c.id));

    // The price point away leaves two of for the end.
    const PRICE = 40;
    assert.equal(hitters.filter(c => cf(c) && c.points === PRICE).length, 3, 'fixture: three CFs at 40');
    assert.ok(hitters.filter(c => cf(c) && c.points < PRICE).length <= 6, 'fixture: at most six CFs under 40');

    const homePick = (state, team) =>
        (team.starterHitters.length < 8 && tryPick(state, 'starterHitter', pricey, cannotPlay('CF')))
        || (team.starterPitchers.length < 4 && tryPick(state, 'starterPitcher', pricey))
        || tryPick(state, 'benchHitter', pricey)
        || tryPick(state, 'reliefPitcher', pricey);

    // Away benches centre fielders until only two at PRICE are left, builds
    // the rest of its roster around an open CF and DH, and spends its last
    // two picks on those two centre fielders.
    const awaySlots = ['C', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', '1B'];
    const awayPick = (state, team) => {
        if (state.pickIndex >= 37) return tryPick(state, 'starterHitter', cheap, cf);
        if (cfLeft(state, c => c.points <= PRICE).length > 2) return tryPick(state, 'benchHitter', cheap, cf);
        if (team.starterPitchers.length < 4) return tryPick(state, 'starterPitcher', cheap);
        const slot = awaySlots[team.starterHitters.length];
        return tryPick(state, 'starterHitter', cheap, c => cannotPlay('CF')(c) && hitterFitsSlot(c, slot));
    };

    let state = initializeDraft();
    while (state.pickIndex < 39) {
        const actor = whoseDraftTurn(state);
        const next = (actor === 'home' ? homePick : awayPick)(state, state[actor]);
        assert.ok(next, `fixture: ${actor} should have a pick at ${state.pickIndex + 1}`);
        state = next;
    }

    // Home is on the clock for pick 40 and cannot afford any centre fielder.
    assert.equal(whoseDraftTurn(state), 'home');
    assert.equal(state.home.starterHitters.length, 8);
    const price = Math.min(...cfLeft(state, () => true).map(c => c.points));
    assert.ok(price > PRICE);
    assert.ok(state.home.pointsRemaining < price, 'fixture: home should be priced out');

    const results = teamEligibility(state.home, cards, draftedIds(state));
    const offered = relaxed(results).map(([id]) => byId.get(id));
    assert.ok(offered.length > 0, 'home must be offered a pick');
    assert.ok(offered.every(c => cf(c) && c.points === price));

    const tooDear = cfLeft(state, c => c.points > price)[0];
    assert.throws(
        () => applyDraftPick(state, { type: 'DRAFT_PICK', actor: 'home', cardId: tooDear.id, bucket: 'starterHitter' }, cards),
        /Pick rejected: budget/,
    );

    const before = state.home.pointsRemaining;
    state = applyDraftPick(state, { type: 'DRAFT_PICK', actor: 'home', cardId: offered[0].id, bucket: 'starterHitter' }, cards);
    assert.equal(isDraftComplete(state), true);
    assert.equal(state.home.pointsRemaining, before - price);
    assert.ok(state.home.pointsRemaining < 0, 'the overdraft is recorded, not hidden');
});
