import { useState, useEffect, useCallback, useRef } from 'react';
import type { Card } from './types/cards';
import type { SavedLineup } from './lib/lineups';
import { loadCards } from './data/cardData';
import { supabase } from './lib/supabase';
import { getUsername, getUser } from './lib/auth';
import { useTeamStore } from './store/teamStore';
import { useDragStore } from './store/dragStore';
import LoginPage from './pages/LoginPage';
import MainMenu from './pages/MainMenu';
import LineupsPage from './pages/LineupsPage';
import LobbyPage from './pages/LobbyPage';
import GamePage from './pages/GamePage';
import DraftPage from './pages/DraftPage';
import StatsPage from './pages/StatsPage';
import SimulationPage from './pages/SimulationPage';
import PricingPage from './pages/PricingPage';
import RulesPage from './pages/RulesPage';
import StrategyCardsPage from './pages/StrategyCardsPage';
import TeamBuilder from './pages/TeamBuilder';

type Page = 'login' | 'menu' | 'lineups' | 'builder' | 'lobby' | 'game' | 'draft' | 'stats' | 'simulation' | 'pricing' | 'rules' | 'strategy-cards';

interface HashRoute {
    page: Page;
    gameId: string | null;
}

/**
 * Pages the URL hash alone can bring back. 'builder' is deliberately not
 * one of them: the lineup being edited and the team store live only in
 * memory, so reopening the builder from a hash (reload, Back/Forward after
 * leaving it) would show it detached from the lineup it was editing.
 */
const HASH_PAGES: Page[] = ['menu', 'lineups', 'lobby', 'stats', 'simulation', 'pricing', 'rules', 'strategy-cards'];

/** Longest the start-up screen waits for the stored session to be read. */
const SESSION_WAIT_MS = 3000;

/** The page (and game id) the URL hash asks for, or null if it names none. */
function readHash(): HashRoute | null {
    const hash = window.location.hash.replace('#', '');
    if (!hash) return null;
    for (const page of ['game', 'draft'] as const) {
        if (hash.startsWith(`${page}/`)) {
            const gameId = hash.slice(page.length + 1);
            // These pages cannot render without an id; the lobby is where
            // games are picked up from.
            return gameId ? { page, gameId } : { page: 'lobby', gameId: null };
        }
    }
    return HASH_PAGES.includes(hash as Page) ? { page: hash as Page, gameId: null } : null;
}

export default function App() {
    const [cards, setCards] = useState<Card[]>([]);
    const [cardsLoading, setCardsLoading] = useState(true);
    const [cardsError, setCardsError] = useState(false);
    const [page, setPageState] = useState<Page>('login');
    // Whether the stored session has been read. Until then 'login' is only
    // the default, and rendering it would flash the sign-in form at a
    // signed-in player before the menu or game replaces it.
    const [authChecked, setAuthChecked] = useState(false);
    const [username, setUsername] = useState('');
    const [editingLineup, setEditingLineup] = useState<SavedLineup | null>(null);
    const [activeGameId, setActiveGameId] = useState<string | null>(null);
    // Whether a user is signed in, for the hashchange listener.
    const signedInRef = useRef(false);
    // The page on screen, for the same listener: it runs outside React's
    // render cycle and must not act on a stale `page`.
    const pageRef = useRef<Page>('login');
    // Filled in by the lineup builder while it is open (see TeamBuilder).
    const builderLeaveGuardRef = useRef<(() => boolean) | null>(null);
    const teamStore = useTeamStore();
    const dragStore = useDragStore();

    const showPage = useCallback((p: Page) => {
        pageRef.current = p;
        setPageState(p);
    }, []);

    // Navigate and update hash
    const setPage = useCallback((p: Page, gameId?: string | null) => {
        showPage(p);
        if (p === 'game' && gameId) {
            window.location.hash = `game/${gameId}`;
        } else if (p === 'draft' && gameId) {
            window.location.hash = `draft/${gameId}`;
        } else if (p === 'login') {
            window.location.hash = '';
        } else {
            window.location.hash = p;
        }
    }, [showPage]);

    const loadCardData = useCallback(() => {
        setCardsError(false);
        loadCards().then(({ all }) => {
            setCards(all);
            setCardsLoading(false);
        }).catch((err) => {
            // Nothing in the app works without the card pool, so this
            // screen stays up — but with a way to try again.
            console.error('Failed to load card data', err);
            setCardsError(true);
        });
    }, []);

    useEffect(() => { loadCardData(); }, [loadCardData]);

    /** Show the page the hash points at, or the menu when it points nowhere. */
    const enterFromHash = useCallback(() => {
        const route = readHash();
        if (!route) { setPage('menu'); return; }
        if (route.gameId) setActiveGameId(route.gameId);
        showPage(route.page);
    }, [setPage, showPage]);

    useEffect(() => {
        // The read is normally instant (the session is stored locally), but
        // it can wait on a token refresh. Past this point, show the sign-in
        // page as before rather than hold everyone on the loading screen;
        // a read that then finds a user still moves them on.
        const stopWaiting = setTimeout(() => setAuthChecked(true), SESSION_WAIT_MS);
        getUser().then((user) => {
            if (user) {
                signedInRef.current = true;
                setUsername(getUsername(user));
                // Restore page from hash if user is logged in
                enterFromHash();
            }
        }).catch((err) => {
            // A stored session that could not be refreshed (offline with an
            // expired token). Stay on the login page; signing in again, or a
            // reload once back online, recovers.
            console.warn('Could not restore session', err);
        }).finally(() => {
            clearTimeout(stopWaiting);
            setAuthChecked(true);
        });

        const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
            if (event === 'SIGNED_OUT') {
                signedInRef.current = false;
                setPage('login');
                setUsername('');
            }
        });

        return () => {
            clearTimeout(stopWaiting);
            subscription.unsubscribe();
        };
    }, [setPage, enterFromHash]);

    // Listen for browser back/forward
    useEffect(() => {
        const onHashChange = () => {
            // Every page behind a hash needs a session. Without this, Back
            // after signing out would put a signed-out user on one of them.
            if (!signedInRef.current) return;
            const route = readHash();
            if (!route) return;
            if (pageRef.current === 'builder') {
                // Back/Forward out of the lineup builder: the builder asks
                // about unsaved changes, as its own back arrow does.
                const mayLeave = builderLeaveGuardRef.current?.() ?? true;
                if (!mayLeave) {
                    // Put the builder's hash back. It names no restorable
                    // page, so the hashchange this causes is ignored above.
                    window.location.hash = 'builder';
                    return;
                }
                setEditingLineup(null);
            }
            if (route.gameId) setActiveGameId(route.gameId);
            showPage(route.page);
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
    }, [showPage]);

    const handleLogin = async () => {
        const user = await getUser().catch(() => null);
        if (user) {
            signedInRef.current = true;
            setUsername(getUsername(user));
            // A link opened while signed out (e.g. a game URL) is still in
            // the hash; go there rather than discarding it.
            enterFromHash();
        }
    };

    const handleEditLineup = (lineup: SavedLineup | null) => {
        setEditingLineup(lineup);
        if (lineup) {
            const cardMap = new Map(cards.map(c => [c.id, c]));
            const hydratedSlots = lineup.data.slots
                ?.map((slot: any) => {
                    const card = cardMap.get(slot.card?.id);
                    if (!card) return null;
                    return { ...slot, card };
                })
                .filter(Boolean) || [];
            teamStore.dispatch({ type: 'LOAD', team: { ...lineup.data, slots: hydratedSlots } });
        } else {
            teamStore.clearTeam();
        }
        setPage('builder');
    };

    const handleGameStart = (gameId: string, target: 'game' | 'draft' = 'game') => {
        setActiveGameId(gameId);
        setPage(target, gameId);
    };

    if (cardsLoading || !authChecked) {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16, justifyContent: 'center', alignItems: 'center', height: '100vh', padding: 24, textAlign: 'center' }}>
                {cardsError ? (
                    <>
                        <div style={{ color: 'var(--text-dim)', fontSize: 18 }}>
                            Could not load the card data. Check your connection and try again.
                        </div>
                        <button
                            onClick={loadCardData}
                            style={{ minHeight: 44, padding: '10px 24px', fontSize: 16, background: 'var(--accent)', color: 'white', border: 'none', borderRadius: 6, cursor: 'pointer' }}
                        >Retry</button>
                    </>
                ) : (
                    <div style={{ color: 'var(--text-dim)', fontSize: 18 }}>Loading cards...</div>
                )}
            </div>
        );
    }

    const renderPage = () => { switch (page) {
        case 'login':
            return <LoginPage onLogin={handleLogin} />;
        case 'menu':
            return (
                <MainMenu
                    username={username}
                    onNavigate={(p) => setPage(p as Page)}
                    onLogout={() => { signedInRef.current = false; setPage('login'); }}
                />
            );
        case 'lineups':
            return (
                <LineupsPage
                    onBack={() => setPage('menu')}
                    onEditLineup={handleEditLineup}
                />
            );
        case 'builder':
            return (
                <TeamBuilder
                    cards={cards}
                    teamStore={teamStore}
                    dragStore={dragStore}
                    editingLineup={editingLineup}
                    onBack={() => { setEditingLineup(null); setPage('lineups'); }}
                    leaveGuardRef={builderLeaveGuardRef}
                />
            );
        case 'lobby':
            return (
                <LobbyPage
                    onBack={() => setPage('menu')}
                    onGameStart={handleGameStart}
                />
            );
        case 'stats':
            return (
                <StatsPage
                    onBack={() => setPage('menu')}
                    onPlay={() => setPage('lobby')}
                />
            );
        case 'simulation':
            return (
                <SimulationPage
                    onBack={() => setPage('menu')}
                />
            );
        case 'pricing':
            return (
                <PricingPage
                    onBack={() => setPage('menu')}
                />
            );
        case 'rules':
            return (
                <RulesPage
                    onBack={() => setPage('menu')}
                />
            );
        case 'strategy-cards':
            return (
                <StrategyCardsPage
                    onBack={() => setPage('menu')}
                />
            );
        case 'game':
            if (!activeGameId) return null;
            // key={activeGameId} forces a fresh mount when the game id changes
            // (e.g. after finishing one series game and advancing to the next).
            // That resets all per-game refs (reconnect attempts, pumped-up
            // played, stats-saved, starter-offset-synced, ...) cleanly without
            // needing a full-page reload.
            return (
                <GamePage
                    key={activeGameId}
                    gameId={activeGameId}
                    onBack={() => { setActiveGameId(null); setPage('lobby'); }}
                />
            );
        case 'draft':
            if (!activeGameId) return null;
            return (
                <DraftPage
                    key={activeGameId}
                    gameId={activeGameId}
                    onBack={() => { setActiveGameId(null); setPage('lobby'); }}
                    onPlayStart={(id) => handleGameStart(id, 'game')}
                />
            );
    } };

    return (
        <>
            {renderPage()}
        </>
    );
}
