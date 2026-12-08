/**
 * Refusing an action.
 *
 * A handler that will not apply an action returns the state it was given.
 * When the player who sent it should be told why, it calls refuse(reason)
 * instead; applyAction (index.js) catches that and reports the reason next
 * to the untouched state.
 *
 * Either way a refusal leaves the state exactly as it was. In particular it
 * writes nothing to the game log: the log is shown to both players and saved
 * with every state, so a line per refusal would let one client repeating a
 * bad action grow it without limit.
 */

export class ActionRefused extends Error {}

/** Refuse the action being handled. `reason` is a short sentence for the sender. */
export function refuse(reason) {
    throw new ActionRefused(reason);
}
