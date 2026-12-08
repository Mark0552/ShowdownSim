import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

// App is the router: every page is replaced by a stub that names itself, so
// the tests can see which page App decided to show.
const page = vi.hoisted(() => (name: string) => ({
    default: (props: any) => (
        <div data-testid="page">
            {name}{props.gameId ? `:${props.gameId}` : ''}
            {props.onLogin && <button onClick={props.onLogin}>log in</button>}
            {props.onEditLineup && <button onClick={() => props.onEditLineup(null)}>new lineup</button>}
            {props.onBack && <button onClick={props.onBack}>back</button>}
        </div>
    ),
}));
vi.mock('./pages/LoginPage', () => page('login'));
vi.mock('./pages/MainMenu', () => page('menu'));
vi.mock('./pages/LineupsPage', () => page('lineups'));
vi.mock('./pages/LobbyPage', () => page('lobby'));
vi.mock('./pages/GamePage', () => page('game'));
vi.mock('./pages/DraftPage', () => page('draft'));
vi.mock('./pages/StatsPage', () => page('stats'));
vi.mock('./pages/SimulationPage', () => page('simulation'));
vi.mock('./pages/PricingPage', () => page('pricing'));
vi.mock('./pages/RulesPage', () => page('rules'));
vi.mock('./pages/StrategyCardsPage', () => page('strategy-cards'));
vi.mock('./pages/TeamBuilder', () => page('builder'));

vi.mock('./data/cardData', () => ({ loadCards: vi.fn() }));
vi.mock('./lib/auth', () => ({ getUser: vi.fn(), getUsername: () => 'mark' }));
vi.mock('./lib/supabase', () => ({
    supabase: {
        auth: {
            onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: () => {} } } })),
        },
    },
}));

import App from './App';
import { loadCards } from './data/cardData';
import { getUser } from './lib/auth';

const shownPage = async () => (await screen.findByTestId('page')).firstChild?.textContent;

beforeEach(() => {
    window.location.hash = '';
    vi.mocked(loadCards).mockReset().mockResolvedValue({ hitters: [], pitchers: [], all: [] });
    vi.mocked(getUser).mockReset().mockResolvedValue(null);
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe('App card loading', () => {
    it('offers a retry when the card data cannot be loaded, and recovers', async () => {
        vi.mocked(loadCards)
            .mockRejectedValueOnce(new Error('Unexpected token < in JSON'))
            .mockResolvedValue({ hitters: [], pitchers: [], all: [] });
        render(<App />);

        expect(await screen.findByText(/Could not load the card data/)).toBeTruthy();
        expect(screen.queryByText('Loading cards...')).toBeNull();

        fireEvent.click(screen.getByText('Retry'));

        expect(await shownPage()).toBe('login');
        expect(loadCards).toHaveBeenCalledTimes(2);
    });
});
