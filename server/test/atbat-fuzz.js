/**
 * Seeded random-play driver for the engine.
 *
 * `playGame` plays one whole game by picking, at every step, a random action
 * from the ones the UI would offer in that phase (`legalActions`), with dice
 * from the same seeded generator. After every action it checks invariants
 * that must hold for any legal game: nobody is on two bases, runners leave
 * the bases only by scoring or being put out, the batting order moves one
 * spot per completed plate appearance, score and stats stay in step, and so
 * on. A violation throws with the seed and the action that caused it, which
 * is enough to replay the game exactly.
 *
 * Not covered here: pinch hitters, pinch runners and defensive subs (they can
 * force the defense-setup editor, which needs an alignment solver).
 *
 * Three checks depend on how steal.js resolves a steal and are opt-in, so the
 * steal suite can switch them on (see STEAL_STRICT): double steals, the
 * batter keeping his turn when a caught stealing ends the inning, and a steal
 * result replacing any other pending fielding result.
 */

import assert from 'node:assert/strict';
import { processAction, whoseTurn, initializeGame, buildLineup, allCards, HOME, AWAY } from './helpers.js';
import { __setRollQueue, __rollQueueLength } from '../engine/dice.js';
import { gIconEligible } from '../engine/fielding.js';

const PHASES = new Set([
    'sp_roll', 'defense_setup', 'pre_atbat', 'defense_sub', 'bunt_decision', 'pitch', 'swing',
    'result_icons', 'gb_decision', 'steal_sb', 'steal_trailing_decision', 'steal_resolve',
    'extra_base_offer', 'extra_base', 'game_over',
]);
const FIELD_SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH'];
const OUTFIELD = ['LF', 'CF', 'RF', 'LF-RF'];
const DICE_PER_ACTION = 4; // more than any single action rolls

/** Options that also hold steal.js to the contracts described above. */
export const STEAL_STRICT = {
    doubleSteals: true, strictStealInnings: true, strictPendingResults: true, strictRunnerPitchers: true,
};

/** Small deterministic PRNG (mulberry32): same seed, same game. */
export function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const pick = (rand, list) => list[Math.floor(rand() * list.length)];

/**
 * A random lineup from the real card pool, biased toward cards with icons so
 * the icon code paths (K, HR, V, S, SB, G, 20, CY, RP) get exercised.
 */
export function randomLineup(rand) {
    const cards = allCards();
    const usedNames = new Set();
    const take = (pool) => {
        const free = pool.filter(c => !usedNames.has(c.name));
        const withIcons = free.filter(c => (c.icons || []).some(i => i !== 'R' && i !== 'RY'));
        const chosen = pick(rand, withIcons.length > 0 && rand() < 0.7 ? withIcons : free);
        usedNames.add(chosen.name);
        return chosen;
    };
    const hittersPool = cards.filter(c => c.type === 'hitter');
    const nativeAt = (c, slot) => slot === 'DH'
        || (c.positions || []).some(p => (slot.startsWith('LF-RF') ? ['LF', 'RF'] : [slot]).includes(p.position));
    const hitters = {};
    for (const slot of FIELD_SLOTS) hitters[slot] = take(hittersPool.filter(c => nativeAt(c, slot)));
    const pitchers = (role) => cards.filter(c => c.type === 'pitcher' && c.role === role);
    return buildLineup({
        hitters,
        starters: [1, 2, 3, 4].map(() => take(pitchers('Starter'))),
        relievers: [1, 2].map(() => take(pitchers('Reliever'))),
        closers: [take(pitchers('Closer'))],
        bench: [take(hittersPool), take(hittersPool)],
    });
}

const hasUnusedIcon = (team, player, icon) =>
    !!player?.icons?.includes(icon) && !team.iconUsage?.[player.cardId]?.[icon];

/**
 * The actions a client could send in this state, each with a relative
 * weight. Mirrors the buttons ActionButtons renders per phase.
 *
 * options.doubleSteals: also let the trailing runner go when the lead
 * runner steals 3rd. Off by default: resolving two runners at once is
 * steal.js territory and is exercised by the steal suite.
 */
export function legalActions(state, options = {}) {
    const top = state.halfInning === 'top';
    const offense = top ? state.awayTeam : state.homeTeam;
    const defense = top ? state.homeTeam : state.awayTeam;
    const { bases } = state;
    const pitcher = defense.pitcher;
    const canBunt = state.outs < 2 && !!(bases.first || bases.second) && !bases.third;
    const has20 = !state.icon20UsedThisInning && !!pitcher.icons?.includes('20');
    const hasRP = state.inning > 6 && hasUnusedIcon(defense, pitcher, 'RP');
    const out = [];
    const add = (action, weight = 1) => out.push({ action, weight });

    switch (state.phase) {
        case 'sp_roll':
            add({ type: 'ROLL_STARTERS' });
            break;

        case 'defense_setup': {
            const alignment = {};
            for (const p of defense.lineup) alignment[p.assignedPosition] = p.cardId;
            add({ type: 'DEFENSE_SETUP_COMMIT', alignment });
            break;
        }

        case 'pre_atbat': {
            add({ type: 'SKIP_SUB' }, 6);
            if (!state.stealUsedThisPreAtBat) {
                const stole = new Set(state.runnersAlreadyStole || []);
                for (const [from, to] of [['first', 'second'], ['second', 'third']]) {
                    const id = bases[from];
                    if (!id || bases[to] || stole.has(id)) continue;
                    add({ type: 'STEAL', runnerId: id }, 3);
                    const runner = offense.lineup.find(p => p.cardId === id);
                    if (hasUnusedIcon(offense, runner, 'SB')) add({ type: 'USE_ICON', cardId: id, icon: 'SB' }, 3);
                }
            }
            break;
        }

        case 'defense_sub': {
            add({ type: 'SKIP_SUB' }, 4);
            if (!canBunt) {
                add({ type: 'ROLL_PITCH' }, 8);
                if (has20) add({ type: 'ROLL_PITCH', useIcon20: true }, 3);
            }
            if (hasRP) add({ type: 'USE_ICON', cardId: pitcher.cardId, icon: 'RP' }, 3);
            add({ type: 'INTENTIONAL_WALK' }, 0.4);
            const isStarter = pitcher.role === 'Starter' && defense.pitcherEntryInning === 1;
            const runsAgainst = state.score[top ? 'away' : 'home'];
            if (!isStarter || state.inning >= 5 || runsAgainst >= 10) {
                for (const p of defense.bullpen) {
                    if (p.role !== 'Starter') add({ type: 'PITCHING_CHANGE', bullpenCardId: p.cardId }, 0.4);
                }
            }
            break;
        }

        case 'bunt_decision':
            add({ type: 'SAC_BUNT' }, 1);
            add({ type: 'SKIP_BUNT' }, 3);
            break;

        case 'pitch':
            add({ type: 'ROLL_PITCH' }, 6);
            if (has20) add({ type: 'ROLL_PITCH', useIcon20: true }, 2);
            if (hasRP) add({ type: 'USE_ICON', cardId: pitcher.cardId, icon: 'RP' }, 2);
            break;

        case 'swing':
            add({ type: 'ROLL_SWING' });
            break;

        case 'result_icons':
            for (const i of state.iconPrompt?.availableIcons || []) {
                add({ type: 'USE_ICON', cardId: i.cardId, icon: i.icon }, 2);
            }
            add({ type: 'SKIP_ICONS' }, 1);
            break;

        case 'gb_decision': {
            const o = state.gbOptions;
            const choices = [];
            if (o.canDP) choices.push(['dp', true]);
            if (o.canForceHome) choices.push(['force_home', false]);
            if (o.canHoldThird || o.canHoldRunners) choices.push(['hold', true]);
            if (o.canAdvanceRunners) choices.push(['advance', false]);
            for (const [choice, rolls] of choices) {
                add({ type: 'GB_DECISION', choice }, 3);
                if (rolls) for (const g of o.gPlayers || []) add({ type: 'GB_DECISION', choice, goldGloveCardId: g.cardId }, 1);
            }
            break;
        }

        case 'steal_sb':
            add({ type: 'STEAL_SB_DECISION', useSB: true });
            add({ type: 'STEAL_SB_DECISION', useSB: false });
            break;

        case 'steal_trailing_decision':
            if (options.doubleSteals) add({ type: 'STEAL_TRAILING_DECISION', attempt: true });
            add({ type: 'STEAL_TRAILING_DECISION', attempt: false });
            break;

        case 'steal_resolve': {
            const ps = state.pendingSteal;
            const attempting = (ps.targets || []).filter(t => t.outcome === 'steal');
            for (const t of attempting) {
                add({ type: 'STEAL_G_DECISION', targetRunnerId: t.runnerId }, 3);
                for (const g of ps.catcherGPlayers || []) {
                    add({ type: 'STEAL_G_DECISION', targetRunnerId: t.runnerId, goldGloveCardId: g.cardId }, 1);
                }
            }
            if (attempting.length === 0) add({ type: 'STEAL_G_DECISION' });
            break;
        }

        case 'extra_base_offer': {
            add({ type: 'HOLD_RUNNERS' }, 2);
            const eligible = state.extraBaseEligible || [];
            const subsets = eligible.length === 2
                ? [[eligible[0]], [eligible[1]], eligible]
                : [eligible];
            for (const sent of subsets) {
                const ids = new Set(sent.map(e => e.runnerId));
                const blocked = sent.some(e => e.toBase !== 'home' && bases[e.toBase] && !ids.has(bases[e.toBase]));
                if (!blocked) add({ type: 'SEND_RUNNERS', runnerIds: [...ids] }, 2);
            }
            break;
        }

        case 'extra_base': {
            // A Gold Glove is only offered to an outfielder playing a
            // position on his card.
            const gloves = defense.lineup.filter(p =>
                OUTFIELD.includes((p.assignedPosition || '').replace(/-\d+$/, ''))
                && hasUnusedIcon(defense, p, 'G')
                && gIconEligible(p, p.assignedPosition));
            for (const e of state.extraBaseEligible || []) {
                add({ type: 'EXTRA_BASE_THROW', runnerId: e.runnerId }, 3);
                for (const g of gloves) add({ type: 'EXTRA_BASE_THROW', runnerId: e.runnerId, goldGloveCardId: g.cardId }, 1);
            }
            break;
        }

        default:
            break;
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

// ---------------------------------------------------------------------------
// Invariants
// ---------------------------------------------------------------------------

const runnersOn = (state) => [state.bases.first, state.bases.second, state.bases.third].filter(Boolean);
const sumStat = (lines, key) => Object.values(lines || {}).reduce((n, line) => n + (line[key] || 0), 0);
const sideOf = (state) => (state.halfInning === 'top'
    ? { bat: 'awayTeam', field: 'homeTeam', batKey: 'away' }
    : { bat: 'homeTeam', field: 'awayTeam', batKey: 'home' });
const mod9 = (n) => ((n % 9) + 9) % 9;
/** Phases in which the batter's plate appearance is recorded but the order has not moved on yet. */
const BETWEEN_PA_AND_ADVANCE = new Set(['extra_base_offer', 'extra_base']);

/** The running totals checkInvariants keeps across one game. */
export function newTracker() {
    return {
        // (batting-order index − plate appearances) mod 9 per team; stays 0
        // as long as the order moves exactly one spot per plate appearance.
        orderOffset: { homeTeam: 0, awayTeam: 0 },
        // Outs made while each team was in the field, to compare with its
        // pitchers' innings at the end.
        outsInField: { homeTeam: 0, awayTeam: 0 },
        // Who was pitching when each runner now on base got there.
        responsible: {},
    };
}

/**
 * Check everything that must be true after `action` turned `prev` into
 * `next`. `diceUsed` is how many d20s the action consumed.
 *
 * options.strictStealInnings: also require that a half-inning ended by a
 * caught stealing leaves the batter at the plate due up next time (steal.js
 * has to pass batterCompleted: false to endHalfInning).
 * options.strictPendingResults: require at most one pending fielding result
 * at a time (steal.js has to null the other two when it stores its own).
 * options.strictRunnerPitchers: require runnerResponsiblePitcher to list
 * exactly the runners on base after every action, not only once a plate
 * appearance completes (steal.js has to drop a runner who is caught).
 */
export function checkInvariants(prev, action, next, diceUsed, tracker, options = {}) {
    const { bat, field, batKey } = sideOf(prev);
    const halfChanged = prev.halfInning !== next.halfInning || prev.inning !== next.inning;

    // --- shape ---
    assert.ok(PHASES.has(next.phase), `unknown phase ${next.phase}`);
    assert.notEqual(next, prev, 'an offered action must not be silently ignored');
    assert.ok(next.gameLog.length >= prev.gameLog.length, 'the game log only grows');
    assert.equal(next.rollSequence, (prev.rollSequence || 0) + (diceUsed > 0 ? 1 : 0), 'rollSequence moves once per rolling action');
    if (!next.isOver) {
        assert.ok(['home', 'away'].includes(whoseTurn(next)), `nobody to act in phase ${next.phase}`);
        assert.ok(next.outs >= 0 && next.outs <= 2, `outs is ${next.outs} between plays`);
    }
    const pendingResults = [next.pendingDpResult, next.pendingExtraBaseResult, next.pendingStealResult].filter(Boolean);
    if (options.strictPendingResults) {
        assert.ok(pendingResults.length <= 1, 'at most one pending fielding result at a time');
    }

    // --- bases ---
    const nextBat = next[sideOf(next).bat];
    const on = runnersOn(next);
    assert.equal(new Set(on).size, on.length, 'a card is on two bases');
    for (const id of on) {
        assert.ok(nextBat.lineup.some(p => p.cardId === id), `runner ${id} is not in the batting lineup`);
    }
    if (!next.isOver && !BETWEEN_PA_AND_ADVANCE.has(next.phase)) {
        const batter = nextBat.lineup[nextBat.currentBatterIndex];
        assert.ok(!on.includes(batter.cardId), 'the batter at the plate is also on base');
    }

    // --- conservation of runners ---
    // Every runner (and the batter, once his plate appearance is recorded)
    // ends the play on a base, across the plate, or out.
    const paDelta = sumStat(next[bat].batterStats, 'pa') - sumStat(prev[bat].batterStats, 'pa');
    const runsDelta = next.score[batKey] - prev.score[batKey];
    const before = runnersOn(prev).length + paDelta;
    let outsDelta;
    // A third out normally flips the half-inning; when it also ends the game
    // the state stays in that half with three outs. Either way runners may
    // be left stranded, so only an upper bound applies.
    if (halfChanged || next.outs >= 3) {
        outsDelta = 3 - prev.outs;
        assert.ok(before - runsDelta - outsDelta >= 0, 'more runs and outs than runners on the inning-ending play');
        if (halfChanged) {
            assert.equal(runnersOn(next).length, 0, 'bases are empty at the start of a half-inning');
            assert.equal(next.outs, 0);
        } else {
            assert.ok(next.isOver, 'three outs without a new half-inning means the game is over');
        }
    } else {
        outsDelta = next.outs - prev.outs;
        assert.ok(outsDelta >= 0, 'outs never go down within a half-inning');
        assert.equal(before, runnersOn(next).length + runsDelta + outsDelta,
            'a runner left the bases without scoring or being put out (or appeared from nowhere)');
    }
    assert.ok(paDelta === 0 || paDelta === 1, `one action recorded ${paDelta} plate appearances`);
    tracker.outsInField[field] += outsDelta;

    // --- runs are charged to the pitcher who put the runner on base ---
    // The tracker keeps its own record of who was pitching when each runner
    // first appeared on base. Every run scored by this action must land on
    // that pitcher's line, and the engine's own record must agree.
    const pitcherAtAction = prev[field].pitcher.cardId;
    const expectedCharges = {};
    for (const [id, line] of Object.entries(next[bat].batterStats)) {
        const scored = (line.r || 0) - (prev[bat].batterStats[id]?.r || 0);
        if (scored > 0) {
            const chargedTo = tracker.responsible[id] ?? pitcherAtAction;
            expectedCharges[chargedTo] = (expectedCharges[chargedTo] || 0) + scored;
        }
    }
    for (const id of new Set([...Object.keys(next[field].pitcherStats), ...Object.keys(expectedCharges)])) {
        const charged = (next[field].pitcherStats[id]?.r || 0) - (prev[field].pitcherStats[id]?.r || 0);
        assert.equal(charged, expectedCharges[id] || 0, `runs charged to pitcher ${id}`);
    }
    const stillOn = halfChanged ? [] : runnersOn(next);
    tracker.responsible = Object.fromEntries(stillOn.map(id => [id, tracker.responsible[id] ?? pitcherAtAction]));
    const recorded = next.runnerResponsiblePitcher || {};
    for (const id of stillOn) {
        assert.equal(recorded[id], tracker.responsible[id], `responsible pitcher recorded for runner ${id}`);
    }
    if (paDelta === 1 || halfChanged || options.strictRunnerPitchers) {
        assert.deepEqual(Object.keys(recorded).sort(), [...stillOn].sort(),
            'runnerResponsiblePitcher lists exactly the runners on base');
    }

    // --- batting order ---
    const endedBySteal = halfChanged && String(action.type).startsWith('STEAL');
    if (endedBySteal && !options.strictStealInnings) {
        const team = next[bat];
        tracker.orderOffset[bat] = mod9(team.currentBatterIndex - sumStat(team.batterStats, 'pa'));
    }
    if (!next.isOver) {
        for (const key of ['homeTeam', 'awayTeam']) {
            const team = next[key];
            const batting = key === sideOf(next).bat;
            const pending = batting && BETWEEN_PA_AND_ADVANCE.has(next.phase) ? 1 : 0;
            const expected = mod9(sumStat(team.batterStats, 'pa') - pending + tracker.orderOffset[key]);
            assert.equal(team.currentBatterIndex, expected, `${key} batting order is out of step with its plate appearances`);
        }
    }

    // --- score and stat lines ---
    for (const [key, scoreKey, oppKey] of [['homeTeam', 'home', 'awayTeam'], ['awayTeam', 'away', 'homeTeam']]) {
        const team = next[key];
        const opp = next[oppKey];
        const score = next.score[scoreKey];
        assert.equal(team.runsPerInning.reduce((n, r) => n + (r || 0), 0), score, `${key} line score does not add up to its runs`);
        assert.equal(sumStat(team.batterStats, 'r'), score, `${key} runs scored by batters`);
        assert.equal(sumStat(opp.pitcherStats, 'r'), score, `${key} runs charged to opposing pitchers`);
        for (const stat of ['h', 'bb', 'ibb', 'so', 'hr']) {
            assert.equal(sumStat(opp.pitcherStats, stat), sumStat(team.batterStats, stat), `${key} ${stat}: pitchers vs batters`);
        }
        assert.equal(sumStat(opp.pitcherStats, 'bf'), sumStat(team.batterStats, 'pa'), `${key} batters faced vs plate appearances`);
        const pa = sumStat(team.batterStats, 'pa');
        const accounted = ['ab', 'bb', 'ibb', 'sh', 'sf'].reduce((n, s) => n + sumStat(team.batterStats, s), 0);
        assert.equal(accounted, pa, `${key} PA must equal AB + BB + IBB + SH + SF`);
        for (const line of Object.values(team.batterStats)) {
            assert.ok((line.h || 0) <= (line.ab || 0), 'more hits than at-bats');
        }
    }
}

function checkFinal(state, tracker) {
    assert.ok(state.isOver, 'game did not finish');
    assert.ok(state.inning >= 9, 'a game lasts at least nine innings');
    assert.notEqual(state.score.home, state.score.away, 'a finished game has a winner');
    const winner = state.score.home > state.score.away ? state.homeTeam.userId : state.awayTeam.userId;
    assert.equal(state.winnerId, winner);
    for (const key of ['homeTeam', 'awayTeam']) {
        assert.equal(sumStat(state[key].pitcherStats, 'ip'), tracker.outsInField[key],
            `${key} pitchers are credited with every out made while they pitched`);
    }
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

/**
 * Play one seeded game to the end. Returns { state, actions } where actions
 * is the number of actions taken. Throws on the first invariant violation.
 *
 * options: { check = true, maxActions = 5000, doubleSteals, strictStealInnings,
 *            strictPendingResults } - see legalActions and checkInvariants.
 * options.onAction(prev, action, next) is called after every action, for
 * tests that want to look at the game as it goes.
 */
export function playGame(seed, options = {}) {
    const { check = true, maxActions = 5000 } = options;
    const rand = mulberry32(seed);
    let state = initializeGame(randomLineup(rand), randomLineup(rand), HOME, AWAY);
    const tracker = newTracker();
    let actions = 0;

    try {
        while (!state.isOver) {
            if (++actions > maxActions) throw new Error(`no result after ${maxActions} actions`);
            const offered = legalActions(state, options);
            if (offered.length === 0) throw new Error(`no action offered in phase ${state.phase}`);
            const action = chooseAction(rand, offered);
            const dice = Array.from({ length: DICE_PER_ACTION }, () => Math.floor(rand() * 20) + 1);
            __setRollQueue(dice);
            let next;
            let diceUsed;
            try {
                next = processAction(state, action);
                diceUsed = DICE_PER_ACTION - __rollQueueLength();
            } catch (err) {
                err.message = `engine threw on ${JSON.stringify(action)} in phase ${state.phase}: ${err.message}`;
                throw err;
            }
            if (check) {
                try {
                    checkInvariants(state, action, next, diceUsed, tracker, options);
                } catch (err) {
                    err.message = `after ${JSON.stringify(action)} in phase ${state.phase} `
                        + `(${state.halfInning} ${state.inning}, ${state.outs} out): ${err.message}`;
                    throw err;
                }
            }
            options.onAction?.(state, action, next);
            state = next;
        }
        if (check) checkFinal(state, tracker);
    } catch (err) {
        err.message = `seed ${seed}, action #${actions}: ${err.message}`;
        throw err;
    } finally {
        __setRollQueue(null);
    }
    return { state, actions };
}
