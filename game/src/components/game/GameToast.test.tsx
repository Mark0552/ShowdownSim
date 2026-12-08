import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import GameToast from './GameToast';

afterEach(() => { vi.useRealTimers(); });

const colourOf = (text: string) => {
    const toast = Array.from(document.querySelectorAll<HTMLElement>('.game-toast')).find(t => t.textContent === text);
    return toast?.style.getPropertyValue('--toast-color');
};

describe('GameToast', () => {
    it('tints a play for the half it happened in, even when the next half starts in the same update', () => {
        vi.useFakeTimers();
        const start = ['--- Top of 1 ---'];
        const { rerender } = render(<GameToast gameLog={start} diceAnimating={false} myRole="home" />);

        // The away side's homer is bad news for the home viewer...
        rerender(<GameToast gameLog={[...start, 'Solo home run!']} diceAnimating={false} myRole="home" />);
        act(() => { vi.advanceTimersByTime(10); });
        expect(colourOf('Solo home run!')).toBe('#e94560');

        // ...and the third out, logged with the next half's marker, is good news.
        rerender(<GameToast gameLog={[...start, 'Solo home run!', 'Batter out on a popup', '--- Bottom of 1 ---']} diceAnimating={false} myRole="home" />);
        // Each toast of a batch follows the one before by 400 ms.
        act(() => { vi.advanceTimersByTime(500); });
        expect(colourOf('Batter out on a popup')).toBe('#4ade80');
        expect(colourOf('Bottom of 1')).toBe('#d4a018');
    });
});
