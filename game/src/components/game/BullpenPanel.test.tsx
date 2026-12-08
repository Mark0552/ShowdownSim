import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import BullpenPanel from './BullpenPanel';
import { makeHitter, makePitcher, makeTeam } from './panelTestFixtures';

/** Section label -> the card names listed under it, in order. */
function sections(container: HTMLElement): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    let current = '';
    for (const el of container.querySelectorAll('.bp-section-label, .bp-card-name')) {
        if (el.classList.contains('bp-section-label')) {
            current = (el.textContent || '').replace(/\s*\(\d+\)$/, '');
            out[current] = [];
        } else {
            out[current].push(el.textContent || '');
        }
    }
    return out;
}

describe('BullpenPanel used players', () => {
    // The state after: starter pulled for a reliever, that reliever pulled
    // for a second one, and a bench bat pinch-hitting for the 3-hole hitter.
    // The server keeps departed players only in archivedPlayers.
    const pulledStarter = makePitcher('Pedro Martinez|\'04|UL|10|Red Sox', { name: 'Pedro Martinez', assignedPosition: 'Starter-1' });
    const pulledReliever = makePitcher('Alan Embree|\'04|UL|11|Red Sox', { name: 'Alan Embree', role: 'Reliever', assignedPosition: 'Reliever' });
    const replacedHitter = makeHitter('Kevin Millar|\'04|UL|12|Red Sox', { name: 'Kevin Millar', assignedPosition: '1B' });
    const team = makeTeam('h', {
        pitcher: makePitcher('closer', { name: 'Keith Foulke', role: 'Closer', assignedPosition: 'Closer' }),
        bullpen: [makePitcher('sp2', { name: 'Curt Schilling', assignedPosition: 'Starter-2' })],
        usedPlayers: [pulledStarter.cardId, pulledReliever.cardId, replacedHitter.cardId],
        archivedPlayers: {
            [pulledStarter.cardId]: pulledStarter,
            [pulledReliever.cardId]: pulledReliever,
            [replacedHitter.cardId]: replacedHitter,
        },
    });

    it('lists each departed player by name under the right heading', () => {
        const { container } = render(
            <BullpenPanel team={team} side="home" onClose={vi.fn()} onHover={vi.fn()} onLeave={vi.fn()} />,
        );
        expect(sections(container)).toEqual({
            'STARTING ROTATION': ['SP1 — Pedro Martinez (used)', 'SP2 — Curt Schilling'],
            'NOT AVAILABLE BULLPEN': ['Alan Embree'],
            'NOT AVAILABLE BENCH': ['Kevin Millar'],
        });
    });

    it('falls back to the name part of the id when no card was archived', () => {
        const legacy = makeTeam('h', { usedPlayers: ['Kevin Millar|\'04|UL|12|Red Sox'] });
        const { container } = render(
            <BullpenPanel team={legacy} side="home" onClose={vi.fn()} onHover={vi.fn()} onLeave={vi.fn()} />,
        );
        expect(sections(container)['NOT AVAILABLE BULLPEN']).toEqual(['Kevin Millar']);
    });
});

describe('BullpenPanel title', () => {
    const props = { team: makeTeam('h'), onClose: vi.fn(), onHover: vi.fn(), onLeave: vi.fn() };

    it("says whose panel it is when the viewer's side is known", () => {
        const { getByRole, unmount } = render(<BullpenPanel {...props} side="home" myRole="home" />);
        expect(getByRole('dialog').getAttribute('aria-label')).toBe('MY BULLPEN & BENCH');
        unmount();
        render(<BullpenPanel {...props} side="away" myRole="home" />);
        expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('OPP BULLPEN & BENCH');
    });

    it('falls back to HOME / AWAY', () => {
        const { getByRole } = render(<BullpenPanel {...props} side="away" />);
        expect(getByRole('dialog').getAttribute('aria-label')).toBe('AWAY BULLPEN & BENCH');
    });
});

describe('BullpenPanel rows', () => {
    it('shows the numbers that matter for a reliever and a bench bat', () => {
        const team = makeTeam('h', {
            bullpen: [makePitcher('rp', { name: 'Mariano Rivera', role: 'Closer', control: 5, ip: 1, assignedPosition: 'Closer' })],
            bench: [makeHitter('bn', { name: 'Carl Crawford', onBase: 9, speed: 24, positions: [{ position: 'LF', fielding: 2 }, { position: 'RF', fielding: 2 }] })],
        });
        const { container } = render(
            <BullpenPanel team={team} side="home" onClose={vi.fn()} onHover={vi.fn()} onLeave={vi.fn()} />,
        );
        const stats = [...container.querySelectorAll('.bp-card-stats')].map(e => e.textContent);
        expect(stats).toContain('Ctrl 5 | IP 1 | Closer');
        expect(stats).toContain('OB 9 | Spd 24 | LF+2 RF+2');
    });
});
