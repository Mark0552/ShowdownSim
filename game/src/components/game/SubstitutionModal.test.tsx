import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SubstitutionModal from './SubstitutionModal';
import { makeHitter, makeState, makeTeam } from './testFixtures';

// The modal only uses the card pool for hover tooltips.
vi.mock('../../data/cardData', () => ({
    loadCards: () => Promise.resolve({ hitters: [], pitchers: [], all: [] }),
}));

const row = (name: string) => screen.getByText(name).closest('button') as HTMLButtonElement;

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
