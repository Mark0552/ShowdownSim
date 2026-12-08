import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SubstitutionModal from './SubstitutionModal';
import { makeHitter, makeState, makeTeam } from './panelTestFixtures';

// The modal only uses the card pool for hover tooltips.
vi.mock('../../data/cardData', () => ({
    loadCards: () => Promise.resolve({ hitters: [], pitchers: [], all: [] }),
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
