/**
 * The forward-looking budget check: a pick is only legal if the points left
 * afterwards can still complete the roster from the cards that remain.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allCards } from './helpers.js';
import {
    cheapestFirst, priciestFirst, draftedIds, pickFirstAccepted, tryPick,
} from './draft-helpers.js';
import { initializeDraft, whoseDraftTurn, isDraftComplete } from '../engine/draft.js';
import {
    budgetLowerBound, checkEligibility, teamEligibility, buildAvailablePool, hitterFitsSlot,
    hittersAreAssignable, effectiveCost, simulatePick, flexUsed,
} from '../engine/draftConstraints.js';

const cards = allCards();
const cheap = cheapestFirst();
const hitters = cheap.filter(c => c.type === 'hitter');
const plays = (pos) => (c) => c.type === 'hitter' && c.positions.some(p => p.position === pos);
const cannotPlay = (pos) => (c) => c.type === 'hitter' && !plays(pos)(c);

const emptyTeam = (pointsRemaining = 5000) => ({
    pointsRemaining, starterHitters: [], benchHitters: [], starterPitchers: [], reliefPitchers: [],
});

/**
 * Eight starters covering every slot but CF, none of whom can play CF, so the
 * ninth starter has to be a centre fielder.
 */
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

test('an empty team is priced at the cheapest nine seatable hitters, four SPs and seven flex', () => {
    const lb = budgetLowerBound(emptyTeam(), cards, cards);
    // The pool has ten-point cards at every position, ten-point SPs, and
    // ten-point hitters cost two on the bench.
    assert.equal(lb, 9 * 10 + 4 * 10 + 7 * 2);
});

test('a complete team needs nothing more', () => {
    const team = {
        pointsRemaining: 0,
        starterHitters: hitters.slice(0, 9).map(c => c.id),
        starterPitchers: ['a', 'b', 'c', 'd'],
        benchHitters: ['e', 'f', 'g'],
        reliefPitchers: ['h', 'i', 'j', 'k'],
    };
    assert.equal(budgetLowerBound(team, cards, cards), 0);
});

test('the bound prices the open lineup slot by position, not by the cheapest hitter of any kind', () => {
    const starters = eightWithoutCentreField();
    const team = { ...emptyTeam(), starterHitters: starters.map(c => c.id), starterPitchers: ['a', 'b', 'c', 'd'], benchHitters: Array(7).fill('x') };

    // With every card available the last starter can be a ten-point centre fielder.
    const drafted = new Set(starters.map(c => c.id));
    assert.equal(budgetLowerBound(team, buildAvailablePool(cards, drafted), cards), 10);

    // Take the bargain centre fielders off the board: ten-point hitters remain,
    // but none of them can fill the one slot that is open.
    const bargains = hitters.filter(c => plays('CF')(c) && c.points < 40);
    assert.ok(bargains.length > 0 && bargains.length <= 20, 'fixture: a few bargain CFs exist');
    for (const c of bargains) drafted.add(c.id);
    const pool = buildAvailablePool(cards, drafted);
    const cheapestCf = Math.min(...pool.filter(plays('CF')).map(c => c.points));
    assert.equal(cheapestCf, 40);
    assert.ok(pool.some(c => c.type === 'hitter' && c.points === 10));
    assert.equal(budgetLowerBound(team, pool, cards), 40);
});

test('a pick that leaves too little for the position still to be filled is rejected', () => {
    const starters = eightWithoutCentreField();
    const drafted = new Set(starters.map(c => c.id));
    for (const c of hitters.filter(c => plays('CF')(c) && c.points < 40)) drafted.add(c.id);
    const pool = buildAvailablePool(cards, drafted);
    // One starter (a CF, 40 at best) and one flex slot (2 at best) to go.
    const team = (pointsRemaining) => ({
        pointsRemaining,
        starterHitters: starters.map(c => c.id),
        starterPitchers: ['a', 'b', 'c', 'd'],
        benchHitters: Array(6).fill('x'),
        reliefPitchers: [],
    });
    const tenPointBat = pool.find(c => c.type === 'hitter' && c.points === 10);
    const twentyPointBat = pool.find(c => c.type === 'hitter' && c.points === 20);
    const centreFielder = pool.find(c => plays('CF')(c) && c.points === 40);
    const check = (card, points) => checkEligibility(card, team(points), cards, drafted);

    // 43 points: benching the 20-point bat (4) would leave 39, one short of
    // any centre fielder, though it could be afforded on its own.
    assert.deepEqual(check(twentyPointBat, 43), { eligible: false, buckets: [], reason: 'budget' });
    // The 10-point bat (2) leaves 41, and the centre fielder leaves 3 for the bench.
    assert.deepEqual(check(tenPointBat, 43), { eligible: true, buckets: ['benchHitter'] });
    assert.deepEqual(check(centreFielder, 43), { eligible: true, buckets: ['starterHitter'] });

    // 42 points is exactly enough for both, in either order.
    assert.deepEqual(check(tenPointBat, 42), { eligible: true, buckets: ['benchHitter'] });
    assert.deepEqual(check(centreFielder, 42), { eligible: true, buckets: ['starterHitter'] });
});

test('a team that leaves centre field for last can still afford a centre fielder', () => {
    // Away opens by taking every bargain centre fielder. Home spends as much
    // as the engine allows on everything except centre field, which it fills
    // with its final pick. Every pick goes through applyDraftPick.
    const pricey = priciestFirst();
    const bargainCf = (c) => plays('CF')(c) && c.points < 40;
    let state = initializeDraft();
    while (!isDraftComplete(state)) {
        const actor = whoseDraftTurn(state);
        const team = state[actor];
        let next;
        if (actor === 'away') {
            const bargainsLeft = cards.some(c => bargainCf(c) && !draftedIds(state).has(c.id));
            next = (bargainsLeft && tryPick(state, 'benchHitter', cheap, bargainCf))
                || (team.starterHitters.length < 9 && tryPick(state, 'starterHitter', cheap))
                || (team.starterPitchers.length < 4 && tryPick(state, 'starterPitcher', cheap))
                || tryPick(state, 'reliefPitcher', cheap)
                || tryPick(state, 'benchHitter', cheap);
        } else {
            next = (team.starterHitters.length < 8 && tryPick(state, 'starterHitter', pricey, cannotPlay('CF')))
                || (team.starterPitchers.length < 4 && tryPick(state, 'starterPitcher', pricey))
                || tryPick(state, 'benchHitter', pricey)
                || tryPick(state, 'reliefPitcher', pricey)
                || tryPick(state, 'starterHitter', cheap);
        }
        assert.ok(next, `${actor} has no legal pick at pick ${state.pickIndex + 1} with ${team.pointsRemaining} points left`);
        state = next;
    }
    assert.equal(state.home.starterHitters.length, 9);
    assert.ok(state.home.pointsRemaining >= 0);
});

test('seating restrictions among the cards already drafted are honoured', () => {
    // Three catcher-only starters hold C, 1B and DH, so the six open slots
    // are 2B, 3B, SS, LF-RF x2 and CF: more catchers cannot be part of the
    // cheapest completion even though some cost ten points.
    const catcherOnly = hitters.filter(c => c.positions.every(p => p.position === 'C'));
    const team = { ...emptyTeam(), starterHitters: catcherOnly.slice(0, 3).map(c => c.id), starterPitchers: ['a', 'b', 'c', 'd'], benchHitters: Array(7).fill('x') };
    const drafted = new Set(team.starterHitters);
    // Leave ten-point catchers on the board but no ten-point shortstop.
    for (const c of hitters.filter(c => plays('SS')(c) && c.points < 20)) drafted.add(c.id);
    const pool = buildAvailablePool(cards, drafted);
    const cheapestSs = Math.min(...pool.filter(plays('SS')).map(c => c.points));
    assert.ok(cheapestSs > 10);
    assert.equal(budgetLowerBound(team, pool, cards), 5 * 10 + cheapestSs);
});

/**
 * Eligibility straight from its definition, with nothing shared between
 * cards: for each open bucket, seat the lineup with the card added, then
 * price the roster that would remain from the pool that would remain.
 */
function eligibilityByDefinition(card, team, drafted) {
    if (drafted.has(card.id)) return { eligible: false, buckets: [], reason: 'drafted' };
    const open = [];
    if (card.type === 'hitter') {
        if (team.starterHitters.length < 9) open.push('starterHitter');
        if (flexUsed(team) < 7) open.push('benchHitter');
    } else if (card.role === 'Starter') {
        if (team.starterPitchers.length < 4) open.push('starterPitcher');
    } else if (flexUsed(team) < 7) {
        open.push('reliefPitcher');
    }
    if (open.length === 0) return { eligible: false, buckets: [], reason: 'no-bucket' };

    const byId = new Map(cards.map(c => [c.id, c]));
    const seats = () => hittersAreAssignable([...team.starterHitters.map(id => byId.get(id)), card]);
    const poolAfter = cards.filter(c => !drafted.has(c.id) && c.id !== card.id);
    const buckets = open.filter(bucket => {
        if (bucket === 'starterHitter' && !seats()) return false;
        const left = team.pointsRemaining - effectiveCost(card, bucket);
        return left >= 0 && budgetLowerBound(simulatePick(team, card, bucket), poolAfter, cards) <= left;
    });
    if (buckets.length > 0) return { eligible: true, buckets };
    const unseatable = open.length === 1 && open[0] === 'starterHitter' && !seats();
    return { eligible: false, buckets: [], reason: unseatable ? 'matching' : 'budget' };
}

test('the one-pass pool check gives exactly the per-card definition', () => {
    // Most-expensive-first drafts keep the budget binding, and away fills its
    // flex slots before its lineup so that seating alone decides some cards.
    // That is where the cached shortcuts could go wrong.
    const pricey = priciestFirst();
    const lineupFirst = (state, team) =>
        (team.starterHitters.length < 9 && tryPick(state, 'starterHitter', pricey))
        || (team.starterPitchers.length < 4 && tryPick(state, 'starterPitcher', pricey))
        || tryPick(state, 'reliefPitcher', pricey)
        || tryPick(state, 'benchHitter', pricey);
    const flexFirst = (state, team) =>
        (flexUsed(team) < 7 && (tryPick(state, 'benchHitter', pricey) || tryPick(state, 'reliefPitcher', pricey)))
        || (team.starterHitters.length < 9 && tryPick(state, 'starterHitter', pricey))
        || tryPick(state, 'starterPitcher', pricey);

    const counts = { eligible: 0, budget: 0, matching: 0, 'no-bucket': 0, drafted: 0 };
    let state = initializeDraft();
    for (const stopAt of [5, 12, 22, 26, 30, 36, 38, 39]) {
        while (state.pickIndex < stopAt) {
            const actor = whoseDraftTurn(state);
            state = (actor === 'home' ? lineupFirst : flexFirst)(state, state[actor]);
            assert.ok(state, 'fixture: the draft should not get stuck');
        }
        const team = state[whoseDraftTurn(state)];
        const drafted = draftedIds(state);
        const fast = teamEligibility(team, cards, drafted);
        assert.equal(fast.size, cards.length);
        // Every seventh card, offset per checkpoint, keeps the slow side quick.
        for (let i = stopAt % 7; i < cards.length; i += 7) {
            const want = eligibilityByDefinition(cards[i], team, drafted);
            assert.deepEqual(fast.get(cards[i].id), want, `${cards[i].id} after ${stopAt} picks`);
            assert.deepEqual(checkEligibility(cards[i], team, cards, drafted), want);
            counts[want.eligible ? 'eligible' : want.reason]++;
        }
    }
    // The checkpoints must actually exercise each outcome.
    for (const [outcome, n] of Object.entries(counts)) assert.ok(n > 0, `no '${outcome}' case was checked`);
});

test('checking the whole pool does not redo the per-team work for every card', () => {
    // The client runs this pass inside render after every pick. Redoing the
    // pool split, the sorts and the seating for each card costs about a
    // second per pass; shared, it is a few milliseconds. The limit is loose
    // enough for a slow machine and far below the per-card cost.
    const team = emptyTeam();
    const drafted = new Set();
    teamEligibility(team, cards, drafted); // warm up
    const started = performance.now();
    for (let i = 0; i < 10; i++) teamEligibility(team, cards, drafted);
    const perPass = (performance.now() - started) / 10;
    assert.ok(perPass < 150, `one pass over the pool took ${perPass.toFixed(1)} ms`);
});

test('pickFirstAccepted can be narrowed to a kind of card', () => {
    const state = pickFirstAccepted(initializeDraft(), 'starterHitter', cheap, plays('CF'));
    const picked = cards.find(c => c.id === state.home.starterHitters[0]);
    assert.ok(plays('CF')(picked));
});
