/**
 * Pure constraint engine for draft mode. No React, no Supabase, no DOM.
 * Used by the client UI to hide cards that can't legally be picked.
 *
 * Two layers of legality per pick:
 *   1. Hard rules (cheap to check): not drafted, fits an open bucket, fits cost
 *   2. Forward-looking feasibility: bipartite matching for the starting 9
 *      hitter slate, lower-bound budget for completing the roster.
 *
 * The bipartite check is exact. The budget check is a lower bound: it never
 * rejects a pick after which the roster could still be completed, but it can
 * let through one after which it cannot.
 *
 * server/engine/draftConstraints.js is a line-for-line port of this file and
 * the authority on every pick. The two must give identical answers;
 * draftConstraints.parity.test.ts enforces it.
 */

import type { Card, HitterCard, PitcherCard, FieldPosition } from '../types/cards';
import type { DraftBucket, DraftTeamState } from '../types/draft';
import { STARTER_HITTER_CAP, STARTER_PITCHER_CAP, FLEX_CAP } from '../types/draft';
import { canPlayPosition } from '../data/parsePosition';

export interface EligibilityResult {
    eligible: boolean;
    /** Buckets the card may legally fill (starter/bench/SP/RP) for this team. */
    buckets: DraftBucket[];
    /** Why this card is not eligible (only set when eligible=false). */
    reason?: 'drafted' | 'no-bucket' | 'matching' | 'budget';
}

const BACKUP_COST_DIVISOR = 5;

/** Cost the card incurs against the points cap given the bucket it fills. */
export function effectiveCost(card: Card, bucket: DraftBucket): number {
    if (bucket === 'benchHitter') return Math.ceil(card.points / BACKUP_COST_DIVISOR);
    return card.points;
}

/** Number of flex slots already used (bench + relief). */
export function flexUsed(team: DraftTeamState): number {
    return team.benchHitters.length + team.reliefPitchers.length;
}

/** Buckets this card *could* fill given current team capacity. Ignores cost. */
function openBuckets(card: Card, team: DraftTeamState): DraftBucket[] {
    const out: DraftBucket[] = [];
    if (card.type === 'hitter') {
        if (team.starterHitters.length < STARTER_HITTER_CAP) out.push('starterHitter');
        if (flexUsed(team) < FLEX_CAP) out.push('benchHitter');
    } else {
        const pitcher = card as PitcherCard;
        if (pitcher.role === 'Starter') {
            if (team.starterPitchers.length < STARTER_PITCHER_CAP) out.push('starterPitcher');
        } else {
            // Reliever or Closer — both go in flex
            if (flexUsed(team) < FLEX_CAP) out.push('reliefPitcher');
        }
    }
    return out;
}

// ============================================================================
// Bipartite matching for the starting 9 hitter slate
// ============================================================================

/** The 9 starting hitter slot keys (order-independent for matching). */
export const HITTER_SLOTS: readonly string[] = [
    'C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH',
];

/** Whether a hitter card can legally fill a starting hitter slot. */
export function hitterFitsSlot(card: HitterCard, slot: string): boolean {
    if (slot === '1B' || slot === 'DH') return true;          // accept any hitter
    if (slot === 'LF-RF-1' || slot === 'LF-RF-2') {
        return canPlayPosition(card.positions, 'LF-RF');
    }
    return canPlayPosition(card.positions, slot as FieldPosition);
}

/**
 * Incremental matching of hitters to starting slots (augmenting paths; at
 * most 9 x 9, so nothing fancier is warranted). `slotOrder` only changes
 * which seating is found, never whether one exists.
 */
class SlotMatcher {
    readonly slotOrder: readonly string[];
    readonly hitters: HitterCard[] = [];
    /** slot index -> index into hitters (-1 = free) */
    readonly owner: number[];

    constructor(slotOrder: readonly string[] = HITTER_SLOTS) {
        this.slotOrder = slotOrder;
        this.owner = slotOrder.map(() => -1);
    }

    /**
     * Seat one more hitter, moving earlier ones to other slots if needed.
     * Returns false, leaving the seating untouched, when no seat can be freed.
     */
    add(card: HitterCard): boolean {
        this.hitters.push(card);
        if (this.tryAssign(this.hitters.length - 1, this.slotOrder.map(() => false))) return true;
        this.hitters.pop();
        return false;
    }

    private tryAssign(hitterIdx: number, visited: boolean[]): boolean {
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

/** Max number of the given hitters that can be seated in distinct slots. */
export function hitterMatchingSize(hitters: HitterCard[]): number {
    const matcher = new SlotMatcher();
    let matched = 0;
    for (const hitter of hitters) {
        if (matcher.add(hitter)) matched++;
    }
    return matched;
}

/**
 * Whether the given hitter set has a valid full assignment to the 9 slots
 * (or to N slots, if the set has N < 9 hitters). I.e., every hitter can be
 * placed somewhere distinct it's eligible for.
 */
export function hittersAreAssignable(hitters: HitterCard[]): boolean {
    return hitterMatchingSize(hitters) === hitters.length;
}

/**
 * Seat every hitter in a distinct slot it can play. Returns
 * { [slotKey]: cardId }, or null when no such seating exists. Slots earlier
 * in `slotOrder` are preferred.
 */
export function assignHittersToSlots(
    hitters: HitterCard[],
    slotOrder: readonly string[] = HITTER_SLOTS,
): Record<string, string> | null {
    const matcher = new SlotMatcher(slotOrder);
    for (const hitter of hitters) {
        if (!matcher.add(hitter)) return null;
    }
    const seats: Record<string, string> = {};
    matcher.owner.forEach((hitterIdx, s) => {
        if (hitterIdx !== -1) seats[slotOrder[s]] = matcher.hitters[hitterIdx].id;
    });
    return seats;
}

// ============================================================================
// Budget lower bound
// ============================================================================

/** Cheapest first; ids break ties so every run walks the pool in one order. */
function byPoints(a: Card, b: Card): number {
    return a.points - b.points || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Bit i is set when the hitter can fill HITTER_SLOTS[i]. Hitters with equal
 * masks are interchangeable as far as seating goes.
 */
function seatMask(card: HitterCard): number {
    let mask = 0;
    HITTER_SLOTS.forEach((slot, i) => {
        if (hitterFitsSlot(card, slot)) mask |= 1 << i;
    });
    return mask;
}

interface StarterCandidate {
    card: HitterCard;
    mask: number;
}

/**
 * The pool hitters a cheapest completion of the starting nine could use,
 * cheapest first: no more than STARTER_HITTER_CAP of any one seat mask are
 * ever needed, so the rest of the pool is dropped.
 */
function starterCandidates(poolHitters: HitterCard[]): StarterCandidate[] {
    const kept = new Map<number, number>(); // mask -> how many kept so far
    const out: StarterCandidate[] = [];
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
function cheapestSeating(seated: SlotMatcher, candidates: StarterCandidate[], need: number): number {
    let cost = 0;
    let taken = 0;
    const exhausted = new Set<number>(); // masks that no longer seat
    for (const { card, mask } of candidates) {
        if (taken >= need) break;
        if (exhausted.has(mask)) continue;
        if (!seated.add(card)) { exhausted.add(mask); continue; }
        cost += card.points;
        taken++;
    }
    return cost;
}

function sumCheapest(costs: number[], n: number): number {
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
export function budgetLowerBound(
    team: DraftTeamState,
    availablePool: Card[],
    allCards: Card[],
): number {
    const hittersNeeded = STARTER_HITTER_CAP - team.starterHitters.length;
    const spsNeeded = STARTER_PITCHER_CAP - team.starterPitchers.length;
    const flexNeeded = FLEX_CAP - flexUsed(team);

    const poolHitters: HitterCard[] = [];
    const spCosts: number[] = [];
    const flexCosts: number[] = [];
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

// ============================================================================
// Top-level eligibility
// ============================================================================

/** All currently-drafted starting hitters as concrete card objects. */
function getStartingHitterCards(team: DraftTeamState, allCards: Card[]): HitterCard[] {
    const byId = new Map(allCards.map(c => [c.id, c]));
    const out: HitterCard[] = [];
    for (const id of team.starterHitters) {
        const c = byId.get(id);
        if (c && c.type === 'hitter') out.push(c);
    }
    return out;
}

/**
 * Decide whether `card` is a legal next pick for `team`, and if so which
 * buckets it could fill. The caller will narrow the choice via UI prompt
 * (e.g. "starter or bench?") when more than one bucket is returned.
 *
 * @param drafted set of card ids already drafted by *either* team
 * @param availablePool full card pool minus the ids in `drafted`
 *                      (caller computes once per pick to avoid re-filtering)
 */
export function checkEligibility(
    card: Card,
    team: DraftTeamState,
    allCards: Card[],
    drafted: Set<string>,
    availablePool: Card[],
): EligibilityResult {
    if (drafted.has(card.id)) {
        return { eligible: false, buckets: [], reason: 'drafted' };
    }

    const candidateBuckets = openBuckets(card, team);
    if (candidateBuckets.length === 0) {
        return { eligible: false, buckets: [], reason: 'no-bucket' };
    }

    // Bipartite matching check: only relevant if the card might go to
    // starterHitter. Adding a hitter that breaks the existing assignment
    // (e.g. 4th catcher when 1B and DH are already filled by 3 catchers)
    // is illegal even if there's a starter-hitter slot left.
    const finalBuckets: DraftBucket[] = [];
    for (const bucket of candidateBuckets) {
        if (bucket === 'starterHitter') {
            const current = getStartingHitterCards(team, allCards);
            const proposed = [...current, card as HitterCard];
            if (!hittersAreAssignable(proposed)) continue;
        }
        // Budget feasibility: post-pick remaining must be >= lower bound on
        // completing the rest. The pool used for the lower bound excludes
        // the pick itself, since after drafting it can't be redrafted.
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
        // Distinguish matching vs budget for nicer UI messages. Re-derive
        // the dominant reason from the candidate buckets we rejected.
        const hadStarterReject = candidateBuckets.includes('starterHitter');
        // If only the starter-hitter bucket existed and it failed matching, say so.
        if (candidateBuckets.length === 1 && hadStarterReject) {
            const current = getStartingHitterCards(team, allCards);
            const proposed = [...current, card as HitterCard];
            if (!hittersAreAssignable(proposed)) {
                return { eligible: false, buckets: [], reason: 'matching' };
            }
        }
        return { eligible: false, buckets: [], reason: 'budget' };
    }

    return { eligible: true, buckets: finalBuckets };
}

/**
 * Return a hypothetical team state after picking `card` into `bucket`.
 * Pure — does not mutate `team`.
 */
export function simulatePick(
    team: DraftTeamState,
    card: Card,
    bucket: DraftBucket,
): DraftTeamState {
    const cost = effectiveCost(card, bucket);
    const next: DraftTeamState = {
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

/** Convenience: build the available pool from full card list + drafted set. */
export function buildAvailablePool(allCards: Card[], drafted: Set<string>): Card[] {
    return allCards.filter(c => !drafted.has(c.id));
}
