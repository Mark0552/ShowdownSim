/**
 * Fixtures for the at-bat engine suites (pitch, result icons, baserunning,
 * ground balls, extra bases, bunts, intentional walks).
 *
 * The engine is a pure function of (state, action, dice), so these helpers
 * build a scenario by patching plain state: put lineup cards on base, set the
 * outs, hand a player an icon, or force the chart outcome of a swing. Every
 * helper returns a new state and leaves its input untouched.
 */

import {
    startedGame, skipToPitch, act, battingTeam, fieldingTeam, currentBatter,
} from './helpers.js';

const sideKeys = (state) => state.halfInning === 'top'
    ? { batting: 'awayTeam', fielding: 'homeTeam' }
    : { batting: 'homeTeam', fielding: 'awayTeam' };

const stripIcons = (p) => ({ ...p, icons: [] });

/**
 * A started game in which nobody has an icon, so no icon prompt or automatic
 * icon effect fires unless a test adds one with `giveIcon`.
 */
export function plainGame(opts = {}) {
    const state = startedGame(opts);
    const strip = (team) => ({
        ...team,
        lineup: team.lineup.map(stripIcons),
        bench: team.bench.map(stripIcons),
        bullpen: team.bullpen.map(stripIcons),
        pitcher: stripIcons(team.pitcher),
    });
    return { ...state, homeTeam: strip(state.homeTeam), awayTeam: strip(state.awayTeam) };
}

/** Patch one player wherever he is on a team (lineup, mound, bullpen or bench). */
export function patchPlayer(state, teamKey, cardId, patch) {
    const team = state[teamKey];
    const apply = (p) => (p.cardId === cardId ? { ...p, ...patch } : p);
    return {
        ...state,
        [teamKey]: {
            ...team,
            lineup: team.lineup.map(apply),
            bench: team.bench.map(apply),
            bullpen: team.bullpen.map(apply),
            pitcher: apply(team.pitcher),
        },
    };
}

export function patchBatter(state, patch) {
    return patchPlayer(state, sideKeys(state).batting, currentBatter(state).cardId, patch);
}

export function patchPitcher(state, patch) {
    return patchPlayer(state, sideKeys(state).fielding, fieldingTeam(state).pitcher.cardId, patch);
}

/** Add an icon to a player on either team. */
export function giveIcon(state, cardId, icon) {
    for (const teamKey of ['homeTeam', 'awayTeam']) {
        const team = state[teamKey];
        const player = [...team.lineup, ...team.bench, ...team.bullpen, team.pitcher].find(p => p.cardId === cardId);
        if (player) return patchPlayer(state, teamKey, cardId, { icons: [...(player.icons || []), icon] });
    }
    throw new Error(`giveIcon: no player ${cardId}`);
}

/**
 * Put batting-order spots on base, e.g. withRunners(state, { first: 4, third: 7 }).
 * Spots are 0-based lineup indexes and must not include the current batter.
 */
export function withRunners(state, spots) {
    const team = battingTeam(state);
    const bases = { first: null, second: null, third: null };
    for (const [base, idx] of Object.entries(spots)) {
        if (idx === team.currentBatterIndex) throw new Error('withRunners: the current batter cannot be on base');
        bases[base] = team.lineup[idx].cardId;
    }
    return { ...state, bases };
}

/** The lineup card at a batting-order spot of the team at bat. */
export function batterAt(state, idx) {
    return battingTeam(state).lineup[idx];
}

/**
 * Play the current at-bat to a chosen chart outcome ('SO', 'GB', 'FB', 'PU',
 * 'W', 'S', 'SPlus', 'DB', 'TR', 'HR'). The pitch is rolled normally; the
 * chart the swing reads is then rewritten so every roll lands on `outcome`.
 * Returns the state right after the swing, which may be a follow-up phase
 * (result_icons, gb_decision, extra_base_offer).
 */
export function playOutcome(state, outcome, { pitchRoll = 10, swingRoll = 10 } = {}) {
    state = skipToPitch(state);
    state = act(state, { type: 'ROLL_PITCH' }, [pitchRoll]);
    return swingOutcome(state, outcome, swingRoll);
}

/** The swing half of `playOutcome`, for a state already in the 'swing' phase. */
export function swingOutcome(state, outcome, swingRoll = 10) {
    if (state.phase !== 'swing') throw new Error(`swingOutcome: expected 'swing', got '${state.phase}'`);
    // A popup only exists on pitcher charts; triples and S+ only on hitter charts.
    const usePitcherChart = outcome === 'PU';
    const chart = { [outcome]: '1-20' };
    state = usePitcherChart ? patchPitcher(state, { chart }) : patchBatter(state, { chart });
    return act({ ...state, usedPitcherChart: usePitcherChart }, { type: 'ROLL_SWING' }, [swingRoll]);
}

/** Batter and pitcher stat lines, defaulting to an empty line. */
export function batterLine(state, teamKey, cardId) {
    return state[teamKey].batterStats[cardId] || {};
}

export function pitcherLine(state, teamKey, cardId) {
    return state[teamKey].pitcherStats[cardId] || {};
}

export { sideKeys };
