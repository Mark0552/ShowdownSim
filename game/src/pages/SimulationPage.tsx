import { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import type { SimConfig, RawHitter, RawPitcher } from '../sim/simEngine';
import { DEFAULT_CONFIG } from '../sim/simEngine';
import type { HitterFinal, PitcherFinal } from '../sim/simStats';
import {
    groupHittersByPosition, groupPitchersByRole, cellClass,
    HITTER_POSITIONS, PITCHER_ROLES, HITTER_COLUMNS, PITCHER_COLUMNS,
} from '../sim/simStats';
import type { SimExportData } from '../sim/simHtmlExport';
import { buildHtmlReport } from '../sim/simHtmlExport';
import type { Card } from '../types/cards';
import CardTooltip from '../components/cards/CardTooltip';
import { hitterFinalToCard, pitcherFinalToCard } from '../components/cards/cardAdapters';
import { fitPriceResiduals } from '../pricing/pricingRegression';
import { fetchJson } from '../lib/fetchJson';
import './SimulationPage.css';

const BASE = import.meta.env.BASE_URL || '/';

interface Props { onBack: () => void; }

type Phase = 'idle' | 'loading' | 'running' | 'done' | 'error';

interface ProgressMsg { type: 'progress'; phase: 'icons-on' | 'icons-off'; done: number; total: number; elapsedMs: number }
interface DoneMsg { type: 'done'; data: SimExportData; seed: string; elapsedMs: number }
interface ErrorMsg { type: 'error'; message: string }
type WorkerOut = ProgressMsg | DoneMsg | ErrorMsg;

function sortRows<T extends Record<string, any>>(rows: T[], key: keyof T, dir: 'asc' | 'desc'): T[] {
    const mult = dir === 'desc' ? -1 : 1;
    const copy = [...rows];
    copy.sort((a, b) => {
        const av = a[key];
        const bv = b[key];
        // null/undefined always sort to the bottom regardless of direction
        const aNull = av === null || av === undefined || (typeof av === 'number' && Number.isNaN(av));
        const bNull = bv === null || bv === undefined || (typeof bv === 'number' && Number.isNaN(bv));
        if (aNull && bNull) return 0;
        if (aNull) return 1;
        if (bNull) return -1;
        if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * mult;
        return String(av).localeCompare(String(bv)) * mult;
    });
    return copy;
}

/** What each column means, for screens where the header tooltips (title) never show. */
function ColumnGuide({ columns }: { columns: { key: string; label: string; desc?: string }[] }) {
    return (
        <details className="sim-legend">
            <summary>Column guide</summary>
            <dl>
                {columns.filter(c => c.desc).map(c => (
                    <div key={c.key}>
                        <dt>{c.label}</dt>
                        <dd>{c.desc}</dd>
                    </div>
                ))}
            </dl>
        </details>
    );
}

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
            <span className="sim-card-player">{player}</span>
            {details && <span className="sim-card-details"> {details}</span>}
        </>
    );
}

function formatCell(val: unknown, decimals?: number): string {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number') return decimals !== undefined ? val.toFixed(decimals) : String(val);
    return String(val);
}

export default function SimulationPage({ onBack }: Props) {
    // Store the raw input string so the user can fully clear / retype without
    // the onChange handler snapping it back to a fallback number.
    const [atBatsInput, setAtBatsInput] = useState('50');
    const parsedAtBats = parseInt(atBatsInput, 10);
    const atBatsValid = !Number.isNaN(parsedAtBats) && parsedAtBats >= 1 && parsedAtBats <= 2000;
    const atBats = atBatsValid ? parsedAtBats : 0;
    // Blank = let the worker pick a seed; it reports back the one it used.
    const [seedInput, setSeedInput] = useState('');
    const [phase, setPhase] = useState<Phase>('idle');
    const [errorMsg, setErrorMsg] = useState('');
    const [iconsOnProgress, setIconsOnProgress] = useState({ done: 0, total: 0 });
    const [iconsOffProgress, setIconsOffProgress] = useState({ done: 0, total: 0 });
    const [elapsedMs, setElapsedMs] = useState(0);
    const [results, setResults] = useState<SimExportData | null>(null);
    const [usedConfig, setUsedConfig] = useState<SimConfig | null>(null);
    const [rawData, setRawData] = useState<{ hitters: RawHitter[]; pitchers: RawPitcher[] } | null>(null);
    const [loadAttempt, setLoadAttempt] = useState(0);

    // View-state (tabs)
    const [viewMode, setViewMode] = useState<'on' | 'off'>('on');
    const [viewKind, setViewKind] = useState<'hitters' | 'pitchers'>('hitters');
    const [viewPosition, setViewPosition] = useState('All Hitters');
    const [viewRole, setViewRole] = useState('Starters');

    // Sort state — null means use the default (value-rating desc) from grouping
    const [hitterSort, setHitterSort] = useState<{ key: keyof HitterFinal; dir: 'asc' | 'desc' } | null>(null);
    const [pitcherSort, setPitcherSort] = useState<{ key: keyof PitcherFinal; dir: 'asc' | 'desc' } | null>(null);
    // The order the table is in: with no column clicked, the grouping's
    // Val, highest first, so the headers show that arrow.
    const hitterSortShown = hitterSort ?? { key: 'valueRating' as keyof HitterFinal, dir: 'desc' as const };
    const pitcherSortShown = pitcherSort ?? { key: 'valueRating' as keyof PitcherFinal, dir: 'desc' as const };

    // Hovered card popup — uses the same CardTooltip as the Team Builder.
    const [hoverCard, setHoverCard] = useState<Card | null>(null);
    const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const workerRef = useRef<Worker | null>(null);

    // Preload card data so the first run doesn't pay the fetch cost.
    // Retry bumps loadAttempt to run the load again after a failure.
    useEffect(() => {
        if (rawData) return;
        setPhase('loading');
        Promise.all([
            fetchJson<RawHitter[]>(`${BASE}hitters.json`),
            fetchJson<RawPitcher[]>(`${BASE}pitchers.json`),
        ]).then(([hitters, pitchers]) => {
            setRawData({ hitters, pitchers });
            setPhase('idle');
        }).catch((err) => {
            setErrorMsg(`Failed to load card data: ${err?.message || err}`);
            setPhase('error');
        });
    }, [rawData, loadAttempt]);

    const terminateWorker = useCallback(() => {
        if (workerRef.current) {
            workerRef.current.terminate();
            workerRef.current = null;
        }
    }, []);

    useEffect(() => () => terminateWorker(), [terminateWorker]);

    const run = useCallback(() => {
        if (!rawData) return;
        setPhase('running');
        setErrorMsg('');
        setIconsOnProgress({ done: 0, total: rawData.hitters.length });
        setIconsOffProgress({ done: 0, total: rawData.hitters.length });
        setElapsedMs(0);
        setResults(null);

        const config: SimConfig = {
            ...DEFAULT_CONFIG,
            AT_BATS_PER_MATCHUP: atBats,
            SEED: seedInput.trim() || null,
        };
        setUsedConfig(config);

        terminateWorker();
        const worker = new Worker(new URL('../sim/simWorker.ts', import.meta.url), { type: 'module' });
        workerRef.current = worker;

        worker.onmessage = (e: MessageEvent<WorkerOut>) => {
            const msg = e.data;
            if (msg.type === 'progress') {
                if (msg.phase === 'icons-on') setIconsOnProgress({ done: msg.done, total: msg.total });
                else if (msg.phase === 'icons-off') setIconsOffProgress({ done: msg.done, total: msg.total });
                setElapsedMs(msg.elapsedMs);
            } else if (msg.type === 'done') {
                setUsedConfig({ ...config, SEED: msg.seed });
                setResults(msg.data);
                setElapsedMs(msg.elapsedMs);
                setPhase('done');
                terminateWorker();
            } else if (msg.type === 'error') {
                setErrorMsg(msg.message);
                setPhase('error');
                terminateWorker();
            }
        };
        worker.onerror = (err) => {
            setErrorMsg(err.message || 'Worker crashed');
            setPhase('error');
            terminateWorker();
        };

        worker.postMessage({
            type: 'run',
            config,
            hitters: rawData.hitters,
            pitchers: rawData.pitchers,
        });
    }, [rawData, atBats, seedInput, terminateWorker]);

    const cancel = useCallback(() => {
        terminateWorker();
        setPhase('idle');
    }, [terminateWorker]);

    const exportHtml = useCallback(() => {
        if (!results || !usedConfig) return;
        const html = buildHtmlReport(results, usedConfig, rawData || undefined);
        const blob = new Blob([html], { type: 'text/html' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `showdown-sim-${Date.now()}.html`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }, [results, usedConfig, rawData]);

    const hittersForView = (mode: 'on' | 'off'): HitterFinal[] | null => {
        if (!results) return null;
        return mode === 'on' ? results.hittersOn : results.hittersOff;
    };
    const pitchersForView = (mode: 'on' | 'off'): PitcherFinal[] | null => {
        if (!results) return null;
        return mode === 'on' ? results.pitchersOn : results.pitchersOff;
    };
    // Fit the pricing regressions once per card catalog load; the grouping
    // below merges the residuals into each sim row.
    const priceResiduals = useMemo(() => rawData ? fitPriceResiduals(rawData) : null, [rawData]);

    // Grouping copies the rows per tab, so the per-group columns of one tab
    // never leak into another and `results` itself stays untouched.
    const hittersGrouped = useMemo(
        () => {
            const h = hittersForView(viewMode);
            return h ? groupHittersByPosition(h, priceResiduals?.hitters) : null;
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [results, viewMode, priceResiduals]
    );
    const pitchersGrouped = useMemo(
        () => {
            const p = pitchersForView(viewMode);
            return p ? groupPitchersByRole(p, priceResiduals?.pitchers) : null;
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [results, viewMode, priceResiduals]
    );

    // Apply the user's click-sort on top of the default-grouped order.
    const sortedHitterRows = useMemo(() => {
        const rows = hittersGrouped?.[viewPosition] || null;
        if (!rows) return rows;
        if (!hitterSort) return rows;
        return sortRows(rows, hitterSort.key, hitterSort.dir);
    }, [hittersGrouped, viewPosition, hitterSort]);

    const sortedPitcherRows = useMemo(() => {
        const rows = pitchersGrouped?.[viewRole] || null;
        if (!rows) return rows;
        if (!pitcherSort) return rows;
        return sortRows(rows, pitcherSort.key, pitcherSort.dir);
    }, [pitchersGrouped, viewRole, pitcherSort]);

    const handleHitterSort = (key: keyof HitterFinal) => {
        setHitterSort(prev => {
            const current = prev ?? { key: 'valueRating' as keyof HitterFinal, dir: 'desc' as const };
            if (current.key === key) {
                return { key, dir: current.dir === 'desc' ? 'asc' : 'desc' };
            }
            // default: strings asc, numbers desc
            const col = HITTER_COLUMNS.find(c => c.key === key);
            const dir: 'asc' | 'desc' = col?.decimals === undefined && key !== 'valueRating' ? 'asc' : 'desc';
            return { key, dir };
        });
    };

    const handlePitcherSort = (key: keyof PitcherFinal) => {
        setPitcherSort(prev => {
            const current = prev ?? { key: 'valueRating' as keyof PitcherFinal, dir: 'desc' as const };
            if (current.key === key) {
                return { key, dir: current.dir === 'desc' ? 'asc' : 'desc' };
            }
            const col = PITCHER_COLUMNS.find(c => c.key === key);
            const dir: 'asc' | 'desc' = col?.decimals === undefined && key !== 'valueRating' ? 'asc' : 'desc';
            return { key, dir };
        });
    };

    const sortArrow = (active: boolean, dir: 'asc' | 'desc') => {
        if (!active) return '';
        return dir === 'desc' ? ' \u25BC' : ' \u25B2';
    };

    const showHitterPopup = (row: HitterFinal) => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => setHoverCard(hitterFinalToCard(row)), 200);
    };
    const showPitcherPopup = (row: PitcherFinal) => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => setHoverCard(pitcherFinalToCard(row)), 200);
    };
    const hidePopup = () => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        setHoverCard(null);
    };
    // A tap opens the preview at once (touch screens have no hover).
    const openPopupNow = (card: Card) => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        setHoverCard(card);
    };
    // On narrow screens the popup comes with a full-screen backdrop, which
    // appears under a pointer that is still on the name cell. Leaving the cell
    // into the popup must not close it, or it would shut as soon as it opened;
    // from there the backdrop and the popup's close button dismiss it.
    const leaveNameCell = (e: React.MouseEvent) => {
        const to = e.relatedTarget;
        if (to instanceof Element && to.closest('.ct-backdrop, .card-tooltip')) return;
        hidePopup();
    };

    // Hide the popup if the active tab (mode / kind / position / role) changes,
    // so it doesn't linger when the hovered row scrolls out of view.
    useEffect(() => { hidePopup(); }, [viewMode, viewKind, viewPosition, viewRole]);

    const onPct = iconsOnProgress.total ? Math.round((iconsOnProgress.done / iconsOnProgress.total) * 100) : 0;
    const offPct = iconsOffProgress.total ? Math.round((iconsOffProgress.done / iconsOffProgress.total) * 100) : 0;
    const totalMatchups = rawData ? rawData.hitters.length * rawData.pitchers.length * atBats * 2 : 0;

    return (
        <div className="sim-page">
            <div className="sim-container">
                <div className="sim-header">
                    <button className="sim-back" onClick={onBack}>&larr; Back</button>
                    <h1>Simulation</h1>
                    <div />
                </div>

                <div className="sim-config">
                    <div className="sim-config-row">
                        <label>
                            At-bats per matchup
                            <input
                                type="number" min={1} max={2000} value={atBatsInput}
                                disabled={phase === 'running' || phase === 'loading'}
                                onChange={e => setAtBatsInput(e.target.value)}
                            />
                            {!atBatsValid && (
                                <span style={{ color: 'var(--error, #f87171)', fontSize: 11 }}>
                                    Enter 1-2000
                                </span>
                            )}
                        </label>
                        <label>
                            Seed (optional)
                            <input
                                type="text" value={seedInput} placeholder="random"
                                disabled={phase === 'running' || phase === 'loading'}
                                onChange={e => setSeedInput(e.target.value)}
                            />
                        </label>
                        <div className="sim-run-controls">
                            {phase === 'running' ? (
                                <button className="sim-btn sim-btn-danger" onClick={cancel}>Cancel</button>
                            ) : (
                                <button className="sim-btn sim-btn-primary" onClick={run} disabled={phase === 'loading' || !rawData || !atBatsValid}>
                                    {phase === 'loading' ? 'Loading cards…' : 'Run Simulation'}
                                </button>
                            )}
                        </div>
                    </div>
                    {rawData && (
                        <div className="sim-estimate">
                            {rawData.hitters.length.toLocaleString()} hitters × {rawData.pitchers.length.toLocaleString()} pitchers ×
                            {' '}{atBats} AB × 2 modes = {totalMatchups.toLocaleString()} at-bats
                            {atBats > 200 && <span className="sim-warn"> — will take a few minutes</span>}
                        </div>
                    )}
                </div>

                {phase === 'error' && (
                    <div className="sim-error">
                        {errorMsg}
                        {!rawData && (
                            <button className="sim-btn sim-retry" onClick={() => setLoadAttempt(n => n + 1)}>Retry</button>
                        )}
                    </div>
                )}

                {phase === 'running' && (
                    <div className="sim-progress-block">
                        <div className="sim-progress-label">Icons ON — {iconsOnProgress.done} / {iconsOnProgress.total}</div>
                        <div className="sim-progress-bar"><div className="sim-progress-fill" style={{ width: `${onPct}%` }} /></div>
                        <div className="sim-progress-label">Icons OFF — {iconsOffProgress.done} / {iconsOffProgress.total}</div>
                        <div className="sim-progress-bar"><div className="sim-progress-fill" style={{ width: `${offPct}%` }} /></div>
                        <div className="sim-elapsed">Elapsed: {(elapsedMs / 1000).toFixed(1)}s</div>
                    </div>
                )}

                {hoverCard && <CardTooltip card={hoverCard} onClose={hidePopup} />}

                {results && phase === 'done' && (
                    <div className="sim-results">
                        <div className="sim-results-head">
                            <span>
                                Simulation complete in {(elapsedMs / 1000).toFixed(1)}s
                                {usedConfig?.SEED && <> &middot; seed &ldquo;{usedConfig.SEED}&rdquo;</>}
                            </span>
                            <button className="sim-btn" onClick={exportHtml}>Export HTML</button>
                        </div>

                        <div className="sim-tabs">
                            <button className={`sim-tab ${viewMode === 'on' ? 'active' : ''}`} onClick={() => setViewMode('on')}>Icons ON</button>
                            <button className={`sim-tab ${viewMode === 'off' ? 'active' : ''}`} onClick={() => setViewMode('off')}>Icons OFF</button>
                        </div>

                        <div className="sim-tabs">
                            <button className={`sim-tab ${viewKind === 'hitters' ? 'active' : ''}`} onClick={() => setViewKind('hitters')}>Hitters</button>
                            <button className={`sim-tab ${viewKind === 'pitchers' ? 'active' : ''}`} onClick={() => setViewKind('pitchers')}>Pitchers</button>
                        </div>

                        {viewKind === 'hitters' && hittersGrouped && (
                            <>
                                <div className="sim-subtabs">
                                    {HITTER_POSITIONS.map(pos => (
                                        <button key={pos} className={`sim-subtab ${viewPosition === pos ? 'active' : ''}`} onClick={() => setViewPosition(pos)}>
                                            {pos} ({hittersGrouped[pos].length})
                                        </button>
                                    ))}
                                </div>
                                <div className="sim-table-wrap">
                                    <table className="sim-table">
                                        <thead>
                                            <tr>{HITTER_COLUMNS.map(c => {
                                                const active = hitterSortShown.key === c.key;
                                                return (
                                                    <th
                                                        key={c.key}
                                                        title={c.desc}
                                                        className={`sim-th-sortable ${active ? 'sim-th-active' : ''}`}
                                                        aria-sort={active ? (hitterSortShown.dir === 'desc' ? 'descending' : 'ascending') : undefined}
                                                        onClick={() => handleHitterSort(c.key)}
                                                    >
                                                        {c.label}{sortArrow(active, hitterSortShown.dir)}
                                                    </th>
                                                );
                                            })}</tr>
                                        </thead>
                                        <tbody>
                                            {(sortedHitterRows || []).map(p => (
                                                <tr key={p.name}>
                                                    {HITTER_COLUMNS.map(c => {
                                                        const val = p[c.key];
                                                        const isName = c.key === 'name';
                                                        return (
                                                            <td
                                                                key={c.key}
                                                                className={`${cellClass(c, val)} ${isName ? 'sim-name-cell' : ''}`}
                                                                onMouseEnter={isName ? () => showHitterPopup(p) : undefined}
                                                                onMouseLeave={isName ? leaveNameCell : undefined}
                                                                onClick={isName ? () => openPopupNow(hitterFinalToCard(p)) : undefined}
                                                            >
                                                                {isName ? <CardName full={p.name} /> : formatCell(val, c.decimals)}
                                                            </td>
                                                        );
                                                    })}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                <ColumnGuide columns={HITTER_COLUMNS} />
                            </>
                        )}

                        {viewKind === 'pitchers' && pitchersGrouped && (
                            <>
                                <div className="sim-subtabs">
                                    {PITCHER_ROLES.map(role => (
                                        <button key={role} className={`sim-subtab ${viewRole === role ? 'active' : ''}`} onClick={() => setViewRole(role)}>
                                            {role} ({pitchersGrouped[role].length})
                                        </button>
                                    ))}
                                </div>
                                <div className="sim-table-wrap">
                                    <table className="sim-table">
                                        <thead>
                                            <tr>{PITCHER_COLUMNS.map(c => {
                                                const active = pitcherSortShown.key === c.key;
                                                return (
                                                    <th
                                                        key={c.key}
                                                        title={c.desc}
                                                        className={`sim-th-sortable ${active ? 'sim-th-active' : ''}`}
                                                        aria-sort={active ? (pitcherSortShown.dir === 'desc' ? 'descending' : 'ascending') : undefined}
                                                        onClick={() => handlePitcherSort(c.key)}
                                                    >
                                                        {c.label}{sortArrow(active, pitcherSortShown.dir)}
                                                    </th>
                                                );
                                            })}</tr>
                                        </thead>
                                        <tbody>
                                            {(sortedPitcherRows || []).map(p => (
                                                <tr key={p.name}>
                                                    {PITCHER_COLUMNS.map(c => {
                                                        const val = p[c.key];
                                                        const isName = c.key === 'name';
                                                        return (
                                                            <td
                                                                key={c.key}
                                                                className={`${cellClass(c, val)} ${isName ? 'sim-name-cell' : ''}`}
                                                                onMouseEnter={isName ? () => showPitcherPopup(p) : undefined}
                                                                onMouseLeave={isName ? leaveNameCell : undefined}
                                                                onClick={isName ? () => openPopupNow(pitcherFinalToCard(p)) : undefined}
                                                            >
                                                                {isName ? <CardName full={p.name} /> : formatCell(val, c.decimals)}
                                                            </td>
                                                        );
                                                    })}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                <ColumnGuide columns={PITCHER_COLUMNS} />
                            </>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
