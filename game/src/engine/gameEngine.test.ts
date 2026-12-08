import { describe, it, expect } from 'vitest';
import type { PlayerSlot, TeamState } from './gameEngine';
import { getPitcherFatigue } from './gameEngine';

function pitcher(over: Partial<PlayerSlot> = {}): PlayerSlot {
    return {
        cardId: 'p1', name: 'Pitcher', onBase: 0, speed: 0, chart: {}, icons: [], imagePath: '',
        type: 'pitcher', control: 4, ip: 6, role: 'Starter', ...over,
    };
}

function team(over: Partial<TeamState> = {}): TeamState {
    return {
        userId: 'u', lineup: [], pitcher: pitcher(), bullpen: [], bench: [],
        currentBatterIndex: 0, runsPerInning: [], hits: 0, usedPlayers: [], iconUsage: {},
        inningsPitched: 0, pitcherEntryInning: 1,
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
