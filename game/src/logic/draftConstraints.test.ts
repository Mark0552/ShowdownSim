/**
 * Tests for the draft constraint engine. Run via Vitest:
 *   npm test                  # watch
 *   npm run test:run          # one-shot
 *   npm run test:coverage     # with coverage
 *
 * Uses Node's built-in assert (throws on failure). Vitest's globals
 * (`describe` / `test`) are enabled via globals: true in vitest.config.ts.
 */

import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { HitterCard, PitcherCard, Card, ParsedPosition } from '../types/cards';
import {
    checkEligibility,
    teamEligibility,
    hitterMatchingSize,
    hittersAreAssignable,
    hitterFitsSlot,
    assignHittersToSlots,
    effectiveCost,
    budgetLowerBound,
    buildAvailablePool,
    simulatePick,
} from './draftConstraints';
import { emptyDraftTeam, buildSnakeOrder } from '../types/draft';

// ---------------------------------------------------------------------------
// Card factory helpers
// ---------------------------------------------------------------------------

let nextId = 0;
function hitter(positions: ParsedPosition[], points = 100): HitterCard {
    return {
        id: `H${nextId++}`,
        name: `H${nextId}`, team: 'TST', cardNum: 1, edition: 'Test', year: '2004',
        expansion: 'Base', points, onBase: 8, speed: 12, hand: 'R',
        positions, icons: [],
        chart: { SO: null, GB: null, FB: null, W: null, S: null, SPlus: null, DB: null, TR: null, HR: null },
        imagePath: '', type: 'hitter',
    };
}
function pitcher(role: 'Starter' | 'Reliever' | 'Closer', points = 100): PitcherCard {
    return {
        id: `P${nextId++}`,
        name: `P${nextId}`, team: 'TST', cardNum: 1, edition: 'Test', year: '2004',
        expansion: 'Base', points, control: 4, ip: 6, role, hand: 'R', icons: [],
        chart: { PU: null, SO: null, GB: null, FB: null, W: null, S: null, DB: null, HR: null },
        imagePath: '', type: 'pitcher',
    };
}
const C_ONLY = (pts = 100) => hitter([{ position: 'C', fielding: 9 }], pts);
const SS_ONLY = (pts = 100) => hitter([{ position: 'SS', fielding: 4 }], pts);
const OF_ALL = (pts = 100) => hitter([
    { position: 'LF', fielding: 0 }, { position: 'CF', fielding: 0 }, { position: 'RF', fielding: 0 },
], pts);
const CF_ONLY = (pts = 100) => hitter([{ position: 'CF', fielding: 0 }], pts);

// ---------------------------------------------------------------------------
// Snake order
// ---------------------------------------------------------------------------

test('home picks 1st, away picks 2-3, home picks 4-5', () => {
    const order = buildSnakeOrder(6);
    assert.deepEqual(order, ['home', 'away', 'away', 'home', 'home', 'away']);
});

test('40 picks: 20 home and 20 away', () => {
    const order = buildSnakeOrder(40);
    assert.equal(order.filter(x => x === 'home').length, 20);
    assert.equal(order.filter(x => x === 'away').length, 20);
});

test('40-pick snake starts and ends with home', () => {
    const order = buildSnakeOrder(40);
    assert.equal(order[0], 'home');
    assert.equal(order[39], 'home');
});

// ---------------------------------------------------------------------------
// Position eligibility
// ---------------------------------------------------------------------------

test('any hitter fits 1B', () => {
    assert.equal(hitterFitsSlot(C_ONLY(), '1B'), true);
});
test('any hitter fits DH', () => {
    assert.equal(hitterFitsSlot(SS_ONLY(), 'DH'), true);
});
test('catcher fits C, not SS', () => {
    assert.equal(hitterFitsSlot(C_ONLY(), 'C'), true);
    assert.equal(hitterFitsSlot(C_ONLY(), 'SS'), false);
});
test('OF card fits LF-RF and CF', () => {
    assert.equal(hitterFitsSlot(OF_ALL(), 'LF-RF-1'), true);
    assert.equal(hitterFitsSlot(OF_ALL(), 'LF-RF-2'), true);
    assert.equal(hitterFitsSlot(OF_ALL(), 'CF'), true);
});
test('CF-only card does not fit LF-RF', () => {
    assert.equal(hitterFitsSlot(CF_ONLY(), 'LF-RF-1'), false);
});

// ---------------------------------------------------------------------------
// Bipartite matching
// ---------------------------------------------------------------------------

test('3 catchers all assignable (C, 1B, DH)', () => {
    const set = [C_ONLY(), C_ONLY(), C_ONLY()];
    assert.equal(hitterMatchingSize(set), 3);
    assert.equal(hittersAreAssignable(set), true);
});

test('4 catchers: only 3 assignable', () => {
    const set = [C_ONLY(), C_ONLY(), C_ONLY(), C_ONLY()];
    assert.equal(hitterMatchingSize(set), 3);
    assert.equal(hittersAreAssignable(set), false);
});

test('3 LF-RF + 1 CF + 5 catchers: not all 9 assignable (5 catchers cap at 3)', () => {
    const set = [
        OF_ALL(), OF_ALL(), OF_ALL(),
        CF_ONLY(),
        C_ONLY(), C_ONLY(), C_ONLY(), C_ONLY(), C_ONLY(),
    ];
    assert.ok(hitterMatchingSize(set) < 9);
});

test('1 of each natural position assigns all 9', () => {
    const set = [
        C_ONLY(),
        hitter([{ position: '1B', fielding: 1 }]),
        hitter([{ position: '2B', fielding: 1 }]),
        hitter([{ position: '3B', fielding: 1 }]),
        hitter([{ position: 'SS', fielding: 1 }]),
        hitter([{ position: 'LF', fielding: 0 }]),
        hitter([{ position: 'RF', fielding: 0 }]),
        CF_ONLY(),
        // 9th: any hitter — DH accepts anyone
        hitter([{ position: '2B', fielding: 1 }]),
    ];
    assert.equal(hitterMatchingSize(set), 9);
});

test('assignHittersToSlots seats each hitter where it can play, or returns null', () => {
    const hitters = [C_ONLY(), C_ONLY(), SS_ONLY(), CF_ONLY()];
    const seats = assignHittersToSlots(hitters);
    assert.ok(seats);
    assert.deepEqual(Object.values(seats).sort(), hitters.map(h => h.id).sort());
    for (const [slot, id] of Object.entries(seats)) {
        assert.ok(hitterFitsSlot(hitters.find(h => h.id === id)!, slot), `${id} at ${slot}`);
    }
    assert.equal(assignHittersToSlots([C_ONLY(), C_ONLY(), C_ONLY(), C_ONLY()]), null);
});

test('assignHittersToSlots prefers slots earlier in the given order', () => {
    const ss = SS_ONLY();
    assert.deepEqual(assignHittersToSlots([ss], ['1B', 'SS', 'DH']), { '1B': ss.id });
    assert.deepEqual(assignHittersToSlots([ss], ['SS', '1B', 'DH']), { SS: ss.id });
});

// ---------------------------------------------------------------------------
// Effective cost
// ---------------------------------------------------------------------------

test('starter hitter pays full cost', () => {
    assert.equal(effectiveCost(C_ONLY(500), 'starterHitter'), 500);
});
test('bench hitter pays 1/5 cost (rounded up)', () => {
    assert.equal(effectiveCost(C_ONLY(503), 'benchHitter'), 101);
});
test('SP and RP pay full cost (never benched)', () => {
    assert.equal(effectiveCost(pitcher('Starter', 400), 'starterPitcher'), 400);
    assert.equal(effectiveCost(pitcher('Reliever', 250), 'reliefPitcher'), 250);
});

// ---------------------------------------------------------------------------
// Eligibility — full path
// ---------------------------------------------------------------------------


function makePool(): Card[] {
    nextId = 1000; // separate id space so reused tests don't collide
    const cards: Card[] = [];
    // Plenty of cheap cards in every category so budget LB never bites tests:
    for (let i = 0; i < 30; i++) cards.push(C_ONLY(80));
    for (let i = 0; i < 30; i++) cards.push(SS_ONLY(80));
    for (let i = 0; i < 30; i++) cards.push(OF_ALL(80));
    for (let i = 0; i < 30; i++) cards.push(hitter([{ position: '1B', fielding: 1 }], 80));
    for (let i = 0; i < 30; i++) cards.push(hitter([{ position: '2B', fielding: 1 }], 80));
    for (let i = 0; i < 30; i++) cards.push(hitter([{ position: '3B', fielding: 1 }], 80));
    for (let i = 0; i < 30; i++) cards.push(CF_ONLY(80));
    for (let i = 0; i < 30; i++) cards.push(pitcher('Starter', 80));
    for (let i = 0; i < 30; i++) cards.push(pitcher('Reliever', 80));
    for (let i = 0; i < 5; i++)  cards.push(pitcher('Closer', 80));
    return cards;
}

test('empty team picking a hitter: starter and bench both eligible', () => {
    const pool = makePool();
    const candidate = pool[0]; // a catcher
    const team = emptyDraftTeam(5000);
    const drafted = new Set<string>();
    const r = checkEligibility(candidate, team, pool, drafted);
    assert.equal(r.eligible, true);
    assert.deepEqual(r.buckets.sort(), ['benchHitter', 'starterHitter'].sort());
});

test('drafted card cannot be re-picked', () => {
    const pool = makePool();
    const c = pool[0];
    const team = emptyDraftTeam(5000);
    const drafted = new Set([c.id]);
    const r = checkEligibility(c, team, pool, drafted);
    assert.equal(r.eligible, false);
    assert.equal(r.reason, 'drafted');
});

test('cannot draft 4th catcher as starter (matching breaks)', () => {
    const pool = makePool();
    const cs = pool.filter(c => c.type === 'hitter' && (c as HitterCard).positions.some(p => p.position === 'C')).slice(0, 4) as HitterCard[];
    let team = emptyDraftTeam(5000);
    const drafted = new Set<string>();
    // Draft first 3 catchers as starters
    for (let i = 0; i < 3; i++) {
        team = simulatePick(team, cs[i], 'starterHitter');
        drafted.add(cs[i].id);
    }
    const r = checkEligibility(cs[3], team, pool, drafted);
    // 4th catcher should still be eligible as bench, but NOT as starter:
    assert.equal(r.eligible, true);
    assert.deepEqual(r.buckets, ['benchHitter']);
});

test('cannot draft 5th SP', () => {
    const pool = makePool();
    const sps = pool.filter(c => c.type === 'pitcher' && (c as PitcherCard).role === 'Starter') as PitcherCard[];
    let team = emptyDraftTeam(5000);
    const drafted = new Set<string>();
    for (let i = 0; i < 4; i++) {
        team = simulatePick(team, sps[i], 'starterPitcher');
        drafted.add(sps[i].id);
    }
    const r = checkEligibility(sps[4], team, pool, drafted);
    assert.equal(r.eligible, false);
    assert.equal(r.reason, 'no-bucket');
});

test('budget too tight: expensive card rejected near the cap', () => {
    const pool = makePool();
    // Custom pool: one expensive card, rest tight
    const expensive = hitter([{ position: 'C', fielding: 9 }], 4000);
    pool.push(expensive);
    const team: typeof emptyDraftTeam extends (...a: any) => infer R ? R : never =
        emptyDraftTeam(100); // only 100 points to spend
    const drafted = new Set<string>();
    const r = checkEligibility(expensive, team, pool, drafted);
    assert.equal(r.eligible, false);
});

test('reason is "matching" when the lineup is the only open bucket and the hitter cannot be seated', () => {
    const pool = makePool();
    const catchers = pool.filter(c => c.type === 'hitter' && (c as HitterCard).positions.some(p => p.position === 'C'));
    let team = emptyDraftTeam(5000);
    const drafted = new Set<string>();
    const take = (c: Card, bucket: 'starterHitter' | 'benchHitter') => {
        team = simulatePick(team, c, bucket);
        drafted.add(c.id);
    };
    for (let i = 0; i < 3; i++) take(catchers[i], 'starterHitter');   // C, 1B and DH are spoken for
    for (let i = 3; i < 10; i++) take(catchers[i], 'benchHitter');    // flex is full
    const r = checkEligibility(catchers[10], team, pool, drafted);
    assert.equal(r.eligible, false);
    assert.equal(r.reason, 'matching');
});

/** A team one SP and one flex pick short of complete, with `points` left. */
function nearlyDone(pool: Card[], points: number) {
    const drafted = new Set<string>();
    let team = emptyDraftTeam(5000);
    const take = (c: Card, bucket: Parameters<typeof simulatePick>[2]) => {
        team = simulatePick(team, c, bucket);
        drafted.add(c.id);
    };
    const hittersWith = (pos: string) =>
        pool.filter(c => c.type === 'hitter' && !drafted.has(c.id) && (c as HitterCard).positions.some(p => p.position === pos));
    for (const pos of ['C', 'SS', '2B', '3B', 'CF', 'LF', 'RF', '1B', '1B']) take(hittersWith(pos)[0], 'starterHitter');
    const sps = pool.filter(c => c.type === 'pitcher' && (c as PitcherCard).role === 'Starter');
    for (let i = 0; i < 3; i++) take(sps[i], 'starterPitcher');
    for (let i = 0; i < 6; i++) take(hittersWith('C')[0], 'benchHitter');
    return { team: { ...team, pointsRemaining: points }, drafted };
}

test('forward-looking budget: an affordable card is rejected when it leaves too little to finish', () => {
    const pool = makePool();           // every card costs 80: an SP is 80, a bench bat 16
    const priceySp = pitcher('Starter', 90);
    pool.push(priceySp);
    const { team, drafted } = nearlyDone(pool, 100);
    const avail = buildAvailablePool(pool, drafted);
    const check = (c: Card) => checkEligibility(c, team, pool, drafted);
    const free = (pred: (c: Card) => boolean) => avail.find(pred)!;

    // 90 fits in 100, but the 10 left cannot buy the last flex slot (16).
    const pricey = check(priceySp);
    assert.equal(pricey.eligible, false);
    assert.equal(pricey.reason, 'budget');

    // 80 leaves 20, which covers a 16-point bench bat.
    assert.deepEqual(check(free(c => c.type === 'pitcher' && (c as PitcherCard).role === 'Starter' && c.points === 80)).buckets, ['starterPitcher']);
    // A bench bat (16) leaves 84 for the last SP; a reliever (80) leaves 20, not enough.
    assert.deepEqual(check(free(c => c.type === 'hitter')).buckets, ['benchHitter']);
    const reliever = check(free(c => c.type === 'pitcher' && (c as PitcherCard).role === 'Reliever'));
    assert.equal(reliever.eligible, false);
    assert.equal(reliever.reason, 'budget');
});

test('the last pick only has to fit the remaining points', () => {
    const pool = makePool();
    const { team: almost, drafted } = nearlyDone(pool, 96);
    const lastSp = pool.find(c => c.type === 'pitcher' && (c as PitcherCard).role === 'Starter' && !drafted.has(c.id))!;
    const team = simulatePick(almost, lastSp, 'starterPitcher');   // 16 left, one flex slot open
    drafted.add(lastSp.id);
    const avail = buildAvailablePool(pool, drafted);
    assert.equal(team.pointsRemaining, 16);
    assert.deepEqual(checkEligibility(avail.find(c => c.type === 'hitter')!, team, pool, drafted).buckets, ['benchHitter']);
    assert.equal(checkEligibility(avail.find(c => c.type === 'pitcher' && (c as PitcherCard).role === 'Closer')!, team, pool, drafted).reason, 'budget');
});

test('teamEligibility answers for every card exactly as checkEligibility does', () => {
    const pool = makePool();
    pool.push(pitcher('Starter', 90));
    const { team, drafted } = nearlyDone(pool, 100);
    const all = teamEligibility(team, pool, drafted);
    assert.equal(all.size, pool.length);
    const seen = new Set<string>();
    for (const c of pool) {
        const r = all.get(c.id)!;
        assert.deepEqual(r, checkEligibility(c, team, pool, drafted));
        seen.add(r.eligible ? 'eligible' : r.reason!);
    }
    assert.deepEqual([...seen].sort(), ['budget', 'drafted', 'eligible']);
});

test('valid pick reduces remaining budget (simulatePick)', () => {
    const team = emptyDraftTeam(5000);
    const c = C_ONLY(400);
    const next = simulatePick(team, c, 'starterHitter');
    assert.equal(next.pointsRemaining, 4600);
    assert.deepEqual(next.starterHitters, [c.id]);
    // original is unmutated
    assert.equal(team.pointsRemaining, 5000);
    assert.equal(team.starterHitters.length, 0);
});

test('bench pick uses 1/5 cost', () => {
    const team = emptyDraftTeam(5000);
    const c = C_ONLY(500);
    const next = simulatePick(team, c, 'benchHitter');
    assert.equal(next.pointsRemaining, 4900);
    assert.deepEqual(next.benchHitters, [c.id]);
});

// ---------------------------------------------------------------------------
// Budget lower bound
// ---------------------------------------------------------------------------

test('empty team has positive lower bound', () => {
    const pool = makePool();
    const team = emptyDraftTeam(5000);
    const lb = budgetLowerBound(team, pool, pool);
    // 9 hitters * 80 + 4 sps * 80 + 7 flex * 16 = 720 + 320 + 112 = 1152
    assert.equal(lb, 9 * 80 + 4 * 80 + 7 * Math.ceil(80 / 5));
});

/** Eight drafted starters covering every slot but CF; none can play CF. */
function eightWithoutCentreField(): { starters: HitterCard[]; team: ReturnType<typeof emptyDraftTeam> } {
    const starters = [
        C_ONLY(), SS_ONLY(),
        hitter([{ position: '2B', fielding: 1 }]), hitter([{ position: '3B', fielding: 1 }]),
        hitter([{ position: 'LF', fielding: 0 }]), hitter([{ position: 'RF', fielding: 0 }]),
        hitter([{ position: '1B', fielding: 0 }]), hitter([{ position: '1B', fielding: 0 }]),
    ];
    const team = {
        ...emptyDraftTeam(5000),
        starterHitters: starters.map(h => h.id),
        starterPitchers: Array(4).fill('sp'),
        benchHitters: Array(7).fill('bench'),
    };
    return { starters, team };
}

test('an open lineup slot is priced by position, not by the cheapest hitter of any kind', () => {
    const { starters, team } = eightWithoutCentreField();
    const pool: Card[] = [SS_ONLY(10), C_ONLY(10), CF_ONLY(40), OF_ALL(70)];
    // Only CF is open: the ten-point shortstop and catcher cannot fill it.
    assert.equal(budgetLowerBound(team, pool, [...starters, ...pool]), 40);
    // Once a cheaper centre fielder is on the board, it sets the price.
    const bargain = CF_ONLY(10);
    assert.equal(budgetLowerBound(team, [...pool, bargain], [...starters, ...pool, bargain]), 10);
});

test('open lineup slots are priced as a group: cheap cards for the same slot count once', () => {
    // C, 1B and DH are taken by catcher-only starters, so six position slots
    // are open and each needs its own card.
    const catchers = [C_ONLY(), C_ONLY(), C_ONLY()];
    const team = {
        ...emptyDraftTeam(5000),
        starterHitters: catchers.map(h => h.id),
        starterPitchers: Array(4).fill('sp'),
        benchHitters: Array(7).fill('bench'),
    };
    const pool: Card[] = [
        SS_ONLY(10), SS_ONLY(10), SS_ONLY(10), C_ONLY(10),
        hitter([{ position: '2B', fielding: 1 }], 30),
        hitter([{ position: '3B', fielding: 1 }], 50),
        hitter([{ position: 'LF', fielding: 0 }], 60),
        hitter([{ position: 'RF', fielding: 0 }], 70),
        CF_ONLY(90),
    ];
    // One of the ten-point shortstops, then one card per remaining slot.
    assert.equal(budgetLowerBound(team, pool, [...catchers, ...pool]), 10 + 30 + 50 + 60 + 70 + 90);
});

test('a pick that leaves too little for the position still open is rejected', () => {
    const { starters, team: full } = eightWithoutCentreField();
    // One lineup slot (CF) and one flex slot to go.
    const team = (pointsRemaining: number) => ({ ...full, benchHitters: Array(6).fill('bench'), pointsRemaining });
    const benchBat = SS_ONLY(10);          // costs 2 on the bench
    const pricierBat = SS_ONLY(20);        // costs 4 on the bench
    const centreFielder = CF_ONLY(40);
    const pool: Card[] = [benchBat, pricierBat, SS_ONLY(10), centreFielder, CF_ONLY(60)];
    const all = [...starters, ...pool];
    const drafted = new Set(starters.map(h => h.id));
    const check = (card: Card, points: number) => checkEligibility(card, team(points), all, drafted);

    // 43 points: benching the 20-point bat would leave 39, one short of any
    // centre fielder, though it could be afforded on its own.
    assert.deepEqual(check(pricierBat, 43), { eligible: false, buckets: [], reason: 'budget' });
    assert.deepEqual(check(benchBat, 43), { eligible: true, buckets: ['benchHitter'] });
    assert.deepEqual(check(centreFielder, 43), { eligible: true, buckets: ['starterHitter'] });

    // 42 points is exactly enough for both, in either order.
    assert.deepEqual(check(benchBat, 42), { eligible: true, buckets: ['benchHitter'] });
    assert.deepEqual(check(centreFielder, 42), { eligible: true, buckets: ['starterHitter'] });
});

test('cap relief: with nothing affordable, the cheapest legal completion becomes pickable', () => {
    const { starters, team: full } = eightWithoutCentreField();
    // One lineup slot (CF, 40 at best) and one flex slot (2 at best), 30 points.
    const team = { ...full, benchHitters: Array(6).fill('bench'), pointsRemaining: 30 };
    const benchBat = SS_ONLY(10);
    const pricierBat = SS_ONLY(20);
    const centreFielder = CF_ONLY(40);
    const dearCentreFielder = CF_ONLY(60);
    const reliever = pitcher('Reliever', 10);
    const pool: Card[] = [benchBat, pricierBat, centreFielder, dearCentreFielder, reliever];
    const all = [...starters, ...pool];
    const drafted = new Set(starters.map(h => h.id));

    const results = teamEligibility(team, all, drafted);
    // Cheapest completion is 42 (CF 40 + bench 2); both of its picks are open.
    assert.deepEqual(results.get(centreFielder.id), { eligible: true, buckets: ['starterHitter'], capRelaxed: true });
    assert.deepEqual(results.get(benchBat.id), { eligible: true, buckets: ['benchHitter'], capRelaxed: true });
    // Anything dearer stays closed, and seating still applies.
    assert.deepEqual(results.get(pricierBat.id), { eligible: false, buckets: [], reason: 'budget' });
    assert.deepEqual(results.get(dearCentreFielder.id), { eligible: false, buckets: [], reason: 'budget' });
    assert.deepEqual(results.get(reliever.id), { eligible: false, buckets: [], reason: 'budget' });
    for (const c of pool) assert.deepEqual(checkEligibility(c, team, all, drafted), results.get(c.id));

    // With 42 points the roster fits, so nothing is relaxed.
    const enough = teamEligibility({ ...team, pointsRemaining: 42 }, all, drafted);
    assert.ok([...enough.values()].every(r => !r.capRelaxed));
    assert.equal(enough.get(centreFielder.id)!.eligible, true);
});

test('full team has zero lower bound', () => {
    let team = emptyDraftTeam(5000);
    team = { ...team,
        starterHitters: Array(9).fill('x'),
        starterPitchers: Array(4).fill('x'),
        benchHitters: Array(3).fill('x'),
        reliefPitchers: Array(4).fill('x'),
    };
    assert.equal(budgetLowerBound(team, [], []), 0);
});

