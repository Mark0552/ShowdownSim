import { useState, useEffect, useMemo, useRef } from 'react';
import type { RawHitter, RawPitcher } from '../sim/simEngine';
import {
    fitHitterPricing, fitStarterPricing, fitBullpenPricing,
    type PricingFit, type PricingRow,
} from '../pricing/pricingRegression';
import type { Card } from '../types/cards';
import CardTooltip from '../components/cards/CardTooltip';
import { hitterFinalToCard, pitcherFinalToCard } from '../components/cards/cardAdapters';
import { fetchJson } from '../lib/fetchJson';
import './PricingPage.css';

const BASE = import.meta.env.BASE_URL || '/';

interface Props { onBack: () => void; }

/** "Alex Rodriguez '04 UL 104 Yankees" -> the player, then the year /
 *  edition / number / team that tell same-name cards apart. */
function splitCardName(full: string): [string, string] {
    const m = /^(.+?)\s+('\d{2}\s.+)$/.exec(full);
    return m ? [m[1], m[2]] : [full, ''];
}

/** One line on a wide screen; on a phone the details drop to a smaller
 *  second line, so the pinned column stays narrow without cutting them. */
function CardName({ full }: { full: string }) {
    const [player, details] = splitCardName(full);
    return (
        <>
            <span className="pricing-card-player">{player}</span>
            {details && <span className="pricing-card-details"> {details}</span>}
        </>
    );
}

type SortKey = 'overUnderPct' | 'residual' | 'actualPoints' | 'predictedPoints' | 'name' | 'onBaseOrControl' | 'speedOrIp';
type Kind = 'hitters' | 'starters' | 'bullpen';

export default function PricingPage({ onBack }: Props) {
    const [rawData, setRawData] = useState<{ hitters: RawHitter[]; pitchers: RawPitcher[] } | null>(null);
    const [error, setError] = useState('');
    const [loadAttempt, setLoadAttempt] = useState(0);
    const [kind, setKind] = useState<Kind>('hitters');
    const [sortKey, setSortKey] = useState<SortKey>('residual');
    const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
    const [filter, setFilter] = useState('');
    const [hoverCard, setHoverCard] = useState<Card | null>(null);
    const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Retry bumps loadAttempt to run the load again after a failure.
    useEffect(() => {
        setError('');
        Promise.all([
            fetchJson<RawHitter[]>(`${BASE}hitters.json`),
            fetchJson<RawPitcher[]>(`${BASE}pitchers.json`),
        ]).then(([hitters, pitchers]) => setRawData({ hitters, pitchers }))
          .catch((err) => setError(`Failed to load card data: ${err?.message || err}`));
    }, [loadAttempt]);

    const hitterFit: PricingFit | null = useMemo(
        () => rawData ? fitHitterPricing(rawData.hitters) : null,
        [rawData]
    );
    const starterFit: PricingFit | null = useMemo(
        () => rawData ? fitStarterPricing(rawData.pitchers) : null,
        [rawData]
    );
    const bullpenFit: PricingFit | null = useMemo(
        () => rawData ? fitBullpenPricing(rawData.pitchers) : null,
        [rawData]
    );

    const fit = kind === 'hitters' ? hitterFit : kind === 'starters' ? starterFit : bullpenFit;

    const sortedRows = useMemo(() => {
        if (!fit) return [];
        const q = filter.trim().toLowerCase();
        const filtered = q ? fit.rows.filter(r =>
            r.name.toLowerCase().includes(q) ||
            r.team.toLowerCase().includes(q) ||
            (r.icons || '').toLowerCase().includes(q) ||
            (r.position || '').toLowerCase().includes(q)
        ) : fit.rows;
        const mult = sortDir === 'desc' ? -1 : 1;
        const sorted = [...filtered].sort((a, b) => {
            const av = (a as any)[sortKey];
            const bv = (b as any)[sortKey];
            // Push nulls to the end regardless of sort direction so the
            // "no defined %" rows don't pollute either end of the ranking.
            if (av == null && bv == null) return 0;
            if (av == null) return 1;
            if (bv == null) return -1;
            if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * mult;
            return String(av).localeCompare(String(bv)) * mult;
        });
        return sorted;
    }, [fit, sortKey, sortDir, filter]);

    const handleSort = (key: SortKey) => {
        if (key === sortKey) {
            setSortDir(d => d === 'desc' ? 'asc' : 'desc');
            return;
        }
        setSortKey(key);
        // Default: asc for name, desc for most numeric — asc here is
        // "most underpriced first" for residual/overUnderPct which is the
        // interesting direction, so we keep asc as the default.
        setSortDir(key === 'name' || key === 'residual' || key === 'overUnderPct' ? 'asc' : 'desc');
    };

    const sortArrow = (key: SortKey) =>
        sortKey === key ? (sortDir === 'desc' ? ' \u25BC' : ' \u25B2') : '';
    const ariaSort = (key: SortKey) =>
        sortKey === key ? (sortDir === 'desc' ? 'descending' : 'ascending') : undefined;

    // Build a minimal Card-shaped object by going through the finals adapter.
    // Both adapters need the raw stats — cheapest way is to look up the raw
    // card by name tokens.
    const cardForRow = (row: PricingRow): Card | null => {
        if (!rawData) return null;
        if (kind === 'hitters') {
            const raw = rawData.hitters.find(h =>
                `${h.Name} ${h['Yr.']} ${h.Ed} ${h['#']} ${h.Team}` === row.name
            );
            return raw ? hitterFinalToCard({
                name: row.name, points: raw.Points, icons: raw.Icons,
                onBase: raw.onBase, Speed: raw.Speed, Position: raw.Position,
                hand: raw.H || '', team: raw.Team, edition: raw.Ed, year: raw['Yr.'],
                expansion: raw.expansion || null, imagePath: raw.imagePath,
                chart: {
                    SO: raw.SO || '', GB: raw.GB || '', FB: raw.FB || '',
                    W: raw.W || '', S: raw.S || '', SPlus: raw.SPlus || '',
                    DB: raw.DB || '', TR: raw.TR || '', HR: raw.HR || '',
                },
            } as any) : null;
        }
        const raw = rawData.pitchers.find(p =>
            `${p.Name} ${p['Yr.']} ${p.Ed} ${p['#']} ${p.Team}` === row.name
        );
        return raw ? pitcherFinalToCard({
            name: row.name, points: raw.Points, Icons: raw.Icons,
            Control: raw.Control, IP: raw.IP, Position: raw.Position,
            hand: raw.H || '', team: raw.Team, edition: raw.Ed, year: raw['Yr.'],
            expansion: raw.expansion || null, imagePath: raw.imagePath,
            chart: {
                PU: raw.PU || '', SO: raw.SO || '', GB: raw.GB || '', FB: raw.FB || '',
                W: raw.W || '', S: raw.S || '', DB: raw.DB || '', HR: raw.HR || '',
            },
        } as any) : null;
    };
    const showCardPopup = (row: PricingRow) => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => {
            const card = cardForRow(row);
            if (card) setHoverCard(card);
        }, 200);
    };
    // A tap opens the preview at once (touch screens have no hover).
    const openPopupNow = (row: PricingRow) => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        const card = cardForRow(row);
        if (card) setHoverCard(card);
    };
    const hidePopup = () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); setHoverCard(null); };
    // On narrow screens the popup comes with a full-screen backdrop, which
    // appears under a pointer that is still on the name cell. Leaving the cell
    // into the popup must not close it, or it would shut as soon as it opened;
    // from there the backdrop and the popup's close button dismiss it.
    const leaveNameCell = (e: React.MouseEvent) => {
        const to = e.relatedTarget;
        if (to instanceof Element && to.closest('.ct-backdrop, .card-tooltip')) return;
        hidePopup();
    };

    // Coefficient display: sort descending by absolute value so the most
    // influential features float to the top.
    const coefSorted = useMemo(() => {
        if (!fit) return [];
        return fit.featureNames.map((name, i) => ({ name, value: fit.coefficients[i] }))
            .sort((a, b) => {
                // Keep intercept at top
                if (a.name === '(intercept)') return -1;
                if (b.name === '(intercept)') return 1;
                return Math.abs(b.value) - Math.abs(a.value);
            });
    }, [fit]);

    return (
        <div className="pricing-page">
            <div className="pricing-container">
                <div className="pricing-header">
                    <button className="pricing-back" onClick={onBack}>&larr; Back</button>
                    <h1>Card Pricing Analysis</h1>
                    <div />
                </div>

                <div className="pricing-explainer">
                    <p>
                        Reverse-engineers WotC's card pricing formula with a ridge regression:
                        points = f(OB, Control, chart coverage, icons, position/role, fielding, speed).
                        For each card, <b>predicted points</b> is what the stats say the card should cost,
                        and the <b>residual</b> (actual &minus; predicted) flags over- and under-priced cards.
                    </p>
                    <p>
                        <span className="resid-good">Negative residual / negative over/under %</span> = <b>underpriced</b> (good buy),
                        {' '}<span className="resid-bad">Positive residual / positive over/under %</span> = <b>overpriced</b>.
                    </p>
                </div>

                {error && (
                    <div className="pricing-error">
                        {error}
                        <button className="pricing-back pricing-retry" onClick={() => setLoadAttempt(n => n + 1)}>Retry</button>
                    </div>
                )}
                {!rawData && !error && <div className="pricing-loading">Loading card catalog…</div>}

                {fit && (
                    <>
                        <div className="pricing-tabs">
                            <button className={`pricing-tab ${kind === 'hitters' ? 'active' : ''}`} onClick={() => setKind('hitters')}>Hitters ({hitterFit?.rows.length ?? 0})</button>
                            <button className={`pricing-tab ${kind === 'starters' ? 'active' : ''}`} onClick={() => setKind('starters')}>Starters ({starterFit?.rows.length ?? 0})</button>
                            <button className={`pricing-tab ${kind === 'bullpen' ? 'active' : ''}`} onClick={() => setKind('bullpen')}>Bullpen ({bullpenFit?.rows.length ?? 0})</button>
                        </div>

                        <div className="pricing-fit-summary">
                            <span>R&sup2;: <b>{fit.rSquared.toFixed(3)}</b></span>
                            <span>Mean |residual|: <b>{fit.meanAbsResidual.toFixed(1)} pts</b></span>
                            <span className="pricing-fit-note">
                                {fit.rSquared > 0.9 ? 'Very tight fit — the pricing formula is close to linear in these features.'
                                    : fit.rSquared > 0.7 ? 'Reasonable fit — most price movement is explained.'
                                    : 'Loose fit — nonlinearities or missing features at play.'}
                            </span>
                        </div>

                        <div className="pricing-layout">
                            {/* Coefficients panel */}
                            <div className="pricing-coefs">
                                <h3>Feature Weights</h3>
                                <p className="pricing-coef-sub">How many points each feature contributes on average.</p>
                                <table className="pricing-coef-table">
                                    <thead><tr><th>Feature</th><th>Pts</th></tr></thead>
                                    <tbody>
                                        {coefSorted.map(c => (
                                            <tr key={c.name}>
                                                <td>{c.name}</td>
                                                <td className={c.value > 0 ? 'pos' : c.value < 0 ? 'neg' : ''}>{c.value.toFixed(1)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>

                            {/* Card-level table */}
                            <div className="pricing-rows">
                                <div className="pricing-rows-head">
                                    <input
                                        type="text" className="pricing-filter"
                                        placeholder="Filter by name, team, icon, position…"
                                        value={filter}
                                        onChange={e => setFilter(e.target.value)}
                                    />
                                    <span className="pricing-row-count">{sortedRows.length.toLocaleString()} cards</span>
                                </div>
                                <div className="pricing-table-wrap">
                                    <table className="pricing-table">
                                        <thead>
                                            <tr>
                                                <th aria-sort={ariaSort('name')} onClick={() => handleSort('name')} className="sortable">Name{sortArrow('name')}</th>
                                                <th aria-sort={ariaSort('onBaseOrControl')} onClick={() => handleSort('onBaseOrControl')} className="sortable">{kind === 'hitters' ? 'OB' : 'Ctrl'}{sortArrow('onBaseOrControl')}</th>
                                                <th aria-sort={ariaSort('speedOrIp')} onClick={() => handleSort('speedOrIp')} className="sortable">{kind === 'hitters' ? 'Spd' : 'IP'}{sortArrow('speedOrIp')}</th>
                                                <th>Pos / Role</th>
                                                <th>Icons</th>
                                                <th aria-sort={ariaSort('actualPoints')} onClick={() => handleSort('actualPoints')} className="sortable num">Actual{sortArrow('actualPoints')}</th>
                                                <th aria-sort={ariaSort('predictedPoints')} onClick={() => handleSort('predictedPoints')} className="sortable num">Predicted{sortArrow('predictedPoints')}</th>
                                                <th aria-sort={ariaSort('residual')} onClick={() => handleSort('residual')} className="sortable num">Residual{sortArrow('residual')}</th>
                                                <th aria-sort={ariaSort('overUnderPct')} onClick={() => handleSort('overUnderPct')} className="sortable num">Over/Under %{sortArrow('overUnderPct')}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {sortedRows.map(r => (
                                                <tr key={r.name}>
                                                    <td className="name-cell"
                                                        onMouseEnter={() => showCardPopup(r)}
                                                        onMouseLeave={leaveNameCell}
                                                        onClick={() => openPopupNow(r)}>
                                                        <CardName full={r.name} />
                                                    </td>
                                                    <td>{r.onBaseOrControl}</td>
                                                    <td>{r.speedOrIp}</td>
                                                    <td>{r.position}</td>
                                                    <td className="icons-cell">{r.icons || ''}</td>
                                                    <td className="num">{r.actualPoints}</td>
                                                    <td className="num">{r.predictedPoints.toFixed(0)}</td>
                                                    <td className={`num ${r.residual < -20 ? 'resid-good' : r.residual > 20 ? 'resid-bad' : ''}`}>
                                                        {r.residual > 0 ? '+' : ''}{r.residual.toFixed(0)}
                                                    </td>
                                                    {/* Over/Under % — (actual - predicted) / predicted * 100.
                                                        + overpriced, − underpriced. Null when predicted ≤ 0
                                                        (rare outlier cards where the linear model would otherwise
                                                        report a meaningless percentage), rendered as a dash. */}
                                                    <td className={`num ${r.overUnderPct == null ? '' : r.overUnderPct < -5 ? 'resid-good' : r.overUnderPct > 5 ? 'resid-bad' : ''}`}>
                                                        {r.overUnderPct == null
                                                            ? '—'
                                                            : `${r.overUnderPct > 0 ? '+' : ''}${r.overUnderPct.toFixed(1)}%`}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                    </>
                )}

                {hoverCard && <CardTooltip card={hoverCard} onClose={hidePopup} />}
            </div>
        </div>
    );
}
