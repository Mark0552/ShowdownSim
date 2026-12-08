/**
 * Server-authoritative draft state machine. Lives outside the play engine
 * (engine/index.js) — drafting is a different state machine from in-game
 * play, with its own actions and transitions.
 *
 * Status flow on the games row:
 *   waiting -> drafting -> setting_lineup -> in_progress (active) -> finished
 * (lineup-mode games skip drafting + setting_lineup.)
 *
 * This module exports:
 *   - initializeDraft(): empty DraftState for a new draft
 *   - applyDraftPick(state, action, allCards): validated pick application
 *   - isDraftComplete(state) / whoseDraftTurn(state)
 *   - buildLineupFromDraftedTeam(team, allCards): default lineup after the draft
 *   - validateSubmittedLineup(lineup, draftTeam, allCards): the gate between
 *     a client-submitted lineup and the play engine
 */

import {
    TOTAL_PICKS_PER_TEAM, HITTER_SLOTS,
    checkEligibility, simulatePick,
    hitterFitsSlot, assignHittersToSlots,
} from './draftConstraints.js';

const POINTS_CAP = 5000;

/**
 * Snake order with home picking 1st overall. Pattern: 1,2,2,1,1,2,2,1,1,...
 * For 40 picks (20/team) the order ends with home as well — see the client's
 * buildSnakeOrder and its tests for the verification.
 */
export function buildSnakeOrder(totalPicks = TOTAL_PICKS_PER_TEAM * 2) {
    const order = [];
    for (let i = 0; i < totalPicks; i++) {
        const pairIndex = Math.floor((i + 1) / 2);
        order.push(pairIndex % 2 === 0 ? 'home' : 'away');
    }
    return order;
}

function emptyTeam() {
    return {
        pointsRemaining: POINTS_CAP,
        starterHitters: [],
        benchHitters: [],
        starterPitchers: [],
        reliefPitchers: [],
    };
}

export function initializeDraft() {
    return {
        type: 'draft',
        pickOrder: buildSnakeOrder(),
        pickIndex: 0,
        home: emptyTeam(),
        away: emptyTeam(),
        picks: [],
    };
}

export function whoseDraftTurn(state) {
    if (isDraftComplete(state)) return null;
    return state.pickOrder[state.pickIndex];
}

export function isDraftComplete(state) {
    return state.pickIndex >= state.pickOrder.length;
}

/**
 * Validate + apply a DRAFT_PICK action. Returns the new state, or throws an
 * Error with a user-readable message.
 *
 * @param state    current draft state
 * @param action   { type: 'DRAFT_PICK', actor: 'home'|'away', cardId, bucket }
 *                 bucket is one of: 'starterHitter' | 'benchHitter'
 *                                 | 'starterPitcher' | 'reliefPitcher'
 *                 The client sends bucket explicitly because the
 *                 starter-vs-bench choice for hitters is a UI prompt — the
 *                 server doesn't infer it.
 * @param allCards full card pool (loaded once at server startup)
 */
export function applyDraftPick(state, action, allCards) {
    if (isDraftComplete(state)) {
        throw new Error('Draft is already complete');
    }
    const expectedActor = whoseDraftTurn(state);
    if (action.actor !== expectedActor) {
        throw new Error(`Not your pick — waiting for ${expectedActor}`);
    }

    const card = allCards.find(c => c.id === action.cardId);
    if (!card) throw new Error(`Unknown card: ${action.cardId}`);

    const team = state[action.actor];
    const result = checkEligibility(card, team, allCards, collectDraftedIds(state));
    if (!result.eligible) {
        throw new Error(`Pick rejected: ${result.reason || 'ineligible'}`);
    }
    if (!result.buckets.includes(action.bucket)) {
        throw new Error(`Bucket '${action.bucket}' not available for this card`);
    }

    const newTeam = simulatePick(team, card, action.bucket);
    const next = {
        ...state,
        [action.actor]: newTeam,
        pickIndex: state.pickIndex + 1,
        picks: [
            ...state.picks,
            {
                pickNumber: state.pickIndex + 1,
                actor: action.actor,
                cardId: card.id,
                bucket: action.bucket,
            },
        ],
    };
    return next;
}

function collectDraftedIds(state) {
    const s = new Set();
    for (const id of state.home.starterHitters) s.add(id);
    for (const id of state.home.benchHitters) s.add(id);
    for (const id of state.home.starterPitchers) s.add(id);
    for (const id of state.home.reliefPitchers) s.add(id);
    for (const id of state.away.starterHitters) s.add(id);
    for (const id of state.away.benchHitters) s.add(id);
    for (const id of state.away.starterPitchers) s.add(id);
    for (const id of state.away.reliefPitchers) s.add(id);
    return s;
}

// ---------------------------------------------------------------------------
// Convert drafted rosters to Team-shaped lineup data for initializeGame.
// Position assignments are a default valid configuration; the post-draft
// set-lineup screen lets each player override before submitting.
// ---------------------------------------------------------------------------

// Seat preference for the default lineup: position-restricted slots first, so
// each hitter lands at a natural position where possible and 1B / DH (which
// accept anyone) take whoever is left. A seating always exists because the
// constraint engine never lets a draft complete with an unseatable nine.
const DEFAULT_SEAT_ORDER = ['C', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', '1B', 'DH'];

/**
 * The image path to store for a card in a submitted lineup. The web client
 * rewrites each card's path to sit under its deployment base (e.g.
 * '/ShowdownSim/cards/...'), which the server cannot derive, so a
 * site-relative prefix in front of the canonical path is kept. Anything else
 * (another host, another file) is replaced by the canonical path.
 */
function submittedImagePath(submitted, canonical) {
    const path = String(canonical || '').replace(/\\/g, '/');
    if (typeof submitted === 'string' && submitted.endsWith(path)) {
        const prefix = submitted.slice(0, submitted.length - path.length);
        if (/^(?:\/(?:[\w.-]+\/)*)?$/.test(prefix)) return submitted;
    }
    return path;
}

/**
 * Validate a player-submitted lineup for a drafted team and rebuild it from
 * the server's own data. Throws an Error with a user-readable message when
 * the submission is not acceptable.
 *
 * The client decides only where its starting hitters play, the batting order
 * and the rotation order. Everything else is taken from the server's record:
 * card data from the pool (a submission cannot alter stats), and starter vs
 * bench from the bucket the card was drafted into (that choice set what the
 * card cost, so it cannot be changed afterwards).
 *
 * `lineup` is sanitised IN PLACE and returned, so a caller that keeps the
 * object it passed in holds the rebuilt lineup too.
 *
 * Required of the submission:
 *   - lineup.slots has one entry per drafted card, no repeats, no others
 *   - each hitter drafted as a starter has a distinct assignedPosition among
 *     the 9 starting slots that the card can play (1B / DH accept anyone)
 *     and a distinct whole-number battingOrder 1..9
 *   - each hitter drafted to the bench has assignedPosition 'bench'
 *   - each starting pitcher has a distinct 'Starter-1'..'Starter-4'
 *   - each relief pitcher has 'Reliever' or 'Closer'
 *   - bench hitters and pitchers have no battingOrder
 */
export function validateSubmittedLineup(lineup, draftTeam, allCards) {
    if (!lineup || !Array.isArray(lineup.slots)) {
        throw new Error('Invalid lineup: missing slots');
    }
    if (lineup.slots.length !== TOTAL_PICKS_PER_TEAM) {
        throw new Error(`Invalid lineup: expected ${TOTAL_PICKS_PER_TEAM} slots, got ${lineup.slots.length}`);
    }

    const bucketOf = new Map();
    for (const id of draftTeam.starterHitters) bucketOf.set(id, 'starterHitter');
    for (const id of draftTeam.benchHitters) bucketOf.set(id, 'benchHitter');
    for (const id of draftTeam.starterPitchers) bucketOf.set(id, 'starterPitcher');
    for (const id of draftTeam.reliefPitchers) bucketOf.set(id, 'reliefPitcher');

    const byId = new Map(allCards.map(c => [c.id, c]));
    const seen = new Set();
    const usedHitterSlots = new Set();
    const usedSpSlots = new Set();
    const usedBattingOrders = new Set();
    const slots = [];

    for (const slot of lineup.slots) {
        const id = slot?.card?.id;
        if (typeof id !== 'string' || !id) throw new Error('Slot missing card.id');
        if (seen.has(id)) throw new Error(`Duplicate card in lineup: ${id}`);
        seen.add(id);

        const bucket = bucketOf.get(id);
        if (!bucket) throw new Error(`Card is not on your drafted roster: ${id}`);
        const card = byId.get(id);
        if (!card) throw new Error(`Unknown card: ${id}`);

        let pos = slot.assignedPosition;
        const battingOrder = slot.battingOrder ?? null;

        if (bucket === 'starterHitter') {
            if (pos === 'bench') {
                throw new Error(`${card.name} was drafted as a starter and cannot be moved to the bench`);
            }
            if (!HITTER_SLOTS.includes(pos)) {
                throw new Error(`Hitter ${card.name} has invalid slot '${pos}'`);
            }
            if (usedHitterSlots.has(pos)) throw new Error(`Slot '${pos}' assigned twice`);
            usedHitterSlots.add(pos);
            if (!hitterFitsSlot(card, pos)) {
                throw new Error(`${card.name} cannot play ${pos.replace(/-\d$/, '')}`);
            }
            if (!Number.isInteger(battingOrder) || battingOrder < 1 || battingOrder > 9) {
                throw new Error(`Starter hitter ${card.name} needs batting order 1-9`);
            }
            if (usedBattingOrders.has(battingOrder)) {
                throw new Error(`Batting order ${battingOrder} assigned twice`);
            }
            usedBattingOrders.add(battingOrder);
        } else if (bucket === 'benchHitter') {
            if (pos !== 'bench') {
                throw new Error(`${card.name} was drafted to the bench and cannot start`);
            }
            if (battingOrder !== null) throw new Error('Bench hitters must have null battingOrder');
        } else {
            if (bucket === 'starterPitcher') {
                if (typeof pos !== 'string' || !/^Starter-[1-4]$/.test(pos)) {
                    throw new Error(`SP ${card.name} needs slot Starter-1..4 (got '${pos}')`);
                }
                if (usedSpSlots.has(pos)) throw new Error(`Slot '${pos}' assigned twice`);
                usedSpSlots.add(pos);
            } else {
                if (pos !== 'Reliever' && pos !== 'Closer') {
                    throw new Error(`Relief pitcher ${card.name} needs slot 'Reliever' or 'Closer' (got '${pos}')`);
                }
                pos = card.role === 'Closer' ? 'Closer' : 'Reliever';
            }
            if (battingOrder !== null) throw new Error('Pitchers must have null battingOrder');
        }

        slots.push({
            // A deep copy: the pool's card objects are shared by every game.
            card: {
                ...structuredClone(card),
                imagePath: submittedImagePath(slot.card.imagePath, card.imagePath),
            },
            assignedPosition: pos,
            battingOrder,
            isBackup: bucket === 'benchHitter',
        });
    }

    // Every slot is a distinct card from the roster, so equal sizes mean the
    // whole roster is present.
    if (seen.size !== bucketOf.size) {
        throw new Error('Lineup card set does not match drafted card set');
    }

    const name = typeof lineup.name === 'string' && lineup.name.trim()
        ? lineup.name.trim().slice(0, 60)
        : 'Drafted Team';
    for (const key of Object.keys(lineup)) delete lineup[key];
    lineup.name = name;
    lineup.slots = slots;
    lineup.rules = 'AL';
    return lineup;
}

/**
 * Build a Team-shaped lineup object (matches game/src/types/team.ts) from
 * a drafted team's card lists.
 *   { name, slots: [{ card, assignedPosition, battingOrder, isBackup }], rules }
 *
 * - assignedPosition: result of greedy bipartite matching for the 9 starting
 *   hitters, 'Starter-1..4' for SPs, 'Reliever' or 'Closer' by role for RPs,
 *   'bench' for bench hitters.
 * - battingOrder: 1..9 in pick order for starting hitters; null for everyone
 *   else. Players will reorder on the post-draft screen.
 * - isBackup: true only for bench hitters.
 *
 * The `name` defaults to "Drafted Team"; the player can rename later in
 * the set-lineup screen.
 */
export function buildLineupFromDraftedTeam(team, allCards, defaultName = 'Drafted Team') {
    const byId = new Map(allCards.map(c => [c.id, c]));

    const starterHitterCards = team.starterHitters.map(id => byId.get(id)).filter(Boolean);
    const benchHitterCards   = team.benchHitters.map(id => byId.get(id)).filter(Boolean);
    const sps                = team.starterPitchers.map(id => byId.get(id)).filter(Boolean);
    const rps                = team.reliefPitchers.map(id => byId.get(id)).filter(Boolean);

    const positionAssignment = assignHittersToSlots(starterHitterCards, DEFAULT_SEAT_ORDER) || {};

    const slots = [];

    // Starting hitters — give each a batting order 1..9 in draft pick order
    starterHitterCards.forEach((card, idx) => {
        // Find the assigned slot for this card by matching ids
        let assigned = null;
        for (const [slot, cardId] of Object.entries(positionAssignment)) {
            if (cardId === card.id) { assigned = slot; break; }
        }
        // Fallback to 'DH' if matching failed (shouldn't happen)
        slots.push({
            card,
            assignedPosition: assigned || 'DH',
            battingOrder: idx + 1,
            isBackup: false,
        });
    });

    // Starting pitchers — Starter-1..4 in pick order
    sps.forEach((card, idx) => {
        slots.push({
            card,
            assignedPosition: `Starter-${idx + 1}`,
            battingOrder: null,
            isBackup: false,
        });
    });

    // Relief pitchers — by their role (Closer or Reliever)
    rps.forEach(card => {
        slots.push({
            card,
            assignedPosition: card.role === 'Closer' ? 'Closer' : 'Reliever',
            battingOrder: null,
            isBackup: false,
        });
    });

    // Bench hitters
    benchHitterCards.forEach(card => {
        slots.push({
            card,
            assignedPosition: 'bench',
            battingOrder: null,
            isBackup: true,
        });
    });

    return { name: defaultName, slots, rules: 'AL' };
}
