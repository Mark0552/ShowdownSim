import { describe, it, expect } from 'vitest';
import type { GameState, PlayerSlot, TeamState } from './gameEngine';
import { getPitcherFatigue } from './gameEngine';

// The server's test fixtures are plain JS with no type declarations.
// @ts-ignore
import { startedGame, skipToPitch, act } from '../../../server/test/helpers.js';

function pitcher(over: Partial<PlayerSlot> = {}): PlayerSlot {
    return {
        cardId: 'p1', name: 'Pitcher', onBase: 0, speed: 0, chart: {}, icons: [], imagePath: '',
        type: 'pitcher', control: 4, ip: 6, role: 'Starter', ...over,
    };
}

function team(over: Partial<TeamState> = {}): TeamState {
    return {
        userId: 'u', lineup: [], pitcher: pitcher(), bullpen: [], bench: [],
        currentBatterIndex: 0, runsPerInning: [], usedPlayers: [], iconUsage: {},
        pitcherEntryInning: 1,
        totalInfieldFielding: 0, totalOutfieldFielding: 0, catcherArm: 0,
        batterStats: {}, pitcherStats: {},
        ...over,
    };
}

describe('getPitcherFatigue', () => {
    it('is fresh through the card IP and loses one control per inning after it', () => {
        const t = team();
        expect(getPitcherFatigue(t, 1)).toEqual({ effectiveIp: 6, inningsPitching: 1, penalty: 0 });
        expect(getPitcherFatigue(t, 6).penalty).toBe(0);
        expect(getPitcherFatigue(t, 7)).toEqual({ effectiveIp: 6, inningsPitching: 7, penalty: 1 });
        expect(getPitcherFatigue(t, 9).penalty).toBe(3);
    });

    it('counts innings from the inning a reliever entered', () => {
        const t = team({ pitcher: pitcher({ ip: 2, role: 'Reliever' }), pitcherEntryInning: 7 });
        expect(getPitcherFatigue(t, 7)).toEqual({ effectiveIp: 2, inningsPitching: 1, penalty: 0 });
        expect(getPitcherFatigue(t, 9)).toEqual({ effectiveIp: 2, inningsPitching: 3, penalty: 1 });
    });

    it('takes the series-fatigue penalty off the card IP', () => {
        const t = team({ pitcher: pitcher({ ip: 2, ipPenalty: 1, role: 'Reliever' }), pitcherEntryInning: 8 });
        expect(getPitcherFatigue(t, 8)).toEqual({ effectiveIp: 1, inningsPitching: 1, penalty: 0 });
        expect(getPitcherFatigue(t, 9).penalty).toBe(1);
    });

    it('takes one inning off per three runs allowed and adds CY innings back', () => {
        const runs = (r: number) => ({ p1: { ip: 0, h: 0, r, bb: 0, ibb: 0, so: 0, hr: 0, bf: 0 } });
        expect(getPitcherFatigue(team({ pitcherStats: runs(2) }), 1).effectiveIp).toBe(6);
        expect(getPitcherFatigue(team({ pitcherStats: runs(3) }), 1).effectiveIp).toBe(5);
        expect(getPitcherFatigue(team({ pitcherStats: runs(7) }), 1).effectiveIp).toBe(4);
        expect(getPitcherFatigue(team({ pitcherStats: runs(3), cyBonusInnings: 2 }), 8)).toEqual({
            effectiveIp: 7, inningsPitching: 8, penalty: 1,
        });
    });

    it('never reports a negative effective IP', () => {
        const runs = { p1: { ip: 0, h: 0, r: 30, bb: 0, ibb: 0, so: 0, hr: 0, bf: 0 } };
        expect(getPitcherFatigue(team({ pitcherStats: runs }), 2)).toEqual({ effectiveIp: 0, inningsPitching: 2, penalty: 2 });
    });
});

describe('getPitcherFatigue matches the server engine', () => {
    const CASES = [
        { ip: 7, ipPenalty: 0, runs: 0, cy: 0, entry: 1, inning: 7 },
        { ip: 7, ipPenalty: 0, runs: 0, cy: 0, entry: 1, inning: 9 },
        { ip: 6, ipPenalty: 0, runs: 7, cy: 1, entry: 1, inning: 6 },
        { ip: 2, ipPenalty: 1, runs: 0, cy: 0, entry: 7, inning: 8 },
        { ip: 2, ipPenalty: 2, runs: 3, cy: 0, entry: 8, inning: 9 },
        { ip: 1, ipPenalty: 3, runs: 0, cy: 2, entry: 5, inning: 8 },
    ];

    it.each(CASES)('the penalty for %o is what the server charges on the pitch', (c) => {
        // Top of the 1st of a real server game: the home team is pitching.
        const started = startedGame();
        const pitcherId = started.homeTeam.pitcher.cardId;
        const state: GameState = skipToPitch({
            ...started,
            inning: c.inning,
            homeTeam: {
                ...started.homeTeam,
                pitcher: { ...started.homeTeam.pitcher, ip: c.ip, ipPenalty: c.ipPenalty },
                pitcherEntryInning: c.entry,
                cyBonusInnings: c.cy,
                pitcherStats: { [pitcherId]: { ip: 0, h: 0, r: c.runs, bb: 0, ibb: 0, so: 0, hr: 0, bf: 0 } },
            },
        });
        const afterPitch: GameState = act(state, { type: 'ROLL_PITCH' }, [10]);

        expect(afterPitch.fatiguePenalty).toBe(getPitcherFatigue(state.homeTeam, c.inning).penalty);
    });
});
