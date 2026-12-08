import { useState, useEffect, useCallback } from 'react';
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

/** Read page + gameId from URL hash */
function readHash(): { page: Page | null; gameId: string | null } {
    const hash = window.location.hash.replace('#', '');
    if (!hash) return { page: null, gameId: null };
    if (hash.startsWith('game/')) {
        return { page: 'game', gameId: hash.slice(5) };
    }
    if (hash.startsWith('draft/')) {
        return { page: 'draft', gameId: hash.slice(6) };
    }
    const validPages: Page[] = ['menu', 'lineups', 'builder', 'lobby', 'stats', 'simulation', 'pricing', 'rules', 'strategy-cards'];
    if (validPages.includes(hash as Page)) {
        return { page: hash as Page, gameId: null };
    }
    return { page: null, gameId: null };
}

export default function App() {
    const [cards, setCards] = useState<Card[]>([]);
    const [cardsLoading, setCardsLoading] = useState(true);
    const [cardsError, setCardsError] = useState(false);
    const [page, setPageState] = useState<Page>('login');
    const [username, setUsername] = useState('');
    const [editingLineup, setEditingLineup] = useState<SavedLineup | null>(null);
    const [activeGameId, setActiveGameId] = useState<string | null>(null);
    const teamStore = useTeamStore();
    const dragStore = useDragStore();

    // Navigate and update hash
    const setPage = useCallback((p: Page, gameId?: string | null) => {
        setPageState(p);
        if (p === 'game' && gameId) {
            window.location.hash = `game/${gameId}`;
        } else if (p === 'draft' && gameId) {
            window.location.hash = `draft/${gameId}`;
        } else if (p === 'login') {
            window.location.hash = '';
        } else {
            window.location.hash = p;
        }
    }, []);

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

    useEffect(() => {
        getUser().then((user) => {
            if (user) {
                setUsername(getUsername(user));
                // Restore page from hash if user is logged in
                const { page: hashPage, gameId } = readHash();
                if (hashPage === 'game' && gameId) {
                    setActiveGameId(gameId);
                    setPageState('game');
                } else if (hashPage === 'draft' && gameId) {
                    setActiveGameId(gameId);
                    setPageState('draft');
                } else if (hashPage) {
                    setPageState(hashPage);
                } else {
                    setPage('menu');
                }
            }
        }).catch((err) => {
            // A stored session that could not be refreshed (offline with an
            // expired token). Stay on the login page; signing in again, or a
            // reload once back online, recovers.
            console.warn('Could not restore session', err);
        });

        const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
            if (event === 'SIGNED_OUT') {
                setPage('login');
                setUsername('');
            }
        });

        return () => subscription.unsubscribe();
    }, [setPage]);

    // Listen for browser back/forward
    useEffect(() => {
        const onHashChange = () => {
            const { page: hashPage, gameId } = readHash();
            if (hashPage === 'game' && gameId) {
                setActiveGameId(gameId);
                setPageState('game');
            } else if (hashPage === 'draft' && gameId) {
                setActiveGameId(gameId);
                setPageState('draft');
            } else if (hashPage) {
                setPageState(hashPage);
            }
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
    }, []);

    const handleLogin = async () => {
        const user = await getUser().catch(() => null);
        if (user) {
            setUsername(getUsername(user));
            setPage('menu');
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

    if (cardsLoading) {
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
                    onLogout={() => setPage('login')}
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
