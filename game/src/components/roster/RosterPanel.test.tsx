import { useEffect } from 'react';
import { describe, test, expect } from 'vitest';
import { render, fireEvent, within } from '@testing-library/react';
import type { PitcherCard, PitcherRole } from '../../types/cards';
import { useTeamStore, type TeamAction } from '../../store/teamStore';
import { useDragStore } from '../../store/dragStore';
import RosterPanel from './RosterPanel';

function pitcher(id: string, role: PitcherRole = 'Starter'): PitcherCard {
    return {
        id, name: id, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points: 100, control: 4, ip: 6, role, hand: 'R', icons: [],
        chart: { PU: null, SO: null, GB: null, FB: null, W: null, S: null, DB: null, HR: null },
        imagePath: '', type: 'pitcher',
    };
}

function Harness({ setup }: { setup: TeamAction[] }) {
    const teamStore = useTeamStore();
    const dragStore = useDragStore();
    const { dispatch } = teamStore;
    useEffect(() => { setup.forEach(dispatch); }, [setup, dispatch]);
    return <RosterPanel teamStore={teamStore} dragStore={dragStore} activeSlot={null} onSlotClick={() => {}} />;
}

function renderRotation(starters: Record<string, string>) {
    const setup: TeamAction[] = Object.entries(starters).map(([slotKey, id]) => ({
        type: 'ADD_TO_SLOT', card: pitcher(id), slotKey,
    }));
    const { container } = render(<Harness setup={setup} />);
    const cells = () => Array.from(container.querySelectorAll<HTMLElement>('.rp-section:first-child .rp-card'));
    return {
        cells,
        /** Pitcher name in SP1..SP4, '' for an empty slot. */
        rotation: () => cells().map(c => c.querySelector('.rp-card-name')?.textContent ?? ''),
    };
}

/** jsdom has no DataTransfer; the handlers only use setData / getData. */
function fakeDataTransfer() {
    const data = new Map<string, string>();
    return {
        setData: (type: string, value: string) => { data.set(type, value); },
        getData: (type: string) => data.get(type) ?? '',
        get types() { return [...data.keys()]; },
        effectAllowed: 'none',
        dropEffect: 'none',
    };
}

function dragOnto(source: HTMLElement, target: HTMLElement) {
    const dataTransfer = fakeDataTransfer();
    fireEvent.dragStart(source, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
}

describe('rotation drag and drop', () => {
    test('dropping a starter on another filled rotation slot swaps the two', () => {
        const { cells, rotation } = renderRotation({ 'Starter-1': 'A', 'Starter-2': 'B' });
        dragOnto(cells()[0], cells()[1]);
        expect(rotation()).toEqual(['B', 'A', '', '']);
    });

    test('dropping a starter on an empty rotation slot moves him there', () => {
        const { cells, rotation } = renderRotation({ 'Starter-1': 'A', 'Starter-2': 'B' });
        dragOnto(cells()[0], cells()[3]);
        expect(rotation()).toEqual(['', 'B', '', 'A']);
    });
});

describe('rotation arrows', () => {
    const arrow = (cell: HTMLElement, label: string) => within(cell).getByLabelText<HTMLButtonElement>(label);

    test('with SP1 empty, "move up" on SP2 moves that pitcher to SP1', () => {
        const { cells, rotation } = renderRotation({ 'Starter-2': 'B' });
        const up = arrow(cells()[1], 'Move up in rotation');
        expect(up.disabled).toBe(false);
        fireEvent.click(up);
        expect(rotation()).toEqual(['B', '', '', '']);
    });

    test('with SP1 empty, "move down" on SP2 moves that pitcher to SP3', () => {
        const { cells, rotation } = renderRotation({ 'Starter-2': 'B' });
        const down = arrow(cells()[1], 'Move down in rotation');
        expect(down.disabled).toBe(false);
        fireEvent.click(down);
        expect(rotation()).toEqual(['', '', 'B', '']);
    });

    test('with a gap ahead of them, "move up" moves only the tapped pitcher', () => {
        const { cells, rotation } = renderRotation({ 'Starter-2': 'B', 'Starter-3': 'C' });
        fireEvent.click(arrow(cells()[1], 'Move up in rotation'));
        expect(rotation()).toEqual(['B', '', 'C', '']);
    });

    test('the first slot cannot move up and the last cannot move down', () => {
        const { cells } = renderRotation({ 'Starter-1': 'A', 'Starter-4': 'D' });
        expect(arrow(cells()[0], 'Move up in rotation').disabled).toBe(true);
        expect(arrow(cells()[0], 'Move down in rotation').disabled).toBe(false);
        expect(arrow(cells()[3], 'Move down in rotation').disabled).toBe(true);
    });
});
