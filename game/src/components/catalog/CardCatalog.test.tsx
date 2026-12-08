import { describe, test, expect, vi, beforeAll } from 'vitest';
import { render, fireEvent, act } from '@testing-library/react';
import type { Card, HitterCard } from '../../types/cards';
import type { DragStore } from '../../store/dragStore';
import CardCatalog from './CardCatalog';

beforeAll(() => {
    // jsdom has no matchMedia; the catalog uses it to detect the phone layout.
    window.matchMedia = ((query: string) => ({
        matches: false, media: query, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as typeof window.matchMedia;
});

function hitter(name: string): HitterCard {
    return {
        id: name, name, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points: 100, onBase: 8, speed: 12, hand: 'R',
        positions: [{ position: 'SS', fielding: 2 }], icons: [],
        chart: { SO: null, GB: null, FB: null, W: null, S: null, SPlus: null, DB: null, TR: null, HR: null },
        imagePath: '', type: 'hitter',
    };
}

/** A card that counts how often its tile is rendered: the tile reads
 *  `team` exactly once per render. */
function countedCard(name: string) {
    const card = hitter(name);
    let renders = 0;
    Object.defineProperty(card, 'team', { get: () => { renders += 1; return 'TST'; }, enumerable: true });
    return { card, renders: () => renders };
}

// The drag store hands out a new object on every render of its owner, with
// the same startDrag / endDrag functions inside.
const startDrag = vi.fn();
const endDrag = vi.fn();
const newDragStore = (): DragStore => ({ draggedCard: null, eligibleSlots: new Set(), startDrag, endDrag });

const tile = (container: HTMLElement, name: string) =>
    Array.from(container.querySelectorAll<HTMLElement>('.catalog-card'))
        .find(el => el.querySelector('.catalog-card-name')?.textContent === name)!;

describe('catalog tiles', () => {
    test('are not re-rendered when the parent re-renders with the same cards and roster', () => {
        const a = countedCard('A');
        const b = countedCard('B');
        const cards: Card[] = [a.card, b.card];
        const roster = new Set<string>();

        const { rerender } = render(
            <CardCatalog cards={cards} rosterCardIds={roster} onAddCard={() => {}} dragStore={newDragStore()} />,
        );
        expect([a.renders(), b.renders()]).toEqual([1, 1]);

        // What an unrelated state change upstream looks like from here: a
        // new onAddCard closure and a new drag store object.
        rerender(<CardCatalog cards={cards} rosterCardIds={roster} onAddCard={() => {}} dragStore={newDragStore()} />);
        rerender(<CardCatalog cards={cards} rosterCardIds={roster} onAddCard={() => {}} dragStore={newDragStore()} />);
        expect([a.renders(), b.renders()]).toEqual([1, 1]);
    });

    test('showing and hiding the hover tooltip does not re-render them', () => {
        vi.useFakeTimers();
        try {
            const a = countedCard('A');
            const b = countedCard('B');
            const { container } = render(
                <CardCatalog cards={[a.card, b.card]} rosterCardIds={new Set()} onAddCard={() => {}} dragStore={newDragStore()} />,
            );
            fireEvent.mouseEnter(tile(container, 'A'));
            act(() => { vi.advanceTimersByTime(400); });
            expect(container.querySelector('.card-tooltip')).not.toBeNull();
            fireEvent.mouseLeave(tile(container, 'A'));
            expect(container.querySelector('.card-tooltip')).toBeNull();
            // The tooltip itself reads the hovered card once; the tile does not.
            expect([a.renders(), b.renders()]).toEqual([2, 1]);
        } finally {
            vi.useRealTimers();
        }
    });

    test('only the tile whose roster state changed is re-rendered', () => {
        const a = countedCard('A');
        const b = countedCard('B');
        const cards: Card[] = [a.card, b.card];
        const { container, rerender } = render(
            <CardCatalog cards={cards} rosterCardIds={new Set()} onAddCard={() => {}} dragStore={newDragStore()} />,
        );
        rerender(<CardCatalog cards={cards} rosterCardIds={new Set(['A'])} onAddCard={() => {}} dragStore={newDragStore()} />);
        expect([a.renders(), b.renders()]).toEqual([2, 1]);
        expect(tile(container, 'A').textContent).toContain('On Roster');
        expect(tile(container, 'B').textContent).not.toContain('On Roster');
    });

    test('a tap reaches the onAddCard from the latest render', () => {
        const first = vi.fn();
        const latest = vi.fn();
        const cards: Card[] = [hitter('A')];
        const roster = new Set<string>();
        const { container, rerender } = render(
            <CardCatalog cards={cards} rosterCardIds={roster} onAddCard={first} dragStore={newDragStore()} />,
        );
        rerender(<CardCatalog cards={cards} rosterCardIds={roster} onAddCard={latest} dragStore={newDragStore()} />);
        fireEvent.click(tile(container, 'A'));
        expect(first).not.toHaveBeenCalled();
        expect(latest).toHaveBeenCalledWith(cards[0]);
    });

    test('a card already on the roster cannot be tapped or dragged', () => {
        const onAddCard = vi.fn();
        const { container } = render(
            <CardCatalog cards={[hitter('A')]} rosterCardIds={new Set(['A'])} onAddCard={onAddCard} dragStore={newDragStore()} />,
        );
        fireEvent.click(tile(container, 'A'));
        expect(onAddCard).not.toHaveBeenCalled();
        expect(tile(container, 'A').getAttribute('draggable')).toBe('false');
    });

    test('a new list starts at the top; a roster change keeps the scroll', () => {
        const cards: Card[] = [hitter('A'), hitter('B')];
        const roster = new Set<string>();
        const { container, rerender } = render(
            <CardCatalog cards={cards} rosterCardIds={roster} onAddCard={() => {}} dragStore={newDragStore()} />,
        );
        const list = container.querySelector<HTMLElement>('.card-catalog')!;
        list.scrollTop = 300;
        rerender(<CardCatalog cards={cards} rosterCardIds={new Set(['A'])} onAddCard={() => {}} dragStore={newDragStore()} />);
        expect(list.scrollTop).toBe(300);
        rerender(<CardCatalog cards={[cards[1]]} rosterCardIds={new Set(['A'])} onAddCard={() => {}} dragStore={newDragStore()} />);
        expect(list.scrollTop).toBe(0);
    });
});
