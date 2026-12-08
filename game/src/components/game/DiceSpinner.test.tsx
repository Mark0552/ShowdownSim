import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StrictMode } from 'react';
import { render, act } from '@testing-library/react';
import type { RollType } from '../../engine/gameEngine';
import DiceSpinner, { DICE_ANIMATION_MS, pitchIconTerms } from './DiceSpinner';

vi.mock('../../lib/sounds', () => ({ playSound: vi.fn() }));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function renderSpinner(rollType: RollType | null, over: Partial<Parameters<typeof DiceSpinner>[0]> = {}) {
    return render(
        <svg>
            <DiceSpinner cx={1000} botY={770} roll={11} rollType={rollType} triggerKey="seq-1" {...over} />
        </svg>,
    );
}

describe('DiceSpinner header', () => {
    it.each<[RollType, string]>([
        ['sp', 'SP'],
        ['pitch', 'PITCH'],
        ['swing', 'SWING'],
        ['fielding', 'FIELDING'],
        ['extra_base', 'OF THROW'],
        ['steal', 'CATCHER THROW'],
        ['bunt', 'BUNT'],
    ])('labels a %s roll %s', (rollType, label) => {
        const { container } = renderSpinner(rollType);
        expect(container.querySelector('text')?.textContent).toBe(label);
    });

    it('falls back to the raw type for a roll it does not know', () => {
        const { container } = renderSpinner('coin_flip' as RollType);
        expect(container.querySelector('text')?.textContent).toBe('COIN_FLIP');
    });
});

describe('DiceSpinner completion', () => {
    it('reports completion once the spin and settle pause have run', () => {
        const onAnimationComplete = vi.fn();
        renderSpinner('pitch', { onAnimationComplete });
        act(() => { vi.advanceTimersByTime(DICE_ANIMATION_MS - 1); });
        expect(onAnimationComplete).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(1); });
        expect(onAnimationComplete).toHaveBeenCalledTimes(1);
    });

    it('still completes when its effect is torn down and re-run for the same roll', () => {
        // StrictMode mounts every effect twice (setup, cleanup, setup). The
        // board stays frozen until this callback fires, so a cancelled spin
        // has to start over rather than stay cancelled.
        const onAnimationComplete = vi.fn();
        render(
            <StrictMode>
                <svg>
                    <DiceSpinner cx={1000} botY={770} roll={11} rollType="pitch" triggerKey="seq-1"
                        onAnimationComplete={onAnimationComplete} />
                </svg>
            </StrictMode>,
        );
        act(() => { vi.advanceTimersByTime(DICE_ANIMATION_MS); });
        expect(onAnimationComplete).toHaveBeenCalledTimes(1);
    });

    it('does not restart a spin when the parent passes a new callback', () => {
        const first = vi.fn();
        const second = vi.fn();
        const { rerender } = renderSpinner('pitch', { onAnimationComplete: first });
        act(() => { vi.advanceTimersByTime(DICE_ANIMATION_MS - 100); });
        rerender(
            <svg>
                <DiceSpinner cx={1000} botY={770} roll={11} rollType="pitch" triggerKey="seq-1" onAnimationComplete={second} />
            </svg>,
        );
        act(() => { vi.advanceTimersByTime(100); });
        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledTimes(1);
    });

    it('spins again for a new roll', () => {
        const onAnimationComplete = vi.fn();
        const { rerender } = renderSpinner('pitch', { onAnimationComplete });
        act(() => { vi.advanceTimersByTime(DICE_ANIMATION_MS); });
        rerender(
            <svg>
                <DiceSpinner cx={1000} botY={770} roll={4} rollType="swing" triggerKey="seq-2" onAnimationComplete={onAnimationComplete} />
            </svg>,
        );
        act(() => { vi.advanceTimersByTime(DICE_ANIMATION_MS); });
        expect(onAnimationComplete).toHaveBeenCalledTimes(2);
    });
});

describe('pitch equation', () => {
    it('names each icon bonus after its icon', () => {
        expect(pitchIconTerms(0, 0)).toEqual([]);
        expect(pitchIconTerms(3, 0)).toEqual(['+ 3(20)']);
        expect(pitchIconTerms(3, 3)).toEqual(['+ 3(RP)']);
        expect(pitchIconTerms(6, 3)).toEqual(['+ 3(RP)', '+ 3(20)']);
    });

    it.each([
        ['RP bonus for the inning', 3, '12 + 4(C) + 3(RP) = 19'],
        ['20 icon on this pitch', 0, '12 + 4(C) + 3(20) = 19'],
    ])('shows a %s', (_name, rpBonus, equation) => {
        const { container } = renderSpinner('pitch', {
            roll: 12, pitchRoll: 12, pitchControl: 4, controlModifier: 3, rpBonus, pitchTotal: 19, batterOnBase: 10,
        });
        act(() => { vi.advanceTimersByTime(DICE_ANIMATION_MS); });
        const texts = Array.from(container.querySelectorAll('text')).map(t => t.textContent);
        expect(texts).toContain(equation);
    });
});
