/**
 * Fixtures for the engine-support suites (steals, substitutions, defense
 * setup, game init, runner movements). They build on helpers.js and
 * atbat-fixtures.js and, like those, return new states and never mutate.
 */

import { battingTeam, fieldingTeam } from './helpers.js';
import { plainGame, withRunners, patchPlayer, sideKeys } from './atbat-fixtures.js';

/** The field slots every lineup covers, in the engine's canonical order. */
export const FIELD_SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH'];

/**
 * The offense's pre-at-bat menu. A fresh game skips it (no eligible bench,
 * nobody on base), so scenarios that put runners on by patching the state
 * have to open it themselves.
 */
export function atPreAtBat(state) {
    return { ...state, phase: 'pre_atbat', subPhaseStep: 'offense_first' };
}

/** The defense's sub menu for the current batter. */
export function atDefenseSub(state) {
    return { ...state, phase: 'defense_sub', subPhaseStep: 'defense' };
}

/**
 * A no-icon game with the offense in pre_atbat and lineup spots on base,
 * e.g. stealScene({ first: 4, second: 3 }). `speeds` sets runner speeds by
 * base so a test decides who beats the throw: the catcher's total is
 * d20 + arm (+5 at 3rd), and the runner is out only when it is higher.
 */
export function stealScene(spots, { outs = 0, speeds = {}, catcherArm } = {}) {
    let state = atPreAtBat({ ...withRunners(plainGame(), spots), outs });
    const { batting, fielding } = sideKeys(state);
    for (const [base, speed] of Object.entries(speeds)) {
        state = patchPlayer(state, batting, state.bases[base], { speed });
    }
    if (catcherArm != null) state = { ...state, [fielding]: { ...state[fielding], catcherArm } };
    return state;
}

/** The fielding team's catcher. */
export function catcherOf(state) {
    return fieldingTeam(state).lineup.find(p => p.assignedPosition === 'C');
}

/** Lineup player of the team at bat by card id. */
export function runnerById(state, cardId) {
    return battingTeam(state).lineup.find(p => p.cardId === cardId);
}

/** Allow backups off the bench: the 7th inning, same half and batter. */
export function late(state, inning = 7) {
    return { ...state, inning };
}

/** { slotKey: cardId } for a team's current lineup. */
export function alignmentOf(team) {
    const alignment = {};
    for (const p of team.lineup) alignment[p.assignedPosition] = p.cardId;
    return alignment;
}
