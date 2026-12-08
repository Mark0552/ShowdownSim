/**
 * Post-result icon handlers (K, HR, V, S) and pre-pitch icons (SB, RP).
 */

import { playerHasIcon, canUseIcon, recordIconUse } from '../icons.js';
import { applyResult } from './baserunning.js';
import { enterPreAtBat, handleSkipSub } from './substitutions.js';
import { addBatterStat } from '../stats.js';

/** Bump iconChangeSequence so the client briefly freezes the lineup highlight
 *  during an icon-driven outcome change WITHOUT spinning the dice again
 *  (the dice already settled on its real value). */
function bumpIconChange(state) {
    return (state.iconChangeSequence || 0) + 1;
}

export function getPostResultIcons(state, outcome) {
    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const fieldingTeam = state[fieldingSide];
    const battingTeam = state[battingSide];
    const defense = state.halfInning === 'top' ? 'home' : 'away';
    const offense = state.halfInning === 'top' ? 'away' : 'home';
    const batter = battingTeam.lineup[battingTeam.currentBatterIndex];
    const pitcher = fieldingTeam.pitcher;
    const icons = [];

    const isOut = ['SO', 'GB', 'FB', 'PU'].includes(outcome);
    const isHit = ['S', 'SPlus', 'DB', 'TR', 'HR'].includes(outcome);

    // K icon (defense): any hit/walk becomes SO
    if ((isHit || outcome === 'W') && playerHasIcon(pitcher, 'K') && canUseIcon(fieldingTeam, pitcher.cardId, 'K')) {
        icons.push({ cardId: pitcher.cardId, icon: 'K', description: `K: Override to Strikeout`, team: defense });
    }

    // HR icon (offense): convert DB or TR to HR
    if ((outcome === 'DB' || outcome === 'TR') && playerHasIcon(batter, 'HR') && canUseIcon(battingTeam, batter.cardId, 'HR')) {
        icons.push({ cardId: batter.cardId, icon: 'HR', description: `HR: Convert to Home Run`, team: offense });
    }

    // V icon (offense): reroll out (2x/game)
    if (isOut && playerHasIcon(batter, 'V') && canUseIcon(battingTeam, batter.cardId, 'V')) {
        icons.push({ cardId: batter.cardId, icon: 'V', description: `V: Reroll this out`, team: offense });
    }

    // S icon (offense): convert S/S+ to DB
    if ((outcome === 'S' || outcome === 'SPlus') && playerHasIcon(batter, 'S') && canUseIcon(battingTeam, batter.cardId, 'S')) {
        icons.push({ cardId: batter.cardId, icon: 'S', description: `S: Single to Double`, team: offense });
    }

    return icons;
}

export function handleUseIcon(state, action) {
    const { cardId, icon } = action;

    if (state.phase === 'pre_atbat' || state.phase === 'defense_sub' || state.phase === 'pitch' || state.phase === 'ibb_decision') {
        return handlePrePitchIcon(state, action);
    }

    if (state.phase !== 'result_icons') return state;

    // Safety guard: the icon must be in the current prompt's available list.
    // Otherwise a mis-wired prompt could let the wrong team use an opponent's
    // icon (e.g. defense clicking the hitter's S icon to upgrade a single).
    const available = state.iconPrompt?.availableIcons || [];
    if (!available.some(i => i.icon === icon && i.cardId === cardId)) return state;

    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const batter = state[battingSide].lineup[state[battingSide].currentBatterIndex];

    switch (icon) {
        case 'K': {
            // Community / tournament ruling: the K icon's conversion to SO is
            // final. V (Veteran) may NOT reroll a K-induced strikeout — this
            // prevents an infinite reroll loop and matches the stricter
            // interpretation most groups play under.
            let team = recordIconUse(state[fieldingSide], cardId, 'K');
            let newState = { ...state, [fieldingSide]: team, lastOutcome: 'SO', iconPrompt: null, iconChangeSequence: bumpIconChange(state) };
            newState.gameLog = [...state.gameLog, `K icon used! Result changed to Strikeout`];
            return applyResult(newState, 'SO', batter.cardId);
        }

        case 'HR': {
            let team = recordIconUse(state[battingSide], cardId, 'HR');
            let newState = { ...state, [battingSide]: team, lastOutcome: 'HR', iconPrompt: null, iconChangeSequence: bumpIconChange(state) };
            newState.gameLog = [...state.gameLog, `HR icon used! Result upgraded to Home Run!`];
            return applyResult(newState, 'HR', batter.cardId);
        }

        case 'V': {
            let team = recordIconUse(state[battingSide], cardId, 'V');
            let newState = { ...state, [battingSide]: team, iconPrompt: null };
            newState.gameLog = [...state.gameLog, `V (Veteran) icon used! Rerolling...`];
            return { ...newState, phase: 'swing', lastOutcome: null, lastSwingRoll: 0 };
        }

        case 'S': {
            // S and HR cannot be used on the same result
            let team = recordIconUse(state[battingSide], cardId, 'S');
            let newState = { ...state, [battingSide]: team, lastOutcome: 'DB', iconPrompt: null, iconChangeSequence: bumpIconChange(state) };
            newState.gameLog = [...state.gameLog, `S (Silver Slugger) icon! Single upgraded to Double`];
            return applyResult(newState, 'DB', batter.cardId);
        }

        default:
            return state;
    }
}

export function handleSkipIcons(state) {
    if (state.phase !== 'result_icons') return state;
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const batter = state[battingSide].lineup[state[battingSide].currentBatterIndex];

    // If DEFENSE just skipped (prompted team is the defense side), the
    // offense may still have icons to use on the original outcome — give
    // them their turn before applying the result.
    const offenseKey = state.halfInning === 'top' ? 'away' : 'home';
    const defenseKey = state.halfInning === 'top' ? 'home' : 'away';
    if (state.iconPrompt?.team === defenseKey) {
        const remaining = getPostResultIcons(state, state.lastOutcome).filter(i => i.team === offenseKey);
        if (remaining.length > 0) {
            return {
                ...state,
                phase: 'result_icons',
                iconPrompt: { team: offenseKey, availableIcons: remaining.map(i => ({ cardId: i.cardId, icon: i.icon, description: i.description })) },
            };
        }
    }

    // Bump iconChangeSequence so the client freezes display while applyResult advances the batter
    return applyResult({ ...state, iconPrompt: null, iconChangeSequence: bumpIconChange(state) }, state.lastOutcome, batter.cardId);
}

export function handlePrePitchIcon(state, action) {
    const { cardId, icon } = action;
    // The 20 icon is not handled here: it is spent together with the pitch
    // it applies to (ROLL_PITCH with useIcon20).
    if (icon === 'SB') return useSbIcon(state, cardId);
    if (icon === 'RP') return useRpIcon(state, cardId);
    return state;
}

/** SB icon from the pre-at-bat menu: the named runner takes the next base
 *  without a throw. */
function useSbIcon(state, cardId) {
    // pre_atbat is the only pre-pitch phase in which the offense acts; in
    // the others the sender is the defense, who must not spend this icon.
    if (state.phase !== 'pre_atbat') return state;
    if (state.stealUsedThisPreAtBat) return state;
    if ((state.runnersAlreadyStole || []).includes(cardId)) return state;

    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    let team = state[battingSide];
    const runner = team.lineup.find(p => p.cardId === cardId);
    if (!runner || !playerHasIcon(runner, 'SB') || !canUseIcon(team, cardId, 'SB')) return state;

    const bases = { ...state.bases };
    let stolen;
    if (bases.second === cardId && !bases.third) {
        bases.third = cardId; bases.second = null; stolen = 'third';
    } else if (bases.first === cardId && !bases.second) {
        bases.second = cardId; bases.first = null; stolen = 'second';
    } else {
        return state;
    }

    team = recordIconUse(team, cardId, 'SB');
    team = addBatterStat(team, cardId, 'sb');
    // Same bookkeeping as a steal resolved through STEAL + USE SB: this is
    // the pre-at-bat's one steal and the runner's one steal for this trip.
    return enterPreAtBat({
        ...state, [battingSide]: team, bases,
        stealUsedThisPreAtBat: true,
        runnersAlreadyStole: [...(state.runnersAlreadyStole || []), cardId],
        gameLog: [...state.gameLog, `${runner.name} steals ${stolen}! (SB icon)`],
    });
}

/** RP icon: +3 control for the current pitcher for the rest of the inning. */
function useRpIcon(state, cardId) {
    // Phases in which the defense acts before the pitch.
    if (state.phase !== 'defense_sub' && state.phase !== 'ibb_decision' && state.phase !== 'pitch') return state;
    if (state.inning <= 6) return state;

    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    const pitcher = state[fieldingSide].pitcher;
    // The icon belongs to the pitcher on the mound; usage is tracked per
    // card, so any other id would dodge the once-per-game limit.
    if (cardId !== pitcher.cardId) return state;
    if (!playerHasIcon(pitcher, 'RP') || !canUseIcon(state[fieldingSide], pitcher.cardId, 'RP')) return state;

    const team = recordIconUse(state[fieldingSide], pitcher.cardId, 'RP');
    const activated = {
        ...state, [fieldingSide]: team,
        controlModifier: (state.controlModifier || 0) + 3,
        rpActiveInning: state.inning,
        rpActiveTeam: state.halfInning === 'top' ? 'home' : 'away',
        rpActivePitcherId: pitcher.cardId,
        gameLog: [...state.gameLog, `RP icon: +3 control for this inning`],
    };
    // From the defense's pre-pitch menu the icon ends that menu the way
    // SKIP_SUB does, so the offense still gets its bunt decision. Used in
    // the pitch phase it changes nothing but the control.
    return state.phase === 'defense_sub' ? handleSkipSub(activated) : activated;
}
