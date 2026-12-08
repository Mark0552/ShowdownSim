import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import type { RollType } from '../../engine/gameEngine';
import DiceSpinner from './DiceSpinner';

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
