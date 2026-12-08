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
    budgetLowerBound, checkEligibility, buildAvailablePool, hitterFitsSlot,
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
    const centreFielder = pool.find(c => plays('CF')(c) && c.points === 40);

    // 41 points: the two-point bench bat would leave 39, one short of any CF.
    const short = checkEligibility(tenPointBat, team(41), cards, drafted, pool);
    assert.equal(short.eligible, false);
    assert.equal(short.reason, 'budget');
    assert.equal(checkEligibility(centreFielder, team(41), cards, drafted, pool).eligible, false);

    // 42 points covers both, in either order.
    assert.deepEqual(checkEligibility(tenPointBat, team(42), cards, drafted, pool).buckets, ['benchHitter']);
    assert.deepEqual(checkEligibility(centreFielder, team(42), cards, drafted, pool).buckets, ['starterHitter']);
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

test('pickFirstAccepted can be narrowed to a kind of card', () => {
    const state = pickFirstAccepted(initializeDraft(), 'starterHitter', cheap, plays('CF'));
    const picked = cards.find(c => c.id === state.home.starterHitters[0]);
    assert.ok(plays('CF')(picked));
});
