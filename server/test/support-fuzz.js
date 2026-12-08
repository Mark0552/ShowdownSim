/**
 * Random-play driver with substitutions, on top of atbat-fuzz.js.
 *
 * atbat-fuzz.js plays whole games of random legal actions but leaves out
 * pinch hitters, pinch runners and defensive changes, because those can force
 * the defense-setup editor and that needs an alignment the engine will accept.
 * This driver adds them: `solveAlignment` finds such an alignment, and
 * `playGameWithSubs` plays a game in which the offense pinch-hits and
 * pinch-runs and the defense re-aligns and substitutes, checking the
 * at-bat invariants (checkInvariants) plus roster invariants of its own
 * after every action.
 */

import assert from 'node:assert/strict';
import { processAction, initializeGame, allCards, HOME, AWAY } from './helpers.js';
import { legalActions, checkInvariants, mulberry32, randomLineup, STEAL_STRICT } from './atbat-fuzz.js';
import { __setRollQueue, __rollQueueLength } from '../engine/dice.js';
import { validPossible, cardCanPlaySlotNatively } from '../engine/defense.js';
import { computeFieldingTotals, getFieldingFromSlot } from '../engine/fielding.js';

const FIELD_SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH'];
const NATIVE_SLOTS = ['C', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF'];
const BASES = ['first', 'second', 'third'];
const DICE_PER_ACTION = 4;

const pick = (rand, list) => list[Math.floor(rand() * list.length)];

function shuffled(rand, list) {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

/** The backup-entry rule, stated independently of the engine's own copy. */
function backupsMayEnter(state, isHomeTeam) {
    return state.inning >= 7 || (isHomeTeam && state.inning === 6 && state.halfInning === 'bottom');
}

const sides = (state) => (state.halfInning === 'top'
    ? { bat: 'awayTeam', field: 'homeTeam' }
    : { bat: 'homeTeam', field: 'awayTeam' });

const eligibleBench = (state, teamKey) =>
    state[teamKey].bench.filter(p => !p.isBackup || backupsMayEnter(state, teamKey === 'homeTeam'));

/**
 * A lineup with a deeper, partly non-backup bench than the default two
 * backups, so substitutions happen in every part of the game.
 */
export function lineupWithBench(rand) {
    const data = randomLineup(rand);
    const names = new Set(data.slots.map(s => s.card.name));
    const spare = allCards().filter(c => c.type === 'hitter' && !names.has(c.name));
    const slots = data.slots.map(s => (s.assignedPosition === 'bench' ? { ...s, isBackup: rand() < 0.5 } : s));
    for (let i = 0; i < 3; i++) {
        const card = pick(rand, spare.filter(c => !names.has(c.name)));
        names.add(card.name);
        slots.push({ card, assignedPosition: 'bench', battingOrder: null, isBackup: rand() < 0.5 });
    }
    return { ...data, slots };
}

/**
 * An alignment { slotKey: cardId } for the team in the field that
 * DEFENSE_SETUP_COMMIT accepts. When the lineup plus the bench players who
 * may enter can cover every position natively, the engine insists on such an
 * arrangement, so one is searched for (current players first, unless `rand`
 * says to mix it up); otherwise any arrangement is legal and the current
 * one is returned.
 */
export function solveAlignment(state, rand, mixItUp = false) {
    const { field } = sides(state);
    const team = state[field];
    const pool = [...team.lineup, ...eligibleBench(state, field)];
    const current = Object.fromEntries(team.lineup.map(p => [p.assignedPosition, p.cardId]));
    if (!validPossible(pool)) return current;

    const inLineup = new Set(team.lineup.map(p => p.cardId));
    const preference = (slot, cards) => {
        if (mixItUp) return shuffled(rand, cards);
        const rank = (c) => (c.cardId === current[slot] ? 0 : inLineup.has(c.cardId) ? 1 : 2);
        return [...cards].sort((a, b) => rank(a) - rank(b));
    };

    const chosen = {};
    const used = new Set();
    const assign = (i) => {
        if (i === NATIVE_SLOTS.length) return true;
        const slot = NATIVE_SLOTS[i];
        const candidates = pool.filter(c => !used.has(c.cardId) && cardCanPlaySlotNatively(c, slot));
        for (const card of preference(slot, candidates)) {
            chosen[slot] = card.cardId;
            used.add(card.cardId);
            if (assign(i + 1)) return true;
            used.delete(card.cardId);
        }
        delete chosen[slot];
        return false;
    };
    assert.ok(assign(0), 'validPossible said a native arrangement exists');
    // First base and DH take anybody: whoever is left, current players first.
    for (const slot of ['1B', 'DH']) {
        const card = preference(slot, pool.filter(c => !used.has(c.cardId)))[0];
        chosen[slot] = card.cardId;
        used.add(card.cardId);
    }
    return chosen;
}

/** legalActions plus substitutions and defensive changes. */
export function legalActionsWithSubs(state, rand, options = {}) {
    const { bat, field } = sides(state);

    if (state.phase === 'defense_setup') {
        return [{ action: { type: 'DEFENSE_SETUP_COMMIT', alignment: solveAlignment(state, rand, rand() < 0.3) }, weight: 1 }];
    }

    const out = legalActions(state, options);
    const add = (action, weight) => out.push({ action, weight });

    if (state.phase === 'pre_atbat') {
        const offense = state[bat];
        for (const sub of eligibleBench(state, bat)) {
            add({ type: 'PINCH_HIT', benchCardId: sub.cardId, lineupIndex: offense.currentBatterIndex }, 0.3);
            // The pinch-hit menu lets the user pick any lineup spot.
            add({ type: 'PINCH_HIT', benchCardId: sub.cardId, lineupIndex: Math.floor(rand() * 9) }, 0.15);
            for (const base of BASES) {
                if (state.bases[base]) add({ type: 'PINCH_RUN', base, benchCardId: sub.cardId }, 0.5);
            }
        }
    }

    if (state.phase === 'defense_sub') {
        add({ type: 'DEFENSE_SETUP_COMMIT', alignment: solveAlignment(state, rand, rand() < 0.6) }, 0.3);
        // The two older single-step actions the server still accepts.
        const [slotA, slotB] = shuffled(rand, FIELD_SLOTS);
        add({ type: 'POSITION_SWAP', slotA, slotB }, 0.08);
        for (const sub of eligibleBench(state, field)) {
            const action = { type: 'DEFENSIVE_SUB', benchCardId: sub.cardId, position: pick(rand, FIELD_SLOTS) };
            if (rand() < 0.3) action.lineupSlot = Math.floor(rand() * 9);
            add(action, 0.08);
        }
    }
    return out;
}

function chooseAction(rand, options) {
    const total = options.reduce((n, o) => n + o.weight, 0);
    let r = rand() * total;
    for (const o of options) {
        r -= o.weight;
        if (r < 0) return o.action;
    }
    return options[options.length - 1].action;
}

/** Everything that must hold for each team's roster after any action. */
export function checkRosters(state, initialHitters) {
    for (const key of ['homeTeam', 'awayTeam']) {
        const team = state[key];
        const lineupIds = team.lineup.map(p => p.cardId);
        assert.equal(team.lineup.length, 9, `${key} lineup size`);
        assert.equal(new Set(lineupIds).size, 9, `${key} has a player in the lineup twice`);
        assert.deepEqual(team.lineup.map(p => p.assignedPosition).sort(), [...FIELD_SLOTS].sort(),
            `${key} lineup does not cover each position once`);

        const benchIds = team.bench.map(p => p.cardId);
        const gone = new Set(team.usedPlayers);
        for (const id of lineupIds) {
            assert.ok(!benchIds.includes(id), `${key}: ${id} is in the lineup and on the bench`);
            assert.ok(!gone.has(id), `${key}: ${id} left the game and is in the lineup`);
        }
        for (const id of benchIds) assert.ok(!gone.has(id), `${key}: ${id} left the game and is on the bench`);
        const goneHitters = [...gone].filter(id => team.archivedPlayers[id]?.type === 'hitter');
        assert.equal(lineupIds.length + benchIds.length + goneHitters.length, initialHitters[key],
            `${key}: a hitter appeared or disappeared`);
        for (const id of gone) assert.ok(team.archivedPlayers[id], `${key}: ${id} left without being archived`);

        // Derived fielding data follows the lineup.
        for (const p of team.lineup) {
            assert.equal(team.fieldingAt[p.assignedPosition], p.cardId, `${key} fieldingAt.${p.assignedPosition}`);
            const raw = getFieldingFromSlot(p.positions || [], p.assignedPosition);
            const catching = p.assignedPosition === 'C';
            assert.equal(p.fielding, catching ? 0 : raw, `${key} ${p.assignedPosition} fielding`);
            assert.equal(p.arm, catching ? raw : 0, `${key} ${p.assignedPosition} arm`);
        }
        assert.equal(team.fieldingAt.P, team.pitcher.cardId, `${key} fieldingAt.P`);
        const totals = computeFieldingTotals(team.lineup);
        assert.equal(team.totalInfieldFielding, totals.totalInfieldFielding, `${key} infield total`);
        assert.equal(team.totalOutfieldFielding, totals.totalOutfieldFielding, `${key} outfield total`);
        assert.equal(team.catcherArm, totals.catcherArm, `${key} catcher arm`);
        for (const p of [...team.lineup, ...team.bench, ...team.bullpen, team.pitcher]) {
            assert.equal(team.roster[p.cardId]?.cardId, p.cardId, `${key} roster is missing ${p.cardId}`);
        }
        for (const id of gone) assert.ok(team.roster[id], `${key} roster lost ${id}`);
    }
}

/**
 * Play one seeded game with substitutions to the end. Returns { state,
 * actions }. Throws on the first invariant violation, naming the seed and
 * the action. options.onAction(prev, action, next) sees every action.
 */
export function playGameWithSubs(seed, options = {}) {
    const { maxActions = 6000 } = options;
    const strict = { ...STEAL_STRICT, ...options };
    const rand = mulberry32(seed);
    let state = initializeGame(lineupWithBench(rand), lineupWithBench(rand), HOME, AWAY);
    const initialHitters = {};
    for (const key of ['homeTeam', 'awayTeam']) initialHitters[key] = state[key].lineup.length + state[key].bench.length;
    // The shape checkInvariants keeps its running totals in (see newTracker
    // in atbat-fuzz.js, which is not exported).
    const tracker = {
        orderOffset: { homeTeam: 0, awayTeam: 0 },
        outsInField: { homeTeam: 0, awayTeam: 0 },
        responsible: {},
    };
    let actions = 0;

    try {
        while (!state.isOver) {
            if (++actions > maxActions) throw new Error(`no result after ${maxActions} actions`);
            const offered = legalActionsWithSubs(state, rand, strict);
            if (offered.length === 0) throw new Error(`no action offered in phase ${state.phase}`);
            const action = chooseAction(rand, offered);
            __setRollQueue(Array.from({ length: DICE_PER_ACTION }, () => Math.floor(rand() * 20) + 1));
            let next;
            try {
                next = processAction(state, action);
            } catch (err) {
                err.message = `engine threw on ${JSON.stringify(action)} in phase ${state.phase}: ${err.message}`;
                throw err;
            }
            const diceUsed = DICE_PER_ACTION - __rollQueueLength();
            try {
                // A pinch runner inherits the pitcher responsible for the
                // runner he replaces; tell the tracker he is the same runner.
                if (action.type === 'PINCH_RUN' || action.type === 'PINCH_HIT') {
                    for (const base of BASES) {
                        const before = state.bases[base];
                        const after = next.bases[base];
                        if (before && after && before !== after && before in tracker.responsible) {
                            tracker.responsible[after] = tracker.responsible[before];
                            delete tracker.responsible[before];
                        }
                    }
                }
                checkInvariants(state, action, next, diceUsed, tracker, strict);
                checkRosters(next, initialHitters);
            } catch (err) {
                err.message = `after ${JSON.stringify(action)} in phase ${state.phase} `
                    + `(${state.halfInning} ${state.inning}, ${state.outs} out): ${err.message}`;
                throw err;
            }
            options.onAction?.(state, action, next);
            state = next;
        }
    } catch (err) {
        err.message = `seed ${seed}, action #${actions}: ${err.message}`;
        throw err;
    } finally {
        __setRollQueue(null);
    }
    return { state, actions };
}
