import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import Scoreboard, { svgTeamLabel, visibleInnings } from './Scoreboard';
import { makeTeam } from './panelTestFixtures';

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

// SVG geometry: the table is centred in the 1400-wide board, and the first
// inning column starts after the 100px team column.
const COL_W = 40;
const FIRST_INNING_X = 392 + 100;

describe('visibleInnings', () => {
    it('shows innings 1-9 through regulation', () => {
        expect(visibleInnings(range(9), 1)).toEqual(range(9));
        expect(visibleInnings(range(9), 9)).toEqual(range(9));
    });

    it('slides the window so an extra inning is the last column', () => {
        expect(visibleInnings(range(10), 10)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
        expect(visibleInnings(range(14), 14)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14]);
    });

    it('follows the frozen display inning, not the live inning count', () => {
        // Live state already reached the 10th; the board is still showing the 9th.
        expect(visibleInnings(range(10), 9)).toEqual(range(9));
    });
});

describe('team names', () => {
    it('desktop: cuts a long name with an ellipsis, not mid-word', () => {
        expect(svgTeamLabel('skipper_joe')).toBe('SKIPPER_J\u2026');
        expect(svgTeamLabel('the_big_unit_51')).toBe('THE_BIG_U\u2026');
        expect(svgTeamLabel('Small Ball')).toBe('SMALL BALL');
    });

    it('mobile: keeps the whole name for CSS to cut, with the full name on hover', () => {
        const { container } = render(<Scoreboard layout="html" {...extraInningsProps()} awayName="the_big_unit_51" />);
        const name = container.querySelector('tbody tr td.team-col .gb-m-sb-team');
        expect(name?.textContent).toBe('THE_BIG_UNIT_51');
        expect(name?.getAttribute('title')).toBe('the_big_unit_51');
    });
});

function extraInningsProps() {
    // Tied 2-2 after nine, away scored 3 in the top of the 11th.
    const awayTeam = makeTeam('a', { runsPerInning: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3] });
    const homeTeam = makeTeam('h', { runsPerInning: [0, 0, 0, 0, 0, 0, 0, 0, 2, 0] });
    return {
        awayTeam, homeTeam, awayName: 'Away', homeName: 'Home',
        innings: range(11),
        displayInning: 11,
        displayHalfInning: 'top',
        displayScore: { away: 5, home: 2 },
        displayOuts: 1,
        isOver: false,
    };
}

describe('Scoreboard in extra innings', () => {
    it('mobile table shows the current extra inning and its runs', () => {
        const { container } = render(<Scoreboard layout="html" {...extraInningsProps()} />);
        const headers = [...container.querySelectorAll('thead th')].map(th => th.textContent);
        expect(headers).toEqual(['TEAM', '3', '4', '5', '6', '7', '8', '9', '10', '11', 'R']);
        expect(container.querySelector('thead th.cur')?.textContent).toBe('11');

        const [awayRow, homeRow] = [...container.querySelectorAll('tbody tr')];
        const awayCells = [...awayRow.querySelectorAll('td')].map(td => td.textContent);
        // team, innings 3..11, R
        expect(awayCells).toEqual(['AWAY', '0', '0', '0', '0', '0', '0', '0', '0', '3', '5']);
        expect(awayRow.querySelector('td.batting')?.textContent).toBe('3');
        // Home has not batted in the 11th yet.
        const homeCells = [...homeRow.querySelectorAll('td')].map(td => td.textContent);
        expect(homeCells).toEqual(['HOME', '0', '0', '0', '0', '0', '0', '2', '0', '—', '2']);
    });

    it('desktop SVG shows the current extra inning with the gold column marker', () => {
        const { container } = render(<svg><Scoreboard {...extraInningsProps()} /></svg>);
        const texts = [...container.querySelectorAll('text')].map(t => t.textContent);
        expect(texts.slice(0, 11)).toEqual(['TEAM', '3', '4', '5', '6', '7', '8', '9', '10', '11', 'R']);

        const marker = container.querySelector('rect[fill="none"][stroke="#d4a018"][stroke-width="2"]');
        expect(marker).not.toBeNull();
        // Last of the nine columns.
        expect(marker?.getAttribute('x')).toBe(String(FIRST_INNING_X + 8 * COL_W));
    });

    it('desktop SVG is unchanged in regulation: inning N sits in column N', () => {
        const props = { ...extraInningsProps(), innings: range(9), displayInning: 4 };
        const { container } = render(<svg><Scoreboard {...props} /></svg>);
        const texts = [...container.querySelectorAll('text')].map(t => t.textContent);
        expect(texts.slice(0, 11)).toEqual(['TEAM', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'R']);
        const marker = container.querySelector('rect[fill="none"][stroke="#d4a018"][stroke-width="2"]');
        expect(marker?.getAttribute('x')).toBe(String(FIRST_INNING_X + 3 * COL_W));
    });
});
