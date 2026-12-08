/**
 * Server-side port of game/src/logic/draftConstraints.ts. Keep these two
 * files structurally identical so fixes can be ported back and forth; the
 * client's draftConstraints.parity.test.ts runs both over the real pool and
 * fails on any difference.
 *
 * The server is the authority — every draft_pick action is re-validated
 * here against the same logic the client uses to grey out cards. The
 * client's filter is a UX hint; this is the gate.
 */

export const STARTER_HITTER_CAP = 9;
export const STARTER_PITCHER_CAP = 4;
export const FLEX_CAP = 7;
export const TOTAL_PICKS_PER_TEAM = STARTER_HITTER_CAP + STARTER_PITCHER_CAP + FLEX_CAP; // 20

const BACKUP_COST_DIVISOR = 5;
export const HITTER_SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH'];

// ---------------------------------------------------------------------------
// Position parsing — server has its own parsed cards (see init.js). The
// `card.positions` shape on the server is the same as the client's
// ParsedPosition[]: an array of { position, fielding } entries.
// ---------------------------------------------------------------------------

function canPlayPosition(positions, target) {
    if (!Array.isArray(positions)) return false;
    if (target === 'LF-RF') {
        return positions.some(p => p.position === 'LF' || p.position === 'RF');
    }
    return positions.some(p => p.position === target);
}

export function hitterFitsSlot(card, slot) {
    if (slot === '1B' || slot === 'DH') return true;
    if (slot === 'LF-RF-1' || slot === 'LF-RF-2') {
        return canPlayPosition(card.positions, 'LF-RF');
    }
    return canPlayPosition(card.positions, slot);
}

// ---------------------------------------------------------------------------
// Bipartite matching for the starting 9 hitter slate
// ---------------------------------------------------------------------------

/**
 * Incremental matching of hitters to starting slots (augmenting paths; at
 * most 9 x 9, so nothing fancier is warranted). `slotOrder` only changes
 * which seating is found, never whether one exists.
 */
class SlotMatcher {
    constructor(slotOrder = HITTER_SLOTS) {
        this.slotOrder = slotOrder;
        this.hitters = [];
        this.owner = slotOrder.map(() => -1); // slot index -> index into hitters
    }

    clone() {
        const copy = new SlotMatcher(this.slotOrder);
        copy.hitters = [...this.hitters];
        copy.owner = [...this.owner];
        return copy;
    }

    /**
     * Seat one more hitter, moving earlier ones to other slots if needed.
     * Returns false, leaving the seating untouched, when no seat can be freed.
     */
    add(card) {
        this.hitters.push(card);
        if (this.tryAssign(this.hitters.length - 1, this.slotOrder.map(() => false))) return true;
        this.hitters.pop();
        return false;
    }

    tryAssign(hitterIdx, visited) {
        for (let s = 0; s < this.slotOrder.length; s++) {
            if (visited[s]) continue;
            if (!hitterFitsSlot(this.hitters[hitterIdx], this.slotOrder[s])) continue;
            visited[s] = true;
            const occupant = this.owner[s];
            if (occupant === -1 || this.tryAssign(occupant, visited)) {
                this.owner[s] = hitterIdx;
                return true;
            }
        }
        return false;
    }
}

export function hitterMatchingSize(hitters) {
    const matcher = new SlotMatcher();
    let matched = 0;
    for (const hitter of hitters) {
        if (matcher.add(hitter)) matched++;
    }
    return matched;
}

export function hittersAreAssignable(hitters) {
    return hitterMatchingSize(hitters) === hitters.length;
}

/**
 * Seat every hitter in a distinct slot it can play. Returns
 * { [slotKey]: cardId }, or null when no such seating exists. Slots earlier
 * in `slotOrder` are preferred.
 */
export function assignHittersToSlots(hitters, slotOrder = HITTER_SLOTS) {
    const matcher = new SlotMatcher(slotOrder);
    for (const hitter of hitters) {
        if (!matcher.add(hitter)) return null;
    }
    const seats = {};
    matcher.owner.forEach((hitterIdx, s) => {
        if (hitterIdx !== -1) seats[slotOrder[s]] = matcher.hitters[hitterIdx].id;
    });
    return seats;
}

// ---------------------------------------------------------------------------
// Cost / capacity
// ---------------------------------------------------------------------------

export function effectiveCost(card, bucket) {
    if (bucket === 'benchHitter') return Math.ceil(card.points / BACKUP_COST_DIVISOR);
    return card.points;
}

export function flexUsed(team) {
    return team.benchHitters.length + team.reliefPitchers.length;
}

function openBuckets(card, team) {
    const out = [];
    if (card.type === 'hitter') {
        if (team.starterHitters.length < STARTER_HITTER_CAP) out.push('starterHitter');
        if (flexUsed(team) < FLEX_CAP) out.push('benchHitter');
    } else {
        if (card.role === 'Starter') {
            if (team.starterPitchers.length < STARTER_PITCHER_CAP) out.push('starterPitcher');
        } else {
            if (flexUsed(team) < FLEX_CAP) out.push('reliefPitcher');
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// Budget lower bound
// ---------------------------------------------------------------------------

/** Cheapest first; ids break ties so every run walks the pool in one order. */
function byPoints(a, b) {
    return a.points - b.points || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Bit i is set when the hitter can fill HITTER_SLOTS[i]. Hitters with equal
 * masks are interchangeable as far as seating goes.
 */
function seatMask(card) {
    let mask = 0;
    HITTER_SLOTS.forEach((slot, i) => {
        if (hitterFitsSlot(card, slot)) mask |= 1 << i;
    });
    return mask;
}

/**
 * The pool hitters a cheapest completion of the starting nine could use,
 * cheapest first. At most STARTER_HITTER_CAP of any one seat mask are ever
 * needed; one more is kept so the list still suffices with one card excluded.
 */
function starterCandidates(poolHitters) {
    const kept = new Map(); // mask -> how many kept so far
    const out = [];
    for (const card of [...poolHitters].sort(byPoints)) {
        const mask = seatMask(card);
        const count = kept.get(mask) || 0;
        if (count > STARTER_HITTER_CAP) continue;
        kept.set(mask, count + 1);
        out.push({ card, mask });
    }
    return out;
}

/**
 * Cheapest `need` more starters that can all be seated alongside the hitters
 * `seated` already holds (which it mutates), never using the card
 * `excludeId`. Returns { cost, used } where `used` holds the chosen ids.
 *
 * Sets of hitters that can be seated together form a matroid, so taking the
 * cheapest hitter that still seats, over and over, is optimal - and once a
 * hitter fails to seat, no hitter with the same mask can seat later. If the
 * pool cannot supply `need` starters, what it can supply is priced.
 */
function cheapestSeating(seated, candidates, need, excludeId) {
    const used = new Set();
    const exhausted = new Set(); // masks that no longer seat
    let cost = 0;
    for (const { card, mask } of candidates) {
        if (used.size >= need) break;
        if (card.id === excludeId || exhausted.has(mask)) continue;
        if (!seated.add(card)) { exhausted.add(mask); continue; }
        cost += card.points;
        used.add(card.id);
    }
    return { cost, used };
}

/**
 * Sum of the `n` smallest entries of an ascending list, after taking out one
 * entry equal to `gone` (null: take nothing out).
 */
function sumCheapestWithout(sortedCosts, n, gone) {
    let sum = 0;
    let taken = 0;
    let removed = gone === null;
    for (const cost of sortedCosts) {
        if (taken >= n) break;
        if (!removed && cost === gone) { removed = true; continue; }
        sum += cost;
        taken++;
    }
    return sum;
}

function benchCost(card) {
    return Math.ceil(card.points / BACKUP_COST_DIVISOR);
}

/** What each kind of open slot can draw on, costs ascending. */
function partitionPool(availablePool) {
    const poolHitters = [];
    const spCosts = [];
    const flexCosts = [];
    for (const c of availablePool) {
        if (c.type === 'hitter') {
            poolHitters.push(c);
            flexCosts.push(benchCost(c));
        } else if (c.role === 'Starter') {
            spCosts.push(c.points);
        } else {
            flexCosts.push(c.points);
        }
    }
    spCosts.sort((a, b) => a - b);
    flexCosts.sort((a, b) => a - b);
    return { poolHitters, spCosts, flexCosts };
}

function getStartingHitterCards(team, allCards) {
    const byId = new Map(allCards.map(c => [c.id, c]));
    const out = [];
    for (const id of team.starterHitters) {
        const c = byId.get(id);
        if (c && c.type === 'hitter') out.push(c);
    }
    return out;
}

function seatStarters(team, allCards) {
    const seated = new SlotMatcher();
    for (const starter of getStartingHitterCards(team, allCards)) seated.add(starter);
    return seated;
}

/**
 * Lower bound on the points needed to fill the team's remaining slots from
 * `availablePool` (everything not yet drafted):
 *   - open lineup slots: the cheapest hitters that can actually be seated
 *     next to the starters already drafted (exact for the lineup on its own);
 *   - open rotation slots: the cheapest SPs;
 *   - open flex slots: the cheapest of a hitter at bench cost or an RP/CL.
 * A hitter may be counted both as a starter and as a bench bat; that only
 * makes the bound smaller, so it never rejects a completable roster.
 *
 * `allCards` resolves the team's drafted starter ids to cards.
 */
export function budgetLowerBound(team, availablePool, allCards) {
    const hittersNeeded = STARTER_HITTER_CAP - team.starterHitters.length;
    const spsNeeded = STARTER_PITCHER_CAP - team.starterPitchers.length;
    const flexNeeded = FLEX_CAP - flexUsed(team);
    const { poolHitters, spCosts, flexCosts } = partitionPool(availablePool);

    const lineupCost = hittersNeeded > 0
        ? cheapestSeating(seatStarters(team, allCards), starterCandidates(poolHitters), hittersNeeded, null).cost
        : 0;
    return lineupCost
        + sumCheapestWithout(spCosts, spsNeeded, null)
        + sumCheapestWithout(flexCosts, flexNeeded, null);
}

// ---------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------

export function simulatePick(team, card, bucket) {
    const cost = effectiveCost(card, bucket);
    const next = {
        pointsRemaining: team.pointsRemaining - cost,
        starterHitters: [...team.starterHitters],
        benchHitters: [...team.benchHitters],
        starterPitchers: [...team.starterPitchers],
        reliefPitchers: [...team.reliefPitchers],
    };
    switch (bucket) {
        case 'starterHitter':  next.starterHitters.push(card.id); break;
        case 'benchHitter':    next.benchHitters.push(card.id); break;
        case 'starterPitcher': next.starterPitchers.push(card.id); break;
        case 'reliefPitcher':  next.reliefPitchers.push(card.id); break;
    }
    return next;
}

export function buildAvailablePool(allCards, drafted) {
    return allCards.filter(c => !drafted.has(c.id));
}

/**
 * Everything an eligibility check needs that depends only on the team and the
 * pool, worked out once so that checking the whole pool costs little more
 * than checking one card. Per card, the budget bound after the pick is the
 * bound of the current state with that one card taken out, which the cached
 * pieces answer without re-sorting or re-seating anything:
 *   - `lineup`: cheapest completion of the lineup as it stands; it is still
 *     the answer for any pick that neither adds a starter nor is one of the
 *     cards it uses;
 *   - `asStarter`: the same for "one more starter with this seat mask",
 *     filled in on demand (hitters with equal masks seat identically).
 */
function createEligibilityContext(team, allCards, drafted) {
    const { poolHitters, spCosts, flexCosts } = partitionPool(buildAvailablePool(allCards, drafted));
    const seated = seatStarters(team, allCards);
    const candidates = starterCandidates(poolHitters);
    const hittersNeeded = STARTER_HITTER_CAP - team.starterHitters.length;
    return {
        team, drafted, seated, candidates, spCosts, flexCosts,
        hittersNeeded,
        spsNeeded: STARTER_PITCHER_CAP - team.starterPitchers.length,
        flexNeeded: FLEX_CAP - flexUsed(team),
        lineup: cheapestSeating(seated.clone(), candidates, hittersNeeded, null),
        asStarter: new Map(),
    };
}

/**
 * What drafting a hitter with `card`'s seat mask as a starter does: whether
 * it can be seated, and the cheapest completion of the rest of the lineup.
 */
function starterOutlook(ctx, card) {
    const mask = seatMask(card);
    let outlook = ctx.asStarter.get(mask);
    if (!outlook) {
        const seated = ctx.seated.clone();
        const fits = seated.add(card);
        outlook = {
            fits,
            seated,
            lineup: fits ? cheapestSeating(seated.clone(), ctx.candidates, ctx.hittersNeeded - 1, null) : null,
        };
        ctx.asStarter.set(mask, outlook);
    }
    return outlook;
}

/** budgetLowerBound for the state after `card` is drafted into `bucket`. */
function lowerBoundAfter(ctx, card, bucket) {
    let lineup;
    if (bucket === 'starterHitter') {
        const outlook = starterOutlook(ctx, card);
        // The cached completion stands unless it spends this very card.
        lineup = outlook.lineup.used.has(card.id)
            ? cheapestSeating(outlook.seated.clone(), ctx.candidates, ctx.hittersNeeded - 1, card.id)
            : outlook.lineup;
    } else if (ctx.lineup.used.has(card.id)) {
        lineup = cheapestSeating(ctx.seated.clone(), ctx.candidates, ctx.hittersNeeded, card.id);
    } else {
        lineup = ctx.lineup;
    }

    // The card leaves whichever cost list it was priced in.
    let spGone = null;
    let flexGone = null;
    if (card.type === 'hitter') flexGone = benchCost(card);
    else if (card.role === 'Starter') spGone = card.points;
    else flexGone = card.points;

    const fillsFlex = bucket === 'benchHitter' || bucket === 'reliefPitcher';
    return lineup.cost
        + sumCheapestWithout(ctx.spCosts, ctx.spsNeeded - (bucket === 'starterPitcher' ? 1 : 0), spGone)
        + sumCheapestWithout(ctx.flexCosts, ctx.flexNeeded - (fillsFlex ? 1 : 0), flexGone);
}

function eligibilityIn(ctx, card) {
    const { team } = ctx;
    if (ctx.drafted.has(card.id)) {
        return { eligible: false, buckets: [], reason: 'drafted' };
    }
    const candidateBuckets = openBuckets(card, team);
    if (candidateBuckets.length === 0) {
        return { eligible: false, buckets: [], reason: 'no-bucket' };
    }
    const finalBuckets = [];
    let unseatable = false;
    for (const bucket of candidateBuckets) {
        if (bucket === 'starterHitter' && !starterOutlook(ctx, card).fits) {
            unseatable = true;
            continue;
        }
        const cost = effectiveCost(card, bucket);
        if (cost > team.pointsRemaining) continue;
        if (lowerBoundAfter(ctx, card, bucket) > team.pointsRemaining - cost) continue;
        finalBuckets.push(bucket);
    }
    if (finalBuckets.length === 0) {
        // 'matching' only when the lineup was the card's one option and it cannot be seated.
        const reason = candidateBuckets.length === 1 && unseatable ? 'matching' : 'budget';
        return { eligible: false, buckets: [], reason };
    }
    return { eligible: true, buckets: finalBuckets };
}

/**
 * Cap relief. When no card fits under the team's remaining points, its draft
 * would stall for good: every pick is rejected and the team can never reach
 * 20 cards. This happens when the opponent drafts the last affordable card
 * for a slot between two of the team's turns (the budget check can only
 * vouch for the pool as it stands), or through the looseness of the bound.
 *
 * Instead the cap gives way by as little as possible: the picks that keep the
 * projected total spend lowest become legal and are flagged `capRelaxed`.
 * Bucket limits and lineup seating still apply, and a team with any pick
 * under the cap gets no relief.
 */
function relaxCap(ctx, allCards, results) {
    const options = [];
    let lowest = Infinity;
    for (const card of allCards) {
        if (ctx.drafted.has(card.id)) continue;
        for (const bucket of openBuckets(card, ctx.team)) {
            if (bucket === 'starterHitter' && !starterOutlook(ctx, card).fits) continue;
            const total = effectiveCost(card, bucket) + lowerBoundAfter(ctx, card, bucket);
            if (total < lowest) lowest = total;
            options.push({ card, bucket, total });
        }
    }
    for (const { card, bucket, total } of options) {
        if (total !== lowest) continue;
        const result = results.get(card.id);
        if (result.capRelaxed) result.buckets.push(bucket);
        else results.set(card.id, { eligible: true, buckets: [bucket], capRelaxed: true });
    }
}

function poolEligibility(ctx, allCards) {
    const results = new Map();
    let anyEligible = false;
    for (const card of allCards) {
        const result = eligibilityIn(ctx, card);
        if (result.eligible) anyEligible = true;
        results.set(card.id, result);
    }
    if (!anyEligible) relaxCap(ctx, allCards, results);
    return results;
}

/**
 * Whether `card` is a legal next pick for `team`, and which buckets it may
 * fill. `drafted` holds the ids taken by either team.
 */
export function checkEligibility(card, team, allCards, drafted) {
    const ctx = createEligibilityContext(team, allCards, drafted);
    const result = eligibilityIn(ctx, card);
    // Only a budget rejection can be lifted by cap relief, and whether relief
    // applies depends on the whole pool.
    if (result.eligible || result.reason !== 'budget') return result;
    return poolEligibility(ctx, allCards).get(card.id);
}

/** checkEligibility for every card in `allCards`, keyed by card id. */
export function teamEligibility(team, allCards, drafted) {
    return poolEligibility(createEligibilityContext(team, allCards, drafted), allCards);
}
