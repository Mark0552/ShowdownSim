import { afterEach, describe, expect, it, vi } from 'vitest';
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

describe('card popups', () => {
    const card = {
        id: 'sub', name: 'Sub Hitter', team: 'Team', cardNum: 1, edition: 'UL', year: '04',
        expansion: 'Base', points: 100, onBase: 10, speed: 12, positions: [], hand: 'R', icons: [],
        chart: { SO: null, GB: null, FB: null, W: null, S: null, SPlus: null, DB: null, TR: null, HR: null },
        imagePath: '', type: 'hitter',
    };
    const popup = () => document.querySelector('.card-tooltip');
    // The bench row (the swap preview repeats the name once it is picked).
    const benchRow = () => document.querySelector('.sm-player-row') as HTMLButtonElement;

    /** jsdom has no matchMedia; the modal uses it to tell the phone layout. */
    function setPhoneLayout(phone: boolean) {
        vi.stubGlobal('matchMedia', (query: string) => ({
            matches: phone && query.includes('max-width'), media: query, onchange: null,
            addEventListener: () => {}, removeEventListener: () => {},
            addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
        }));
    }

    async function renderPinchHit() {
        vi.mocked(loadCards).mockResolvedValueOnce({ hitters: [], pitchers: [], all: [card] } as never);
        render(<SubstitutionModal state={makeState({ inning: 8, awayTeam: makeTeam('a', { bench: [makeHitter('sub')] }) })}
            myRole="away" initialTab="PH" onAction={vi.fn()} onClose={vi.fn()} />);
        await act(async () => { await Promise.resolve(); });
    }

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('opens on desktop only after the pointer rests on a row', async () => {
        setPhoneLayout(false);
        await renderPinchHit();
        vi.useFakeTimers();

        // Passing over a row on the way down the list shows nothing.
        fireEvent.mouseEnter(benchRow());
        act(() => { vi.advanceTimersByTime(200); });
        fireEvent.mouseLeave(benchRow(), { relatedTarget: document.body });
        act(() => { vi.advanceTimersByTime(400); });
        expect(popup()).toBeNull();

        fireEvent.mouseEnter(benchRow());
        act(() => { vi.advanceTimersByTime(400); });
        expect(popup()).not.toBeNull();

        // Moving onto the popup keeps it; leaving for anything else closes it.
        fireEvent.mouseLeave(benchRow(), { relatedTarget: popup() });
        expect(popup()).not.toBeNull();
        fireEvent.mouseLeave(benchRow(), { relatedTarget: document.body });
        expect(popup()).toBeNull();
    });

    it('does not pop up when a row is tapped on the phone; the card button opens it', async () => {
        setPhoneLayout(true);
        await renderPinchHit();
        vi.useFakeTimers();

        // A tap fires mouseenter and click.
        fireEvent.mouseEnter(benchRow());
        fireEvent.click(benchRow());
        act(() => { vi.advanceTimersByTime(1000); });
        expect(popup()).toBeNull();
        expect(benchRow().className).toContain('active');

        fireEvent.click(screen.getByLabelText("Show sub's card"));
        expect(popup()).not.toBeNull();
        // Tapping elsewhere in the list does not close it; its backdrop does.
        fireEvent.mouseLeave(benchRow(), { relatedTarget: document.body });
        expect(popup()).not.toBeNull();
        fireEvent.click(document.querySelector('.ct-backdrop')!);
        expect(popup()).toBeNull();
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
