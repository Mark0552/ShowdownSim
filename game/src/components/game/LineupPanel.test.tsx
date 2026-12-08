import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import LineupPanel, { effectiveIp } from './LineupPanel';
import type { PlayerSlot } from '../../engine/gameEngine';
import { makePitcher, makeTeam } from './testFixtures';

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
