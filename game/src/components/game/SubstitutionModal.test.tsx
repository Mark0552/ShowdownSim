import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import SubstitutionModal from './SubstitutionModal';
import { loadCards } from '../../data/cardData';
import { makeHitter, makeState, makeTeam } from './panelTestFixtures';

// The modal only uses the card pool for hover tooltips.
vi.mock('../../data/cardData', () => ({
    loadCards: vi.fn(() => Promise.resolve({ hitters: [], pitchers: [], all: [] })),
}));

const row = (name: string) => screen.getByText(name).closest('button') as HTMLButtonElement;

describe('backups on the bench', () => {
    const bench = [makeHitter('regular'), makeHitter('cheap', { isBackup: true })];
    const awayBatting = (inning: number) => makeState({
        inning,
        bases: { first: 'a2', second: null, third: null },
        awayTeam: makeTeam('a', { bench }),
    });

    it('cannot be picked to pinch hit before they are allowed in', () => {
        const onAction = vi.fn();
        render(<SubstitutionModal state={awayBatting(4)} myRole="away" initialTab="PH" onAction={onAction} onClose={vi.fn()} />);

        expect(row('cheap').disabled).toBe(true);
        expect(row('cheap').textContent).toContain('BACKUP — TOO EARLY');
        expect(row('regular').disabled).toBe(false);
        expect(row('regular').textContent).not.toContain('BACKUP');

        fireEvent.click(row('cheap'));
        expect((screen.getByText('Confirm Pinch Hit') as HTMLButtonElement).disabled).toBe(true);
    });

    it('cannot be picked to pinch run before they are allowed in', () => {
        render(<SubstitutionModal state={awayBatting(6)} myRole="away" initialTab="PR" onAction={vi.fn()} onClose={vi.fn()} />);
        expect(row('cheap').disabled).toBe(true);
    });

    it('can be picked once the away team reaches the 7th', () => {
        const onAction = vi.fn();
        render(<SubstitutionModal state={awayBatting(7)} myRole="away" initialTab="PH" onAction={onAction} onClose={vi.fn()} />);
        expect(row('cheap').disabled).toBe(false);
        fireEvent.click(row('cheap'));
        fireEvent.click(screen.getByText('Confirm Pinch Hit'));
        expect(onAction).toHaveBeenCalledWith({ type: 'PINCH_HIT', benchCardId: 'cheap', lineupIndex: 0 });
    });

    it('can be picked by the home team from the bottom of the 6th', () => {
        const state = makeState({ inning: 6, halfInning: 'bottom', homeTeam: makeTeam('h', { bench }) });
        render(<SubstitutionModal state={state} myRole="home" initialTab="PH" onAction={vi.fn()} onClose={vi.fn()} />);
        expect(row('cheap').disabled).toBe(false);
    });
});

describe('Pinch Hit', () => {
    it('does not offer the lineup slot of a player who is on base', () => {
        // Away bats; a1 is up, a2 stands on first.
        const state = makeState({
            bases: { first: 'a2', second: null, third: null },
            awayTeam: makeTeam('a', { bench: [makeHitter('bat')] }),
        });
        const onAction = vi.fn();
        render(<SubstitutionModal state={state} myRole="away" initialTab="PH" onAction={onAction} onClose={vi.fn()} />);

        expect(row('a2').disabled).toBe(true);
        expect(row('a2').textContent).toContain('ON BASE');
        expect(row('a3').disabled).toBe(false);

        // The runner's slot cannot be selected: the sub still targets the batter.
        fireEvent.click(row('bat'));
        fireEvent.click(row('a2'));
        fireEvent.click(screen.getByText('Confirm Pinch Hit'));
        expect(onAction).toHaveBeenCalledWith({ type: 'PINCH_HIT', benchCardId: 'bat', lineupIndex: 0 });
    });
});

describe('Pinch Run', () => {
    it('starts on the occupied base when first is empty', () => {
        // Top of the inning: away bats. Runner a3 on second only.
        const state = makeState({
            bases: { first: null, second: 'a3', third: null },
            awayTeam: makeTeam('a', { bench: [makeHitter('speedy')] }),
        });
        const onAction = vi.fn();
        render(<SubstitutionModal state={state} myRole="away" initialTab="PR" onAction={onAction} onClose={vi.fn()} />);

        expect(screen.getByText('Second').closest('button')?.className).toContain('active');
        const confirm = screen.getByText('Confirm Pinch Run') as HTMLButtonElement;
        expect(confirm.disabled).toBe(true);

        fireEvent.click(row('speedy'));
        expect(confirm.disabled).toBe(false);
        fireEvent.click(confirm);
        expect(onAction).toHaveBeenCalledWith({ type: 'PINCH_RUN', base: 'second', benchCardId: 'speedy' });
    });
});

describe('card pool for the popups', () => {
    it('keeps the modal working when the pool cannot be loaded', async () => {
        // An unhandled rejection here fails the run.
        const failure = new Error('offline');
        vi.mocked(loadCards).mockRejectedValueOnce(failure);
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        const onAction = vi.fn();
        render(<SubstitutionModal state={makeState({ inning: 8, awayTeam: makeTeam('a', { bench: [makeHitter('sub')] }) })}
            myRole="away" initialTab="PH" onAction={onAction} onClose={vi.fn()} />);
        await act(async () => { await Promise.resolve(); });

        expect(logged).toHaveBeenCalledWith(expect.any(String), failure);
        fireEvent.click(row('sub'));
        fireEvent.click(screen.getByText('Confirm Pinch Hit'));
        expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ type: 'PINCH_HIT', benchCardId: 'sub' }));
        logged.mockRestore();
    });
});

describe('card popup on a narrow screen', () => {
    const card = {
        id: 'sub', name: 'Sub Hitter', team: 'Team', cardNum: 1, edition: 'UL', year: '04',
        expansion: 'Base', points: 100, onBase: 10, speed: 12, positions: [], hand: 'R', icons: [],
        chart: { SO: null, GB: null, FB: null, W: null, S: null, SPlus: null, DB: null, TR: null, HR: null },
        imagePath: '', type: 'hitter',
    };

    it('stays open when the pointer moves from the row onto the backdrop', async () => {
        vi.mocked(loadCards).mockResolvedValueOnce({ hitters: [], pitchers: [], all: [card] } as never);
        render(<SubstitutionModal state={makeState({ inning: 8, awayTeam: makeTeam('a', { bench: [makeHitter('sub')] }) })}
            myRole="away" initialTab="PH" onAction={vi.fn()} onClose={vi.fn()} />);
        await act(async () => { await Promise.resolve(); });

        fireEvent.mouseEnter(row('sub'));
        const backdrop = document.querySelector('.ct-backdrop');
        expect(backdrop).not.toBeNull();
        fireEvent.mouseLeave(row('sub'), { relatedTarget: backdrop });
        expect(document.querySelector('.card-tooltip')).not.toBeNull();

        // Leaving for anything else still closes it, as on desktop.
        fireEvent.mouseLeave(row('sub'), { relatedTarget: document.body });
        expect(document.querySelector('.card-tooltip')).toBeNull();
    });
});

describe('defensive sub batting spot', () => {
    it('tells where a substitute will bat before the change is accepted', () => {
        // Home is in the field in the top of the 8th; h7 plays CF and bats 7th.
        const state = makeState({
            phase: 'defense_sub', inning: 8,
            homeTeam: makeTeam('h', { bench: [makeHitter('sub')] }),
        });
        render(<SubstitutionModal state={state} myRole="home" initialTab="DS" onAction={vi.fn()} onClose={vi.fn()} />);
        const cell = (name: string) => screen.getByText(name).closest('.ae-cell') as HTMLElement;
        expect(cell('sub').textContent).not.toContain('BATS');

        fireEvent.click(cell('sub'));
        fireEvent.click(cell('h7'));

        expect(cell('sub').textContent).toContain('BATS 7TH');
        // Players who stay keep their spot and need no label.
        expect(cell('h1').textContent).not.toContain('BATS');
    });
});
