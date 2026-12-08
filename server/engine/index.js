/**
 * MLB Showdown Game Engine — Server (Single Source of Truth)
 * Router module: processAction, whoseTurn.
 */

import { initializeGame, handleRollStarters } from './init.js';
import { diceRolled } from './dice.js';
import { ActionRefused } from './refusal.js';
import { handlePitch, handleSwing } from './phases/pitch.js';
import { handlePinchHit, handlePitchingChange, handleSkipSub, handlePinchRun } from './phases/substitutions.js';
import { handleDefenseSetupCommit } from './phases/defenseSetup.js';
import { handleUseIcon, handleSkipIcons } from './phases/resultIcons.js';
import { handleGbDecision } from './phases/groundball.js';
import { handleSteal, handleStealSbDecision, handleStealTrailingDecision, handleStealGDecision } from './phases/steal.js';
import { handleSendRunners, handleHoldRunners, handleExtraBaseThrow } from './phases/extrabase.js';
import { handleSacBunt } from './phases/bunt.js';
import { handleIntentionalWalk, handleSkipBunt } from './phases/ibb.js';

export { initializeGame };

export function whoseTurn(state) {
    if (state.isOver) return null;
    const offense = state.halfInning === 'top' ? 'away' : 'home';
    const defense = state.halfInning === 'top' ? 'home' : 'away';
    switch (state.phase) {
        case 'sp_roll':           return 'home';  // home team rolls for starters
        case 'defense_setup':     return defense;
        case 'pre_atbat':         return offense;
        case 'defense_sub':       return defense;
        case 'bunt_decision':     return offense;
        case 'pitch':             return defense;
        case 'swing':             return offense;
        case 'result_icons':      return state.iconPrompt?.team || offense;
        case 'gb_decision':       return defense;
        case 'steal_sb':                return offense;  // offense decides SB icon usage
        case 'steal_trailing_decision': return offense;  // offense picks STEAL/STAY for trailing runner
        case 'steal_resolve':           return defense;
        case 'extra_base_offer':  return offense;
        case 'extra_base':        return defense;
        default: return null;
    }
}

/**
 * Apply one action and say whether it took. Returns { state, refusal }:
 *   applied: the new state, and refusal null;
 *   refused: the very state object passed in, and refusal a short reason
 *            for the sender ('' when the handler gave none).
 * Anything else a handler throws is a bug and propagates.
 */
export function applyAction(state, action) {
    if (state.isOver) return { state, refusal: 'The game is over' };
    if (!action || typeof action !== 'object') return { state, refusal: '' };
    const rolledBefore = diceRolled();
    let next;
    try {
        next = dispatch(state, action);
    } catch (err) {
        if (err instanceof ActionRefused) return { state, refusal: err.message };
        throw err;
    }
    if (next === state) return { state, refusal: '' };
    // rollSequence counts the dice-rolling actions of this game alone, so it
    // changes exactly once per roll whatever other rooms roll and however
    // often the process restarts. The client keys its dice animation on it.
    if (diceRolled() !== rolledBefore) next = { ...next, rollSequence: (state.rollSequence || 0) + 1 };
    return { state: next, refusal: null };
}

/** The state after `action`: a new one, or `state` itself when it was refused. */
export function processAction(state, action) {
    return applyAction(state, action).state;
}

function dispatch(state, action) {
    switch (action.type) {
        case 'ROLL_STARTERS':      return handleRollStarters(state);
        case 'ROLL_PITCH':         return handlePitch(state, action);
        case 'ROLL_SWING':         return handleSwing(state);
        case 'PINCH_HIT':          return handlePinchHit(state, action);
        case 'PITCHING_CHANGE':    return handlePitchingChange(state, action);
        case 'PINCH_RUN':          return handlePinchRun(state, action);
        // Every defensive change (substitution, position swap, or both at
        // once) is one DEFENSE_SETUP_COMMIT carrying the whole alignment.
        case 'DEFENSE_SETUP_COMMIT': return handleDefenseSetupCommit(state, action);
        case 'USE_ICON':           return handleUseIcon(state, action);
        case 'GB_DECISION':        return handleGbDecision(state, action);
        case 'STEAL':              return handleSteal(state, action);
        case 'STEAL_SB_DECISION':       return handleStealSbDecision(state, action);
        case 'STEAL_TRAILING_DECISION': return handleStealTrailingDecision(state, action);
        case 'STEAL_G_DECISION':        return handleStealGDecision(state, action);
        case 'SEND_RUNNERS':       return handleSendRunners(state, action);
        case 'HOLD_RUNNERS':       return handleHoldRunners(state);
        case 'EXTRA_BASE_THROW':   return handleExtraBaseThrow(state, action);
        case 'SKIP_SUB':           return handleSkipSub(state);
        case 'SKIP_ICONS':         return handleSkipIcons(state);
        case 'INTENTIONAL_WALK':   return handleIntentionalWalk(state);
        case 'SAC_BUNT':           return handleSacBunt(state);
        case 'SKIP_BUNT':          return handleSkipBunt(state);
        default: return state;
    }
}
