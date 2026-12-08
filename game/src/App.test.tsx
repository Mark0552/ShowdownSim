import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react';

// App is the router: every page is replaced by a stub that names itself, so
// the tests can see which page App decided to show.
const page = vi.hoisted(() => (name: string) => ({
    default: (props: any) => (
        <div>
            <span data-testid="page">{props.gameId ? `${name}:${props.gameId}` : name}</span>
            {props.onLogin && <button onClick={props.onLogin}>log in</button>}
            {props.onEditLineup && <button onClick={() => props.onEditLineup(null)}>new lineup</button>}
            {props.onBack && <button onClick={props.onBack}>back</button>}
            {props.onPlay && <button onClick={props.onPlay}>play</button>}
            {props.leaveGuardRef && (
                // Stands in for the builder holding unsaved edits and the
                // user answering its "leave without saving?" prompt.
                <>
                    <button onClick={() => { props.leaveGuardRef.current = () => false; }}>refuse to leave</button>
                    <button onClick={() => { props.leaveGuardRef.current = () => true; }}>agree to leave</button>
                </>
            )}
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

const shownPage = async () => (await screen.findByTestId('page')).textContent;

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

describe('App hash routing', () => {
    const signedIn = () => vi.mocked(getUser).mockResolvedValue({ id: 'me' } as any);
    /** Browser Back/Forward: the hash changes and the event fires. */
    const navigateTo = (hash: string) => act(() => {
        window.location.hash = hash;
        window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    it('restores a game from its hash', async () => {
        signedIn();
        window.location.hash = 'game/abc';
        render(<App />);

        await waitFor(async () => expect(await shownPage()).toBe('game:abc'));
    });

    it('restores a draft from its hash', async () => {
        signedIn();
        window.location.hash = 'draft/d1';
        render(<App />);

        await waitFor(async () => expect(await shownPage()).toBe('draft:d1'));
    });

    it('falls back to the lobby for a game hash without an id', async () => {
        signedIn();
        window.location.hash = 'game/';
        render(<App />);

        await waitFor(async () => expect(await shownPage()).toBe('lobby'));
    });

    it('goes to the menu for a hash that names no page', async () => {
        signedIn();
        window.location.hash = 'nonsense';
        render(<App />);

        await waitFor(async () => expect(await shownPage()).toBe('menu'));
    });

    it('does not reopen the lineup builder from a reload', async () => {
        signedIn();
        window.location.hash = 'builder';
        render(<App />);

        await waitFor(async () => expect(await shownPage()).toBe('menu'));
    });

    it('does not reopen the lineup builder from Back/Forward after it was left', async () => {
        signedIn();
        window.location.hash = 'lineups';
        render(<App />);
        await waitFor(async () => expect(await shownPage()).toBe('lineups'));
        fireEvent.click(screen.getByText('new lineup'));
        expect(await shownPage()).toBe('builder');
        fireEvent.click(screen.getByText('back'));
        expect(await shownPage()).toBe('lineups');

        navigateTo('builder');

        expect(await shownPage()).toBe('lineups');
    });

    describe('browser Back out of the lineup builder', () => {
        const openBuilder = async () => {
            signedIn();
            window.location.hash = 'lineups';
            render(<App />);
            await waitFor(async () => expect(await shownPage()).toBe('lineups'));
            fireEvent.click(screen.getByText('new lineup'));
            expect(await shownPage()).toBe('builder');
        };

        it('stays in the builder when its unsaved-changes prompt is declined', async () => {
            await openBuilder();
            fireEvent.click(screen.getByText('refuse to leave'));

            navigateTo('lineups');

            expect(await shownPage()).toBe('builder');
            expect(window.location.hash).toBe('#builder');
        });

        it('leaves when the prompt is accepted', async () => {
            await openBuilder();
            fireEvent.click(screen.getByText('agree to leave'));

            navigateTo('lineups');

            expect(await shownPage()).toBe('lineups');
        });

        it('leaves without asking when the builder has nothing to say', async () => {
            await openBuilder();

            navigateTo('menu');

            expect(await shownPage()).toBe('menu');
        });

        it('is not consulted once the builder was left through its own back button', async () => {
            await openBuilder();
            // The stub leaves its refusing guard behind; only the builder
            // being on screen makes it count.
            fireEvent.click(screen.getByText('refuse to leave'));
            fireEvent.click(screen.getByText('back'));
            expect(await shownPage()).toBe('lineups');

            navigateTo('stats');

            expect(await shownPage()).toBe('stats');
        });
    });

    it('ignores hash navigation while signed out', async () => {
        render(<App />);
        expect(await shownPage()).toBe('login');

        navigateTo('lobby');

        expect(await shownPage()).toBe('login');
    });

    it('follows a deep link that was opened before signing in', async () => {
        window.location.hash = 'game/abc';
        render(<App />);
        expect(await shownPage()).toBe('login');

        signedIn();
        fireEvent.click(screen.getByText('log in'));

        await waitFor(async () => expect(await shownPage()).toBe('game:abc'));
    });

    it('goes to the menu after signing in without a deep link', async () => {
        render(<App />);
        expect(await shownPage()).toBe('login');

        signedIn();
        fireEvent.click(screen.getByText('log in'));

        await waitFor(async () => expect(await shownPage()).toBe('menu'));
    });

    it('sends an empty Stats history to the lobby', async () => {
        signedIn();
        render(<App />);
        await waitFor(async () => expect(await shownPage()).toBe('menu'));
        navigateTo('stats');
        expect(await shownPage()).toBe('stats');

        fireEvent.click(screen.getByText('play'));

        expect(await shownPage()).toBe('lobby');
    });

    it('still follows Back/Forward between pages when signed in', async () => {
        signedIn();
        render(<App />);
        await waitFor(async () => expect(await shownPage()).toBe('menu'));

        navigateTo('stats');
        expect(await shownPage()).toBe('stats');
        navigateTo('game/xyz');
        expect(await shownPage()).toBe('game:xyz');
    });
});

describe('App start-up', () => {
    it('shows no sign-in form to a signed-in player while the session is being read', async () => {
        let resolveUser!: (user: any) => void;
        vi.mocked(getUser).mockReturnValue(new Promise(resolve => { resolveUser = resolve; }));
        render(<App />);
        // The cards are in; only the session is still pending.
        await waitFor(() => expect(loadCards).toHaveBeenCalled());
        await act(async () => {});

        expect(screen.queryByTestId('page')).toBeNull();
        expect(screen.getByText('Loading cards...')).toBeTruthy();

        await act(async () => resolveUser({ id: 'me' }));
        expect(await shownPage()).toBe('menu');
    });

    it('does not wait on a stalled session read for more than a few seconds', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            let resolveUser!: (user: any) => void;
            vi.mocked(getUser).mockReturnValue(new Promise(resolve => { resolveUser = resolve; }));
            render(<App />);
            await waitFor(() => expect(loadCards).toHaveBeenCalled());

            await act(async () => { vi.advanceTimersByTime(3000); });
            expect(await shownPage()).toBe('login');

            // The read finishing late still takes a signed-in player on.
            await act(async () => resolveUser({ id: 'me' }));
            expect(await shownPage()).toBe('menu');
        } finally {
            vi.useRealTimers();
        }
    });

    it('still lands on sign-in when reading the session fails', async () => {
        vi.mocked(getUser).mockRejectedValue(new Error('Failed to fetch'));
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        render(<App />);

        expect(await shownPage()).toBe('login');
    });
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
