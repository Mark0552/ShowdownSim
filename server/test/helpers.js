/**
 * Shared fixtures for server engine tests (run with `npm test` in server/).
 *
 * Everything is built from the real card pool (server/data/*.json via
 * cards.js) so tests exercise the same card shapes production does.
 * Dice are made deterministic with `withRolls` / `act(state, action, rolls)`:
 * the engine consumes the queued d20 values in order and throws if it rolls
 * more dice than a test queued.
 */

import { getAllCards } from '../cards.js';
import { initializeGame, processAction, applyAction, whoseTurn } from '../engine/index.js';
import { __setRollQueue, __rollQueueLength } from '../engine/dice.js';

export { initializeGame, processAction, applyAction, whoseTurn };

export const HOME = 'home-user';
export const AWAY = 'away-user';

const FIELD_SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH'];

/** Card positions that make a hitter native at a lineup slot. */
function nativeAt(card, slot) {
    if (slot === 'DH') return true;
    const want = slot.startsWith('LF-RF') ? ['LF', 'RF'] : [slot];
    return (card.positions || []).some(p => want.includes(p.position));
}

/** Stable order so the default lineup never changes between runs. */
function byId(a, b) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function allCards() {
    return getAllCards();
}

/**
 * Find one card. `match` is a name substring or a predicate. Throws when
 * nothing matches so a typo fails loudly instead of yielding undefined.
 */
export function findCard(match, type) {
    const pred = typeof match === 'function'
        ? match
        : (c) => c.name.toLowerCase().includes(String(match).toLowerCase());
    const found = getAllCards().filter(c => (!type || c.type === type) && pred(c)).sort(byId)[0];
    if (!found) throw new Error(`findCard: no card matches ${match}`);
    return found;
}

/**
 * Build lineup data in the shape initializeGame expects:
 *   { slots: [{ card, assignedPosition, battingOrder, isBackup }] }
 *
 * Defaults: nine hitters each native at their slot, batting 1-9 in slot
 * order, four starters, two relievers, one closer, two bench hitters.
 *
 * Overrides (all optional):
 *   hitters:   { [slot]: card }      e.g. { C: someCatcherCard }
 *   order:     [slot, ...]           batting order as slot keys (length 9)
 *   starters:  [card x4]
 *   relievers: [card, ...]           role Reliever
 *   closers:   [card, ...]
 *   bench:     [card, ...]           isBackup hitters
 *   offset:    number                skip this many candidates per slot, so
 *                                    two teams get different default cards
 */
export function buildLineup(opts = {}) {
    const cards = getAllCards();
    const offset = opts.offset || 0;
    const used = new Set();
    // Track names too: the pool has several cards per player (different
    // years / editions) and a lineup of distinct players reads better in
    // test failures and game logs.
    const usedNames = new Set();
    const mark = (c) => { used.add(c.id); usedNames.add(c.name); };
    const take = (pool, n, skip = 0) => {
        const out = [];
        let skipped = 0;
        for (const c of pool) {
            if (used.has(c.id) || usedNames.has(c.name)) continue;
            if (skipped < skip) { skipped++; continue; }
            mark(c);
            out.push(c);
            if (out.length === n) break;
        }
        if (out.length < n) throw new Error('buildLineup: not enough cards in pool');
        return out;
    };

    const hitters = cards.filter(c => c.type === 'hitter').sort(byId);
    const pitchers = cards.filter(c => c.type === 'pitcher').sort(byId);

    for (const c of Object.values(opts.hitters || {})) mark(c);
    for (const list of [opts.starters, opts.relievers, opts.closers, opts.bench]) {
        for (const c of list || []) mark(c);
    }

    const bySlot = {};
    for (const slot of FIELD_SLOTS) {
        bySlot[slot] = opts.hitters?.[slot] || take(hitters.filter(c => nativeAt(c, slot)), 1, offset)[0];
    }
    const order = opts.order || FIELD_SLOTS;

    const slots = [];
    order.forEach((slot, i) => {
        slots.push({ card: bySlot[slot], assignedPosition: slot, battingOrder: i + 1, isBackup: false });
    });

    const starters = opts.starters || take(pitchers.filter(c => c.role === 'Starter'), 4, offset);
    starters.forEach((card, i) => {
        slots.push({ card, assignedPosition: `Starter-${i + 1}`, battingOrder: null, isBackup: false });
    });
    const relievers = opts.relievers || take(pitchers.filter(c => c.role === 'Reliever'), 2, offset);
    for (const card of relievers) {
        slots.push({ card, assignedPosition: 'Reliever', battingOrder: null, isBackup: false });
    }
    const closers = opts.closers || take(pitchers.filter(c => c.role === 'Closer'), 1, offset);
    for (const card of closers) {
        slots.push({ card, assignedPosition: 'Closer', battingOrder: null, isBackup: false });
    }
    const bench = opts.bench || take(hitters, 2, offset);
    for (const card of bench) {
        slots.push({ card, assignedPosition: 'bench', battingOrder: null, isBackup: true });
    }

    return { slots };
}

/** Run `fn` with the engine's d20 rolls fixed to `rolls`, in order. */
export function withRolls(rolls, fn) {
    __setRollQueue(rolls);
    try {
        const result = fn();
        const left = __rollQueueLength();
        if (left > 0) throw new Error(`withRolls: ${left} queued roll(s) were never consumed`);
        return result;
    } finally {
        __setRollQueue(null);
    }
}

/** Apply one action with the given queued rolls (default: no dice expected). */
export function act(state, action, rolls = []) {
    return withRolls(rolls, () => processAction(state, action));
}

/**
 * How the engine refuses `action` in `state`: the reason it gives the
 * sender, '' when it refuses without one, null when it applies the action.
 * A refusal must also hand back the very state it was given.
 */
export function refusalOf(state, action) {
    const { state: after, refusal } = withRolls([], () => applyAction(state, action));
    if (refusal !== null && after !== state) throw new Error('refusalOf: a refused action returned a different state');
    return refusal;
}

/** A fresh game before the starting-pitcher roll (phase 'sp_roll'). */
export function newGame(opts = {}) {
    const home = opts.home || buildLineup(opts.homeOpts);
    const away = opts.away || buildLineup({ offset: 12, ...(opts.awayOpts || {}) });
    return initializeGame(home, away, HOME, AWAY, opts.seriesContext);
}

/**
 * A game ready for the first at-bat. `spRoll` picks the rotation slot the
 * same way the real roll does (1-5 = SP1, 6-10 = SP2, 11-15 = SP3, 16-20 = SP4).
 * If the defense-setup prompt appears, the current alignment is accepted.
 */
export function startedGame(opts = {}) {
    let state = act(newGame(opts), { type: 'ROLL_STARTERS' }, [opts.spRoll || 1]);
    state = acceptDefenseSetup(state);
    return state;
}

/** Accept the current defensive alignment if the engine is asking for it. */
export function acceptDefenseSetup(state) {
    if (state.phase !== 'defense_setup') return state;
    const side = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    const alignment = {};
    for (const p of state[side].lineup) alignment[p.assignedPosition] = p.cardId;
    return act(state, { type: 'DEFENSE_SETUP_COMMIT', alignment });
}

export function battingTeam(state) {
    return state.halfInning === 'top' ? state.awayTeam : state.homeTeam;
}

export function fieldingTeam(state) {
    return state.halfInning === 'top' ? state.homeTeam : state.awayTeam;
}

export function currentBatter(state) {
    const t = battingTeam(state);
    return t.lineup[t.currentBatterIndex];
}

/**
 * Move from the start of an at-bat to the 'pitch' phase by declining every
 * optional pre-pitch action (subs, bunt).
 */
export function skipToPitch(state) {
    const skips = {
        pre_atbat: 'SKIP_SUB',
        defense_sub: 'SKIP_SUB',
        bunt_decision: 'SKIP_BUNT',
    };
    let guard = 0;
    while (state.phase in skips) {
        state = act(state, { type: skips[state.phase] });
        if (++guard > 10) throw new Error(`skipToPitch: stuck in phase ${state.phase}`);
    }
    if (state.phase !== 'pitch') throw new Error(`skipToPitch: expected 'pitch', got '${state.phase}'`);
    return state;
}

/**
 * Roll the pitch and the swing for the current at-bat with exact dice.
 * Returns the state right after the swing — which may be a follow-up phase
 * (result_icons, gb_decision, extra_base_offer, ...) for the test to drive.
 */
export function pitchAndSwing(state, pitchRoll, swingRoll) {
    state = skipToPitch(state);
    state = act(state, { type: 'ROLL_PITCH' }, [pitchRoll]);
    if (state.phase !== 'swing') throw new Error(`pitchAndSwing: expected 'swing' after the pitch, got '${state.phase}'`);
    return act(state, { type: 'ROLL_SWING' }, [swingRoll]);
}

/** Lowest d20 value that lands on `outcome` in a card's chart, or null. */
export function rollFor(chart, outcome) {
    const range = chart[outcome];
    if (!range) return null;
    const m = String(range).match(/^(\d+)/);
    return m ? Number(m[1]) : null;
}
