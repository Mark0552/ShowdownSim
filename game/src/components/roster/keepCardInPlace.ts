import { useLayoutEffect, useRef } from 'react';

/** The nearest ancestor that scrolls along the given axis. */
function scroller(el: HTMLElement, axis: 'x' | 'y'): HTMLElement | null {
    for (let node = el.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        const overflow = axis === 'x' ? style.overflowX : style.overflowY;
        const room = axis === 'x' ? node.scrollWidth > node.clientWidth : node.scrollHeight > node.clientHeight;
        if ((overflow === 'auto' || overflow === 'scroll') && room) return node;
    }
    return null;
}

/**
 * Reorder arrows on the phone move a card one place, which used to slide it
 * out from under the finger: the next tap in the same spot then hit the card
 * that had taken its place and moved that one back. Call `remember` with the
 * card about to move (its element carries `data-card-id`); after the next
 * render the surrounding scroller is shifted by however far the card moved,
 * so it stays under the finger.
 */
export function useKeepCardInPlace() {
    const rootRef = useRef<HTMLDivElement>(null);
    const pending = useRef<{ cardId: string; left: number; top: number } | null>(null);

    useLayoutEffect(() => {
        const moved = pending.current;
        if (!moved || !rootRef.current) return;
        pending.current = null;
        const el = Array.from(rootRef.current.querySelectorAll<HTMLElement>('[data-card-id]'))
            .find(node => node.dataset.cardId === moved.cardId);
        if (!el) return;
        const now = el.getBoundingClientRect();
        const dx = now.left - moved.left;
        const dy = now.top - moved.top;
        const row = dx ? scroller(el, 'x') : null;
        if (row) row.scrollLeft += dx;
        const column = dy ? scroller(el, 'y') : null;
        if (column) column.scrollTop += dy;
    });

    const remember = (cardId: string, el: Element | null) => {
        if (!el) return;
        const r = el.getBoundingClientRect();
        pending.current = { cardId, left: r.left, top: r.top };
    };

    return { rootRef, remember };
}
