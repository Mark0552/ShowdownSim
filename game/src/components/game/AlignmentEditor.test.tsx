import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import AlignmentEditor from './AlignmentEditor';
import { LINEUP_SLOTS, makeHitter, makeState, makeTeam } from './panelTestFixtures';
import type { PlayerSlot } from '../../engine/gameEngine';

const pos = (...ps: string[]) => ps.map(position => ({ position, fielding: 1 }));

/** Native positions for the nine lineup hitters, in LINEUP_SLOTS order. */
const NATIVE: Record<string, ReturnType<typeof pos>> = {
    C: pos('C'), '1B': pos('1B'), '2B': pos('2B', 'SS'), '3B': pos('3B'),
    SS: pos('SS', '2B'), 'LF-RF-1': pos('LF', 'RF'), CF: pos('CF'), 'LF-RF-2': pos('LF-RF'), DH: [],
};

function team(bench: PlayerSlot[]) {
    const names = ['Catcher', 'First', 'Second', 'Third', 'Short', 'Left', 'Center', 'Right', 'Hitter'];
    return makeTeam('h', {
        lineup: LINEUP_SLOTS.map((slot, i) => makeHitter(`h${i + 1}`, {
            name: names[i], assignedPosition: slot, positions: NATIVE[slot],
        })),
        bench,
    });
}

function renderEditor(bench: PlayerSlot[]) {
    render(
        <AlignmentEditor
            state={makeState({ inning: 8, phase: 'defense_sub' })}
            team={team(bench)}
            isHomeDefense
            isMyTurn
            allowCancel={false}
            onCommit={vi.fn()}
        />,
    );
}

const cell = (name: string) => screen.getByText(name).closest('.ae-cell') as HTMLElement;
const target = (name: string) =>
    cell(name).classList.contains('ae-cell-dropbad') ? 'bad'
        : cell(name).classList.contains('ae-cell-droptarget') ? 'good'
            : 'none';

describe('AlignmentEditor drop targets', () => {
    const shortstop = makeHitter('b1', { name: 'Bench Short', positions: pos('SS') });
    const outfielder = makeHitter('b2', { name: 'Bench Outfielder', positions: pos('LF-RF') });

    it('marks a swap good only when both cards end up where they can play', () => {
        renderEditor([shortstop, outfielder]);
        fireEvent.click(cell('Short'));

        // Short plays 2B and Second plays SS: a clean trade.
        expect(target('Second')).toBe('good');
        // Short cannot catch.
        expect(target('Catcher')).toBe('bad');
        // Short can DH, but the DH would have to play short.
        expect(target('Hitter')).toBe('bad');
        // From the bench: the shortstop slots straight in, the outfielder cannot.
        expect(target('Bench Short')).toBe('good');
        expect(target('Bench Outfielder')).toBe('bad');
    });

    it('does not offer bench cards as targets for a card picked from the bench', () => {
        renderEditor([shortstop, outfielder]);
        fireEvent.click(cell('Bench Short'));

        expect(target('Bench Outfielder')).toBe('none');
        expect(target('Short')).toBe('good');
        expect(target('Catcher')).toBe('bad');
    });
});

describe('AlignmentEditor accept gating', () => {
    const accept = () => screen.getByText('ACCEPT DEFENSE') as HTMLButtonElement;
    const reason = () => document.querySelector('.ae-actions-reason')?.textContent ?? null;
    const benchCatcher = makeHitter('b1', { name: 'Bench Catcher', positions: pos('C') });

    it('names the out-of-position slot and says why Accept is greyed out', () => {
        // The first baseman is catching, and the bench has a real catcher.
        const t = team([benchCatcher]);
        t.lineup = t.lineup.map(p => p.assignedPosition === 'C' ? { ...p, positions: pos('1B') } : p);
        render(<AlignmentEditor state={makeState({ inning: 8 })} team={t} isHomeDefense isMyTurn allowCancel={false} onCommit={vi.fn()} />);

        expect(screen.getByText(/^C is out of position\./)).toBeTruthy();
        expect(accept().disabled).toBe(true);
        expect(reason()).toBe('Fix C first');

        fireEvent.click(cell('Bench Catcher'));
        fireEvent.click(cell('Catcher'));
        expect(accept().disabled).toBe(false);
        expect(reason()).toBeNull();
    });

    it('says there is nothing to accept before any change', () => {
        renderEditor([benchCatcher]);
        expect(accept().disabled).toBe(true);
        expect(reason()).toBe('No changes yet');
    });
});

describe('AlignmentEditor position hints', () => {
    it('labels a bench card with the positions he can play', () => {
        renderEditor([makeHitter('b1', { name: 'Bench Outfielder', positions: pos('LF', 'RF') })]);
        expect(cell('Bench Outfielder').querySelector('.ae-cell-slot-label')?.textContent).toBe('LF/RF');
    });

    it('adds a short "plays" line only for a lineup card who can play elsewhere', () => {
        renderEditor([]);
        // Second plays 2B and SS; Left plays LF and RF in an LF-RF slot.
        expect(cell('Second').querySelector('.ae-cell-plays')?.textContent).toBe('plays 2B/SS');
        expect(cell('Left').querySelector('.ae-cell-plays')).toBeNull();
        expect(cell('Catcher').querySelector('.ae-cell-plays')).toBeNull();
        expect(cell('Hitter').querySelector('.ae-cell-plays')).toBeNull();
    });
});
