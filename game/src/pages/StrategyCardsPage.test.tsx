/**
 * Component tests for the Strategy Cards browser, rendered against the real
 * card list with the fetch replaced by an in-test stand-in.
 */

import { describe, test, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import StrategyCardsPage from './StrategyCardsPage';

const CARDS: { Name: string }[] = JSON.parse(
    readFileSync(resolve(__dirname, '../../../simulation/strategy_cards.json'), 'utf8'),
);

function okJson(body: unknown) {
    return { ok: true, status: 200, json: async () => body };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('StrategyCardsPage', () => {
    test('shows the first card and the size of the list', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => okJson(CARDS)));
        render(<StrategyCardsPage onBack={() => {}} />);
        await screen.findByText(`1 / ${CARDS.length}`);
        expect(document.querySelector('.sc-card h2')).not.toBeNull();
    });

    test('reports a failed download with its status and recovers on Retry', async () => {
        const fetchMock = vi.fn(async () => okJson(CARDS));
        fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 500, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as any);
        vi.stubGlobal('fetch', fetchMock);

        render(<StrategyCardsPage onBack={() => {}} />);
        const error = await screen.findByText(/Failed to load strategy cards/);
        expect(error.textContent).toContain('HTTP 500');
        expect(error.textContent).not.toContain('Unexpected token');

        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        await screen.findByText(`1 / ${CARDS.length}`);
        expect(screen.queryByText(/Failed to load strategy cards/)).toBeNull();
    });

    test('folds the filters behind a toggle that counts the matching cards', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => okJson(CARDS)));
        render(<StrategyCardsPage onBack={() => {}} />);
        const toggle = await screen.findByRole('button', { name: new RegExp(`Filters.*All ${CARDS.length} cards`) });
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(document.querySelector('.sc-controls.open')).toBeNull();

        fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(document.querySelector('.sc-controls.open')).not.toBeNull();

        fireEvent.click(screen.getByLabelText("'04"));
        const remaining = CARDS.filter((c: any) => c['Yr.'] !== "'04").length;
        expect(toggle.textContent).toContain(`${remaining} of ${CARDS.length} cards`);
    });

    test('shows icons named in the card text as icon pills, not raw {X} tokens', async () => {
        const card = {
            '#': 23, Name: 'Can of Corn', Type: 'Def', 'Yr.': "'05", expansion: 'Base Set', imagePath: 'x.jpg',
            WhenPlayed: 'Play on a FB result.',
            Description: 'If one of your outfielders has the {G} icon draw a card.',
        };
        vi.stubGlobal('fetch', vi.fn(async () => okJson([card])));
        render(<StrategyCardsPage onBack={() => {}} />);
        await screen.findByText('1 / 1');

        const description = document.querySelectorAll('.sc-section p')[1];
        expect(description.textContent).toBe('If one of your outfielders has the G icon draw a card.');
        expect([...description.querySelectorAll('.sc-icon')].map(e => e.textContent)).toEqual(['G']);
    });

    test('offers a way back from an empty filter result', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => okJson(CARDS)));
        render(<StrategyCardsPage onBack={() => {}} />);
        await screen.findByText(`1 / ${CARDS.length}`);
        fireEvent.click(screen.getByLabelText("'04"));
        fireEvent.click(screen.getByLabelText("'05"));
        expect(screen.getByText('No cards match these filters.')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));

        expect(screen.getByText(`1 / ${CARDS.length}`)).toBeTruthy();
        expect(screen.queryByText('No cards match these filters.')).toBeNull();
    });
});
