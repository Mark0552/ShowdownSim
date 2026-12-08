import { useState } from 'react';
import type { FilterState, FilterRule, RangeField, FilterOptions } from '../../data/filters';
import { RANGE_FIELDS } from '../../data/filters';
import './FilterBar.css';

interface Props {
    filters: FilterState;
    options: FilterOptions;
    onChange: (key: keyof FilterState, value: string | number) => void;
    onRulesChange: (rules: FilterRule[]) => void;
    onClear: () => void;
    resultCount: number;
    totalCount: number;
    /** The position/type select is decided elsewhere (the builder's slot
     *  being filled): shown, but disabled, as changing it would do nothing. */
    positionLocked?: boolean;
}

const RANGE_LABEL = Object.fromEntries(RANGE_FIELDS.map(f => [f.field, f.label])) as Record<RangeField, string>;

export default function FilterBar({ filters, options, onChange, onRulesChange, onClear, resultCount, totalCount, positionLocked = false }: Props) {
    // Combined position/type value
    const posValue = filters.position || (filters.type === 'hitter' ? 'AllHitters' : filters.type === 'pitcher' ? 'AllPitchers' : '');

    // Mobile-only: collapse the second row (year/set/edition/sort) behind a
    // "More filters" toggle to give the catalog grid more vertical room. Row
    // 1 (search + position + team) stays visible since those are the most
    // common filters. Desktop ignores this state — both rows render via CSS.
    const [moreOpen, setMoreOpen] = useState(false);

    // Count shown on the mobile "More filters" chip: the narrowing filters
    // the collapse hides (year / set / edition / rules). Position and team
    // sit in the always-visible row, so counting them made the chip claim
    // hidden filters when there were none. Sort only reorders.
    const activeCount = [
        filters.year ? 1 : 0,
        filters.expansion ? 1 : 0,
        filters.edition ? 1 : 0,
    ].reduce((a, b) => a + b, 0) + filters.rules.length;

    const handlePosChange = (val: string) => {
        // Reset both type and position, then set based on selection
        if (val === '') {
            onChange('type', 'all');
            onChange('position', '');
        } else if (val === 'AllHitters') {
            onChange('type', 'hitter');
            onChange('position', 'AllHitters');
        } else if (val === 'AllPitchers') {
            onChange('type', 'pitcher');
            onChange('position', '');
        } else if (val === 'Starter' || val === 'Bullpen') {
            onChange('type', 'pitcher');
            onChange('position', val);
        } else {
            onChange('type', 'hitter');
            onChange('position', val);
        }
    };

    // ---- Rule builder (range + icon filters) ----
    const addRule = (spec: string) => {
        if (spec.startsWith('range:')) {
            const field = spec.slice(6) as RangeField;
            if (filters.rules.some(r => r.kind === 'range' && r.field === field)) return;
            onRulesChange([...filters.rules, { kind: 'range', field, min: null, max: null }]);
        } else if (spec.startsWith('icon:')) {
            const icon = spec.slice(5);
            if (filters.rules.some(r => r.kind === 'icon' && r.icon === icon)) return;
            onRulesChange([...filters.rules, { kind: 'icon', icon }]);
        }
    };

    const removeRule = (idx: number) => {
        onRulesChange(filters.rules.filter((_, i) => i !== idx));
    };

    const setBound = (idx: number, key: 'min' | 'max', raw: string) => {
        const n = raw === '' ? null : Number(raw);
        const val = n === null || Number.isNaN(n) ? null : n;
        onRulesChange(filters.rules.map((r, i) =>
            i === idx && r.kind === 'range' ? { ...r, [key]: val } : r
        ));
    };

    return (
        <div className={`filter-bar ${moreOpen ? 'more-open' : ''}`}>
            <div className="filter-row">
                <input
                    type="text"
                    className="filter-search"
                    placeholder="Search name or team..."
                    value={filters.search}
                    onChange={e => onChange('search', e.target.value)}
                />
                <select
                    value={posValue}
                    onChange={e => handlePosChange(e.target.value)}
                    disabled={positionLocked}
                    aria-label="Position or card type"
                    title={positionLocked ? 'Set by the slot being filled' : undefined}
                >
                    <option value="">All Cards</option>
                    <optgroup label="Hitters">
                        <option value="AllHitters">All Hitters</option>
                        <option value="C">C</option>
                        <option value="1B">1B</option>
                        <option value="2B">2B</option>
                        <option value="3B">3B</option>
                        <option value="SS">SS</option>
                        <option value="LF-RF">LF-RF</option>
                        <option value="CF">CF</option>
                        <option value="DH">DH</option>
                    </optgroup>
                    <optgroup label="Pitchers">
                        <option value="AllPitchers">All Pitchers</option>
                        <option value="Starter">SP</option>
                        <option value="Bullpen">RP / CL</option>
                    </optgroup>
                </select>
                <select value={filters.team} onChange={e => onChange('team', e.target.value)}>
                    <option value="">All Teams</option>
                    {options.teams.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
            </div>
            {/* Mobile-only "More filters" toggle row. Hidden on desktop via
                CSS; on mobile it sits between row 1 and the (collapsed)
                row 2 so the chip + count are always visible while the
                heavy second row hides until tapped. */}
            <div className="filter-more-row">
                <button
                    type="button"
                    className={`filter-more-btn ${moreOpen ? 'open' : ''}`}
                    onClick={() => setMoreOpen(o => !o)}
                    aria-expanded={moreOpen}
                >
                    <span>{moreOpen ? 'Hide filters' : 'More filters'}</span>
                    {activeCount > 0 && <span className="filter-more-count">{activeCount}</span>}
                </button>
                <span className={`result-count${resultCount === 0 ? ' none' : ''}`}>{resultCount} / {totalCount}</span>
            </div>
            <div className="filter-row filter-row-more">
                <select value={filters.year} onChange={e => onChange('year', e.target.value)}>
                    <option value="">All Years</option>
                    {options.years.map(y => <option key={y} value={y}>20{y.replace("'", '')}</option>)}
                </select>
                <select value={filters.expansion} onChange={e => onChange('expansion', e.target.value)}>
                    <option value="">All Sets</option>
                    {options.expansions.map(e => <option key={e} value={e}>{e}</option>)}
                </select>
                <select value={filters.edition} onChange={e => onChange('edition', e.target.value)}>
                    <option value="">All Editions</option>
                    {options.editions.map(e => <option key={e} value={e}>{e}</option>)}
                </select>
                {/* Kept together so the direction never wraps away from the
                    select it modifies. */}
                <div className="filter-sort-group">
                    <select value={filters.sortBy} onChange={e => onChange('sortBy', e.target.value)} aria-label="Sort by">
                        <option value="points">Sort: Points</option>
                        <option value="name">Sort: Name</option>
                        <option value="team">Sort: Team</option>
                        <option value="onBase">Sort: OB/Ctrl</option>
                        <option value="speed">Sort: Speed</option>
                    </select>
                    <button
                        type="button"
                        className="sort-dir-btn"
                        onClick={() => onChange('sortDir', filters.sortDir === 'asc' ? 'desc' : 'asc')}
                        aria-label={filters.sortDir === 'asc' ? 'Ascending: reverse the sort' : 'Descending: reverse the sort'}
                        title={filters.sortDir === 'asc' ? 'Ascending (click to reverse)' : 'Descending (click to reverse)'}
                    >
                        {filters.sortDir === 'asc' ? '↑' : '↓'}
                    </button>
                </div>
                <button type="button" className="filter-reset-btn" onClick={onClear}>Reset filters</button>
                {/* Opens the rule builder. It lives in this row so that,
                    with no rules yet, it does not take a row of its own. */}
                <select
                    className="filter-rule-add"
                    value=""
                    onChange={e => addRule(e.target.value)}
                >
                    <option value="">+ Add filter…</option>
                    <optgroup label="Stat range">
                        {RANGE_FIELDS.map(f => (
                            <option
                                key={f.field}
                                value={`range:${f.field}`}
                                disabled={filters.rules.some(r => r.kind === 'range' && r.field === f.field)}
                            >
                                {f.label}{f.type === 'hitter' ? ' (hitter)' : f.type === 'pitcher' ? ' (pitcher)' : ''}
                            </option>
                        ))}
                    </optgroup>
                    {options.icons.length > 0 && (
                        <optgroup label="Has icon">
                            {options.icons.map(ic => (
                                <option
                                    key={ic}
                                    value={`icon:${ic}`}
                                    disabled={filters.rules.some(r => r.kind === 'icon' && r.icon === ic)}
                                >
                                    {ic}
                                </option>
                            ))}
                        </optgroup>
                    )}
                </select>
                <span className={`result-count filter-row-result-count${resultCount === 0 ? ' none' : ''}`}>{resultCount} / {totalCount}</span>
            </div>
            {/* Rule builder — stat-range + icon filters, ANDed. Shared by the
                lineup creator and the draft page. On mobile it folds into the
                "More filters" collapse (see FilterBar.css); the active-rule
                count is included in the toggle chip above. The row exists
                only while it holds rules ("+ Add filter" is in the row above). */}
            {filters.rules.length > 0 && <div className="filter-rules-row">
                {filters.rules.map((rule, idx) => (
                    <div key={idx} className="filter-rule">
                        {rule.kind === 'range' ? (
                            <>
                                <span className="filter-rule-label">{RANGE_LABEL[rule.field]}</span>
                                <input
                                    type="number"
                                    className="filter-rule-num"
                                    placeholder={String(options.statBounds[rule.field].min)}
                                    value={rule.min ?? ''}
                                    onChange={e => setBound(idx, 'min', e.target.value)}
                                    aria-label={`${RANGE_LABEL[rule.field]} minimum`}
                                />
                                <span className="filter-rule-dash">–</span>
                                <input
                                    type="number"
                                    className="filter-rule-num"
                                    placeholder={String(options.statBounds[rule.field].max)}
                                    value={rule.max ?? ''}
                                    onChange={e => setBound(idx, 'max', e.target.value)}
                                    aria-label={`${RANGE_LABEL[rule.field]} maximum`}
                                />
                            </>
                        ) : (
                            <span className="filter-rule-label">Icon: {rule.icon}</span>
                        )}
                        <button
                            type="button"
                            className="filter-rule-remove"
                            onClick={() => removeRule(idx)}
                            aria-label="Remove filter"
                        >×</button>
                    </div>
                ))}
            </div>}
        </div>
    );
}
