import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import BoxScore from './BoxScore';
import type { PitcherStats, TeamState } from '../../engine/gameEngine';
import { makePitcher, makeTeam } from './panelTestFixtures';

const line = (over: Partial<PitcherStats>): PitcherStats =>
    ({ ip: 0, h: 0, r: 0, bb: 0, ibb: 0, so: 0, hr: 0, bf: 0, ...over });

/** A team as the server sends it, including the in-progress outs counter. */
const serverTeam = (over: Partial<TeamState>) => makeTeam('h', over);

/** IP / ERA / WHIP cells of the pitching row for `name`. */
function pitchingLine(name: string) {
    const cells = [...screen.getByText(name).closest('tr')!.querySelectorAll('td')].map(td => td.textContent);
    // PITCHER IP H R BB IBB SO HR BF ERA WHIP
    return { ip: cells[1], era: cells[9], whip: cells[10] };
}

const show = (homeTeam: TeamState) =>
    render(<BoxScore awayTeam={makeTeam('a')} homeTeam={homeTeam} awayName="Away" homeName="Home" />);

describe('BoxScore pitching line', () => {
    it('counts the outs of the half-inning in progress', () => {
        // Three runs in, two outs recorded, inning not over: nothing credited to ip yet.
        show(serverTeam({
            pitcher: makePitcher('sp', { name: 'Rough Start' }),
            pitcherStats: { sp: line({ ip: 0, h: 4, r: 3, bb: 1, bf: 7 }) },
            outsRecordedByCurrentPitcher: 2,
        }));
        expect(pitchingLine('Rough Start')).toEqual({ ip: '0.2', era: '40.50', whip: '7.50' });
    });

    it('adds in-progress outs only to the pitcher who is on the mound', () => {
        const starter = makePitcher('sp', { name: 'Pulled Starter' });
        show(serverTeam({
            pitcher: makePitcher('rp', { name: 'New Arm', role: 'Reliever' }),
            archivedPlayers: { sp: starter },
            usedPlayers: ['sp'],
            pitcherStats: {
                sp: line({ ip: 16, h: 5, r: 2, bb: 2, bf: 24 }),
                rp: line({ ip: 3, h: 0, r: 0, bb: 0, bf: 4 }),
            },
            outsRecordedByCurrentPitcher: 1,
        }));
        expect(pitchingLine('Pulled Starter').ip).toBe('5.1');
        expect(pitchingLine('New Arm').ip).toBe('1.1');
    });

    it('counts intentional walks in WHIP', () => {
        show(serverTeam({
            pitcher: makePitcher('sp', { name: 'Careful' }),
            pitcherStats: { sp: line({ ip: 3, h: 1, bb: 0, ibb: 1, bf: 5 }) },
        }));
        expect(pitchingLine('Careful').whip).toBe('2.00');
    });

    it('shows a dash for ERA and WHIP before the first out', () => {
        show(serverTeam({
            pitcher: makePitcher('sp', { name: 'Just In' }),
            pitcherStats: { sp: line({ h: 1, bf: 1 }) },
        }));
        expect(pitchingLine('Just In')).toEqual({ ip: '0.0', era: '-', whip: '-' });
    });
});

describe('BoxScore name cells', () => {
    it('open the card preview on a tap, as well as on hover', () => {
        const onCardHover = vi.fn();
        render(<BoxScore awayTeam={makeTeam('a')} onCardHover={onCardHover} onCardLeave={() => {}}
            homeTeam={serverTeam({ pitcher: makePitcher('sp', { name: 'Tapped Arm' }), pitcherStats: { sp: line({ bf: 3, ip: 3 }) } })}
            awayName="Away" homeName="Home" />);

        fireEvent.click(screen.getByText('Tapped Arm'));

        expect(onCardHover).toHaveBeenCalledWith('sp');
    });
});
