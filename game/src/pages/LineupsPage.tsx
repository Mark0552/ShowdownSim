import { useState, useEffect } from 'react';
import type { SavedLineup } from '../lib/lineups';
import { getLineups, copyLineup, deleteLineup } from '../lib/lineups';
import { validateTeam, lineupStatus, type LineupStatus } from '../logic/teamRules';
import './LineupsPage.css';

interface Props {
    onBack: () => void;
    onEditLineup: (lineup: SavedLineup | null) => void; // null = new lineup
}

/** The status pill's words: a word, not a ✓ / ✗ glyph that read as a
 *  remove control beside the title, and unfinished told apart from illegal. */
function statusLabel(status: LineupStatus, playerCount: number): string {
    switch (status) {
        case 'ready': return 'Ready';
        case 'incomplete': return `Incomplete ${playerCount}/20`;
        case 'illegal': return 'Not legal';
    }
}

/** How many issue lines a lineup shows before "+N more". */
const ISSUES_SHOWN = 3;

export default function LineupsPage({ onBack, onEditLineup }: Props) {
    const [lineups, setLineups] = useState<SavedLineup[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const loadLineups = async () => {
        try {
            setLoading(true);
            const data = await getLineups();
            setLineups(data);
        } catch (err: any) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { loadLineups(); }, []);

    const handleDelete = async (lineup: SavedLineup) => {
        if (!confirm(`Delete "${lineup.name}"?`)) return;
        try {
            await deleteLineup(lineup.id);
            setLineups(prev => prev.filter(l => l.id !== lineup.id));
        } catch (err: any) {
            setError(err.message);
        }
    };

    const handleCopy = async (lineup: SavedLineup) => {
        setError('');
        try {
            const copy = await copyLineup(lineup);
            // Most-recently-updated lineups come first from getLineups(); the
            // fresh copy is naturally the newest, so prepend it to the list.
            setLineups(prev => [copy, ...prev]);
        } catch (err: any) {
            setError(err.message);
        }
    };

    const formatDate = (dateStr: string) => {
        const d = new Date(dateStr);
        return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    };

    return (
        <div className="lineups-page">
            <div className="lineups-container">
                <div className="lineups-header">
                    <button className="lineups-back" onClick={onBack}>&larr; Back</button>
                    <h1>My Lineups</h1>
                    <button className="lineups-new" onClick={() => onEditLineup(null)}>
                        + New Lineup
                    </button>
                </div>

                {error && <div className="lineups-error">{error}</div>}

                {loading && <div className="lineups-loading">Loading lineups...</div>}

                {!loading && lineups.length === 0 && (
                    <div className="lineups-empty">
                        <p>No lineups yet.</p>
                        <p>Create your first team roster!</p>
                    </div>
                )}

                <div className="lineups-grid">
                    {lineups.map(lineup => {
                        const data = lineup.data;
                        const playerCount = data?.slots?.length || 0;
                        const validation = data?.slots ? validateTeam(data) : { valid: false, errors: ['No players'], warnings: [], totalPoints: 0, playerCount: 0 };
                        const status: LineupStatus = data?.slots ? lineupStatus(data) : 'incomplete';

                        return (
                            <div key={lineup.id} className={`lineup-item status-${status}`}>
                                <div className="lineup-item-info">
                                    <h3>
                                        <span className="lineup-item-name">{lineup.name}</span>
                                        <span className={`lineup-status lineup-status-${status}`}>{statusLabel(status, playerCount)}</span>
                                    </h3>
                                    <div className="lineup-item-meta">
                                        <span>{playerCount} players</span>
                                        <span>{validation.totalPoints.toLocaleString()} / 5,000 pts</span>
                                        <span className="lineup-item-date">Updated {formatDate(lineup.updated_at)}</span>
                                    </div>
                                    {validation.valid && validation.warnings.length > 0 && (
                                        <ul className="lineup-item-issues lineup-item-warnings">
                                            {validation.warnings.slice(0, ISSUES_SHOWN).map((w, i) => <li key={i}>{w}</li>)}
                                            {validation.warnings.length > ISSUES_SHOWN && (
                                                <li className="lineup-item-issues-more">
                                                    +{validation.warnings.length - ISSUES_SHOWN} more (open the lineup to see them)
                                                </li>
                                            )}
                                        </ul>
                                    )}
                                    {!validation.valid && (
                                        <ul className="lineup-item-issues">
                                            {validation.errors.slice(0, ISSUES_SHOWN).map((e, i) => <li key={i}>{e}</li>)}
                                            {validation.errors.length > ISSUES_SHOWN && (
                                                <li className="lineup-item-issues-more">
                                                    +{validation.errors.length - ISSUES_SHOWN} more (open the lineup to see them)
                                                </li>
                                            )}
                                        </ul>
                                    )}
                                    <div className="lineup-item-preview">
                                        {data?.slots?.slice(0, 5).map((s: any, i: number) => (
                                            <span key={i} className="preview-player">{s.card.name}</span>
                                        ))}
                                        {playerCount > 5 && <span className="preview-more">+{playerCount - 5} more</span>}
                                    </div>
                                </div>
                                <div className="lineup-item-actions">
                                    <button className="lineup-edit-btn" onClick={() => onEditLineup(lineup)}>Edit</button>
                                    <button className="lineup-copy-btn" onClick={() => handleCopy(lineup)}>Copy</button>
                                    <button className="lineup-delete-btn" onClick={() => handleDelete(lineup)}>Delete</button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}
