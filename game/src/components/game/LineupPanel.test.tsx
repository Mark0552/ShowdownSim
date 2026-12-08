import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import LineupPanel, { buildIconItems, effectiveIp } from './LineupPanel';
import type { GameState, PlayerSlot } from '../../engine/gameEngine';
import { makeHitter, makePitcher, makeTeam } from './panelTestFixtures';

// The server engine and its test fixtures are plain JS with no type declarations.
// @ts-ignore
import { ICON_MAX_USES } from '../../../../server/engine/icons.js';
// @ts-ignore
import { startedGame, skipToPitch, act } from '../../../../server/test/helpers.js';

/** A pitcher as the server sends him, including the series-fatigue penalty. */
const fatigued = (over: Partial<PlayerSlot> & { ipPenalty?: number }) => makePitcher('rp', over);

describe('effectiveIp', () => {
    it('is the card IP for a fresh pitcher', () => {
        expect(effectiveIp(makeTeam('h', { pitcher: makePitcher('sp', { ip: 7 }) }))).toBe(7);
    });

    it('drops one inning per three runs allowed and adds CY bonus innings', () => {
        const team = makeTeam('h', {
            pitcher: makePitcher('sp', { ip: 7 }),
            pitcherStats: { sp: { ip: 12, h: 6, r: 4, bb: 1, ibb: 0, so: 3, hr: 1, bf: 20 } },
            cyBonusInnings: 2,
        });
        expect(effectiveIp(team)).toBe(7 - 1 + 2);
    });

    it('subtracts the series penalty of a reliever used in consecutive games', () => {
        const team = makeTeam('h', { pitcher: fatigued({ ip: 2, ipPenalty: 1, role: 'Reliever' }) });
        expect(effectiveIp(team)).toBe(1);
    });

    it('never goes below zero', () => {
        const team = makeTeam('h', { pitcher: fatigued({ ip: 1, ipPenalty: 3, role: 'Reliever' }) });
        expect(effectiveIp(team)).toBe(0);
    });
});

describe('effectiveIp matches the server engine', () => {
    const CASES = [
        { ip: 7, ipPenalty: 0, runs: 0, cy: 0, entry: 1, inning: 7 },
        { ip: 7, ipPenalty: 0, runs: 0, cy: 0, entry: 1, inning: 9 },
        { ip: 6, ipPenalty: 0, runs: 7, cy: 1, entry: 1, inning: 6 },
        { ip: 2, ipPenalty: 1, runs: 0, cy: 0, entry: 7, inning: 8 },
        { ip: 2, ipPenalty: 2, runs: 3, cy: 0, entry: 8, inning: 9 },
        { ip: 1, ipPenalty: 3, runs: 0, cy: 2, entry: 5, inning: 8 },
    ];

    it.each(CASES)('fatigue for %o is what the server charges on the pitch', (c) => {
        // Top of the 1st of a real server game: the home team is pitching.
        const started = startedGame();
        const pitcherId = started.homeTeam.pitcher.cardId;
        const state = skipToPitch({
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

        const inningsWorked = c.inning - c.entry + 1;
        expect(afterPitch.fatiguePenalty).toBe(Math.max(0, inningsWorked - effectiveIp(state.homeTeam)));
    });
});

describe('buildIconItems matches the server\'s icon limits', () => {
    it.each(Object.entries(ICON_MAX_USES as Record<string, number>))('%s shows %s use(s)', (icon, max) => {
        const player = makeHitter('p', { icons: [icon] });
        const items = buildIconItems(player, makeTeam('h'), false, false);
        // Unlimited icons (20, CY) are drawn once and never used up.
        expect(items).toHaveLength(Number.isFinite(max) ? max : 1);
    });
});

describe('LineupPanel pitcher row', () => {
    it('shows the fatigued reliever\'s reduced IP, matching the server', () => {
        // Card IP 2 with a one-game penalty, now in his second inning of work:
        // the server is already applying -1 control.
        const team = makeTeam('h', {
            pitcher: fatigued({ name: 'Tired Arm', ip: 2, ipPenalty: 1, role: 'Reliever' }),
            pitcherEntryInning: 7,
        });
        const { container } = render(
            <svg>
                <LineupPanel
                    team={team} panelX={0} isHome teamName="Home"
                    displayHalfInning="top" displayInning={8} displayIcon20Used={false}
                    onPlayerHover={vi.fn()} onPlayerLeave={vi.fn()}
                    bullpenOpen={false} onToggleBullpen={vi.fn()}
                />
            </svg>,
        );
        const texts = [...container.querySelectorAll('text')].map(t => t.textContent);
        expect(texts).toContain('IP 2/1');
    });
});
