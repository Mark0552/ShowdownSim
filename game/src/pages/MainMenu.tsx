import { useState } from 'react';
import { signOut } from '../lib/auth';
import './MainMenu.css';

interface Props {
    username: string;
    onNavigate: (page: string) => void;
    onLogout: () => void;
}

export default function MainMenu({ username, onNavigate, onLogout }: Props) {
    const [logoutError, setLogoutError] = useState('');

    const handleLogout = async () => {
        setLogoutError('');
        try {
            await signOut();
        } catch {
            // The session is still active (sign-out needs the server), so
            // stay on the menu and say so rather than show the login page.
            setLogoutError('Could not sign out. Check your connection and try again.');
            return;
        }
        onLogout();
    };

    // The icons are decorative (aria-hidden). The scales, gear and club are
    // emoji-capable code points; U+FE0E asks for the flat text glyph so iOS
    // does not draw them as colour emoji next to the plain ones.
    return (
        <div className="main-menu">
            <div className="menu-card">
                <h1 className="brand-wordmark">MLB Showdown</h1>
                <p className="menu-user">{username}</p>

                <div className="menu-buttons">
                    <button className="menu-btn" onClick={() => onNavigate('rules')}>
                        <span className="menu-btn-icon" aria-hidden="true">&#167;</span>
                        <span className="menu-btn-text">
                            <span className="menu-btn-title">Showdown Rules</span>
                            <span className="menu-btn-desc">New here? How to play and the full rules</span>
                        </span>
                    </button>

                    <button className="menu-btn" onClick={() => onNavigate('lineups')}>
                        <span className="menu-btn-icon" aria-hidden="true">&#9776;</span>
                        <span className="menu-btn-text">
                            <span className="menu-btn-title">Lineups</span>
                            <span className="menu-btn-desc">Build and manage your team rosters</span>
                        </span>
                    </button>

                    <button className="menu-btn" onClick={() => onNavigate('lobby')}>
                        <span className="menu-btn-icon" aria-hidden="true">&#9878;&#xFE0E;</span>
                        <span className="menu-btn-text">
                            <span className="menu-btn-title">Play Game</span>
                            <span className="menu-btn-desc">Create or join a game</span>
                        </span>
                    </button>

                    <button className="menu-btn" onClick={() => onNavigate('stats')}>
                        <span className="menu-btn-icon" aria-hidden="true">&#9733;</span>
                        <span className="menu-btn-text">
                            <span className="menu-btn-title">Stats</span>
                            <span className="menu-btn-desc">View game history and career statistics</span>
                        </span>
                    </button>

                    <button className="menu-btn" onClick={() => onNavigate('simulation')}>
                        <span className="menu-btn-icon" aria-hidden="true">&#9881;&#xFE0E;</span>
                        <span className="menu-btn-text">
                            <span className="menu-btn-title">Simulation</span>
                            <span className="menu-btn-desc">Run matchup simulations, export the report</span>
                        </span>
                    </button>

                    <button className="menu-btn" onClick={() => onNavigate('pricing')}>
                        <span className="menu-btn-icon" aria-hidden="true">&#36;</span>
                        <span className="menu-btn-text">
                            <span className="menu-btn-title">Pricing Analysis</span>
                            <span className="menu-btn-desc">Find under- and overpriced cards</span>
                        </span>
                    </button>

                    <button className="menu-btn" onClick={() => onNavigate('strategy-cards')}>
                        <span className="menu-btn-icon" aria-hidden="true">&#9827;&#xFE0E;</span>
                        <span className="menu-btn-text">
                            <span className="menu-btn-title">Strategy Cards</span>
                            <span className="menu-btn-desc">Browse Expert-rules cards (view only)</span>
                        </span>
                    </button>
                </div>

                <button className="menu-logout" onClick={handleLogout}>Sign Out</button>
                {logoutError && <p className="menu-error" role="alert">{logoutError}</p>}
            </div>
        </div>
    );
}
