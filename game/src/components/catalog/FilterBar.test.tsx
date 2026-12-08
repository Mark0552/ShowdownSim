import { describe, test, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { DEFAULT_FILTERS, type FilterState, type FilterOptions } from '../../data/filters';
import FilterBar from './FilterBar';

const OPTIONS: FilterOptions = {
    teams: ['Yankees'], years: ["'04"], expansions: ['Base'], editions: ['UL'],
    statBounds: {
        points: { min: 10, max: 800 }, onBase: { min: 7, max: 16 }, speed: { min: 8, max: 25 },
        control: { min: 0, max: 6 }, ip: { min: 1, max: 9 },
    },
    icons: ['SB', 'V'],
};

function renderBar(filters: Partial<FilterState>, extra: { positionLocked?: boolean } = {}) {
    const { container } = render(
        <FilterBar
            filters={{ ...DEFAULT_FILTERS, ...filters }}
            options={OPTIONS}
            onChange={vi.fn()}
            onRulesChange={vi.fn()}
            onClear={vi.fn()}
            resultCount={5}
            totalCount={10}
            {...extra}
        />,
    );
    return {
        chipCount: () => container.querySelector('.filter-more-count')?.textContent ?? null,
        positionSelect: () => container.querySelector<HTMLSelectElement>('.filter-row select')!,
    };
}

describe('"More filters" chip count', () => {
    test('does not count the always-visible position and team selects', () => {
        const { chipCount } = renderBar({ type: 'hitter', position: 'SS', team: 'Yankees' });
        expect(chipCount()).toBeNull();
    });

    test('counts what the collapse hides: year, set, edition and each rule', () => {
        const { chipCount } = renderBar({
            year: "'04",
            rules: [{ kind: 'range', field: 'onBase', min: 12, max: null }, { kind: 'icon', icon: 'SB' }],
        });
        expect(chipCount()).toBe('3');
    });
});

describe('position select', () => {
    test('is editable by default', () => {
        expect(renderBar({}).positionSelect().disabled).toBe(false);
    });

    test('is disabled while something else decides the position', () => {
        expect(renderBar({ type: 'hitter', position: '2B' }, { positionLocked: true }).positionSelect().disabled).toBe(true);
    });
});
