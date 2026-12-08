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
 * cheapest first: no more than STARTER_HITTER_CAP of any one seat mask are
 * ever needed, so the rest of the pool is dropped.
 */
function starterCandidates(poolHitters) {
    const kept = new Map(); // mask -> how many kept so far
    const out = [];
    for (const card of [...poolHitters].sort(byPoints)) {
        const mask = seatMask(card);
        const count = kept.get(mask) || 0;
        if (count >= STARTER_HITTER_CAP) continue;
        kept.set(mask, count + 1);
        out.push({ card, mask });
    }
    return out;
}

/**
 * Cheapest total cost of `need` more starters that can all be seated
 * alongside the hitters `seated` already holds (which it mutates).
 *
 * Sets of hitters that can be seated together form a matroid, so taking the
 * cheapest hitter that still seats, over and over, is optimal - and once a
 * hitter fails to seat, no hitter with the same mask can seat later. If the
 * pool cannot supply `need` starters, what it can supply is priced.
 */
function cheapestSeating(seated, candidates, need) {
    let cost = 0;
    let taken = 0;
    const exhausted = new Set(); // masks that no longer seat
    for (const { card, mask } of candidates) {
        if (taken >= need) break;
        if (exhausted.has(mask)) continue;
        if (!seated.add(card)) { exhausted.add(mask); continue; }
        cost += card.points;
        taken++;
    }
    return cost;
}

function sumCheapest(costs, n) {
    if (n <= 0) return 0;
    const sorted = [...costs].sort((a, b) => a - b);
    let sum = 0;
    for (let i = 0; i < Math.min(n, sorted.length); i++) sum += sorted[i];
    return sum;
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

    const poolHitters = [];
    const spCosts = [];
    const flexCosts = [];
    for (const c of availablePool) {
        if (c.type === 'hitter') {
            poolHitters.push(c);
            flexCosts.push(Math.ceil(c.points / BACKUP_COST_DIVISOR));
        } else if (c.role === 'Starter') {
            spCosts.push(c.points);
        } else {
            flexCosts.push(c.points);
        }
    }

    let lineupCost = 0;
    if (hittersNeeded > 0) {
        const seated = new SlotMatcher();
        for (const starter of getStartingHitterCards(team, allCards)) seated.add(starter);
        lineupCost = cheapestSeating(seated, starterCandidates(poolHitters), hittersNeeded);
    }

    return lineupCost + sumCheapest(spCosts, spsNeeded) + sumCheapest(flexCosts, flexNeeded);
}

// ---------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------

function getStartingHitterCards(team, allCards) {
    const byId = new Map(allCards.map(c => [c.id, c]));
    const out = [];
    for (const id of team.starterHitters) {
        const c = byId.get(id);
        if (c && c.type === 'hitter') out.push(c);
    }
    return out;
}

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

export function checkEligibility(card, team, allCards, drafted, availablePool) {
    if (drafted.has(card.id)) {
        return { eligible: false, buckets: [], reason: 'drafted' };
    }
    const candidateBuckets = openBuckets(card, team);
    if (candidateBuckets.length === 0) {
        return { eligible: false, buckets: [], reason: 'no-bucket' };
    }
    const finalBuckets = [];
    for (const bucket of candidateBuckets) {
        if (bucket === 'starterHitter') {
            const current = getStartingHitterCards(team, allCards);
            const proposed = [...current, card];
            if (!hittersAreAssignable(proposed)) continue;
        }
        const cost = effectiveCost(card, bucket);
        if (cost > team.pointsRemaining) continue;

        const postBudget = team.pointsRemaining - cost;
        const postPool = availablePool.filter(c => c.id !== card.id);
        const postTeam = simulatePick(team, card, bucket);
        const lb = budgetLowerBound(postTeam, postPool, allCards);
        if (lb > postBudget) continue;
        finalBuckets.push(bucket);
    }
    if (finalBuckets.length === 0) {
        const hadStarterReject = candidateBuckets.includes('starterHitter');
        if (candidateBuckets.length === 1 && hadStarterReject) {
            const current = getStartingHitterCards(team, allCards);
            const proposed = [...current, card];
            if (!hittersAreAssignable(proposed)) {
                return { eligible: false, buckets: [], reason: 'matching' };
            }
        }
        return { eligible: false, buckets: [], reason: 'budget' };
    }
    return { eligible: true, buckets: finalBuckets };
}
