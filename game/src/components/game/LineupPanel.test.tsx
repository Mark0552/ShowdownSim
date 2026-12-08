import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import LineupPanel, { buildIconItems, stripNames, surname } from './LineupPanel';
import { makeHitter, makePitcher, makeTeam } from './panelTestFixtures';

// The server engine is plain JS with no type declarations.
// @ts-ignore
import { ICON_MAX_USES } from '../../../../server/engine/icons.js';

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
            pitcher: makePitcher('rp', { name: 'Tired Arm', ip: 2, ipPenalty: 1, role: 'Reliever' }),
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

describe('phone strip names', () => {
    it('uses the surname, skipping a Jr. or III', () => {
        expect(surname('Ichiro Suzuki')).toBe('Suzuki');
        expect(surname('Ken Griffey Jr.')).toBe('Griffey');
        expect(surname('Cal Ripken III')).toBe('Ripken');
        expect(surname('Ichiro')).toBe('Ichiro');
    });

    it('adds the first initial where two surnames collide', () => {
        const lineup = [{ name: 'Tino Martinez' }, { name: 'Edgar Martinez' }, { name: 'Derek Jeter' }];
        expect(stripNames(lineup)).toEqual(['T.Martinez', 'E.Martinez', 'Jeter']);
    });
});
