/**
 * Stat finalization, regression, percentiles, and value-score helpers.
 * Ported from simulation/sim.js.
 */

import { linearRegression, mean, standardDeviation } from 'simple-statistics';
import { outcomeWeight, pitcherRole } from './simEngine';
import type { HitterState, OutcomeName, PitcherState, SimConfig } from './simEngine';

// Final, display-ready hitter row (post-simulation)
export interface HitterFinal {
    name: string; points: number; icons: string | null;
    onBase: number; Speed: number; Position: string; hand: string; team: string;
    edition: string; year: string | null; expansion: string | null; imagePath?: string;
    chart: Record<string, string>;
    hits: number; singleplus: number; doubles: number; triples: number; homeRuns: number;
    walks: number; strikeouts: number; popups: number; flyballs: number; groundballs: number;
    atBats: number;
    Vused: number; Sused: number; HRused: number;
    singles: number;
    battingAverage: number; onBasePercentage: number; sluggingPercentage: number;
    iso: number; ops: number; woba: number;
    kPct: number; bbPct: number; hrPct: number; babip: number; gbFbRatio: number;
    vIconOutsAvoided: number; vIconObpImpact: number;
    sIconUpgrades: number; sIconSlgImpact: number;
    hrIconUpgrades: number; hrIconSlgImpact: number;
    totalIconSlgImpact: number; totalIconWobaImpact: number;
    // Computed later (regressions, percentiles, value)
    opsDeviation?: number; wobaDeviation?: number;
    opsPercentile?: number; wobaPercentile?: number;
    valueScore?: number; valueRating?: number;
    // Pricing residual from the hedonic regression (actual - predicted).
    // Populated in SimulationPage from a per-catalog fit.
    priceResidual?: number;
    // Combined z-score within position group: z(OPS dev) - z(price resid).
    combinedScore?: number;
}

export interface PitcherFinal extends Omit<PitcherState, 'iconImpact' | 'iconLastUsed' | 'ranges'> {
    kPct: number; bbPct: number; kBbRatio: number; hr9: number; gbPct: number;
    oppAvg: number; oppOps: number;
    kIconHRsBlocked: number; kIconTBSaved: number; kIconSlgImpact: number;
    twentyIconAdvantageSwings: number; twentyIconSwingRate: number;
    rpIconAdvantageSwings: number; rpIconSwingRate: number;
    totalIconSlgReduction: number;
    whipDeviation?: number; mWHIPDeviation?: number;
    whipPercentile?: number; mWHIPPercentile?: number;
    valueScore?: number; valueRating?: number;
    priceResidual?: number;
    // Combined z-score within role group: -z(WHIP dev) - z(price resid).
    combinedScore?: number;
}

/** Total bases as the simulator scores them: a Single+ is worth two, like a
 *  double. Hitter SLG and pitcher opponent SLG both go through here so the
 *  same at-bats give the same number on either side. */
function totalBasesOf(singles: number, singlePluses: number, doubles: number, triples: number, homeRuns: number): number {
    return singles + (2 * singlePluses) + (2 * doubles) + (3 * triples) + (4 * homeRuns);
}

export function calculateFinalStats(stats: HitterState, weights: SimConfig['WEIGHTS']): HitterFinal {
    const pa = stats.atBats;
    const ab = pa - stats.walks;
    const singles = stats.hits - stats.doubles - stats.triples - stats.homeRuns - stats.singleplus;
    const totalBases = totalBasesOf(singles, stats.singleplus, stats.doubles, stats.triples, stats.homeRuns);

    const battingAverage = ab === 0 ? 0 : stats.hits / ab;
    const onBasePercentage = pa === 0 ? 0 : (stats.hits + stats.walks) / pa;
    const sluggingPercentage = ab === 0 ? 0 : totalBases / ab;
    const iso = sluggingPercentage - battingAverage;

    const kPct = pa === 0 ? 0 : stats.strikeouts / pa;
    const bbPct = pa === 0 ? 0 : stats.walks / pa;
    const hrPct = ab === 0 ? 0 : stats.homeRuns / ab;

    const babipDenom = ab - stats.strikeouts - stats.homeRuns;
    const babip = babipDenom <= 0 ? 0 : (stats.hits - stats.homeRuns) / babipDenom;
    const gbFbRatio = stats.flyballs === 0 ? 0 : stats.groundballs / stats.flyballs;

    const w = weights;
    const woba = (ab + stats.walks) === 0 ? 0 : (
        w.walk * stats.walks +
        w.single * singles +
        w.singlePlus * stats.singleplus +
        w.double * stats.doubles +
        w.triple * stats.triples +
        w.hr * stats.homeRuns
    ) / (ab + stats.walks);

    const iconImpact = stats.iconImpact;
    // Every out a V reroll avoided is one more time on base, and the whole
    // linear weight of what the reroll came up as, since an out weighs nothing.
    const vObpImpact = pa > 0 ? iconImpact.V.outsAvoided / pa : 0;
    const vWobaGained = (Object.entries(iconImpact.V.gained) as [OutcomeName, number][])
        .reduce((sum, [outcome, count]) => sum + count * outcomeWeight(outcome, w), 0);
    const sSlgImpact = ab > 0 ? iconImpact.S.tbGained / ab : 0;
    const hrSlgImpact = ab > 0 ? iconImpact.HR.tbGained / ab : 0;
    const totalIconSlgImpact = sSlgImpact + hrSlgImpact;

    const vWobaImpact = pa > 0 ? vWobaGained / pa : 0;
    const sWobaImpact = pa > 0 ? (iconImpact.S.doublesFromSingles * (w.double - w.single)) / pa : 0;
    const hrWobaImpact = pa > 0 ? (
        (iconImpact.HR.hrsFromDoubles * (w.hr - w.double)) +
        (iconImpact.HR.hrsFromTriples * (w.hr - w.triple))
    ) / pa : 0;
    const totalIconWobaImpact = vWobaImpact + sWobaImpact + hrWobaImpact;

    return {
        name: stats.name,
        points: stats.points,
        icons: stats.icons,
        onBase: stats.onBase, Speed: stats.Speed, Position: stats.Position, hand: stats.hand,
        team: stats.team, edition: stats.edition, year: stats.year, expansion: stats.expansion,
        imagePath: stats.imagePath, chart: stats.chart,
        hits: stats.hits, singleplus: stats.singleplus,
        doubles: stats.doubles, triples: stats.triples, homeRuns: stats.homeRuns,
        walks: stats.walks, strikeouts: stats.strikeouts,
        popups: stats.popups, flyballs: stats.flyballs, groundballs: stats.groundballs,
        atBats: stats.atBats,
        Vused: stats.Vused, Sused: stats.Sused, HRused: stats.HRused,
        singles,
        battingAverage, onBasePercentage, sluggingPercentage,
        iso, ops: onBasePercentage + sluggingPercentage, woba,
        kPct, bbPct, hrPct, babip, gbFbRatio,
        vIconOutsAvoided: iconImpact.V.outsAvoided,
        vIconObpImpact: vObpImpact,
        sIconUpgrades: iconImpact.S.doublesFromSingles,
        sIconSlgImpact: sSlgImpact,
        hrIconUpgrades: iconImpact.HR.hrsFromDoubles + iconImpact.HR.hrsFromTriples,
        hrIconSlgImpact: hrSlgImpact,
        totalIconSlgImpact,
        totalIconWobaImpact,
    };
}

// ============================================================================
// REGRESSION / PERCENTILES / VALUE
// ============================================================================

export function calculateRegressions<T extends Record<string, any>>(
    players: T[], xField: string, yFields: { value: string; deviation: string }[]
) {
    if (!players || players.length < 2) {
        players.forEach(p => yFields.forEach(f => ((p as any)[f.deviation] = 0)));
        return;
    }
    yFields.forEach(({ value, deviation }) => {
        const data = players.map(p => [p[xField] as number, p[value] as number]);
        const model = linearRegression(data);
        players.forEach(p => {
            const expected = model.m * p[xField] + model.b;
            (p as any)[deviation] = p[value] - expected;
        });
    });
}

export function calculatePercentiles<T extends Record<string, any>>(players: T[], fields: string[]) {
    if (!players || players.length === 0) return;
    fields.forEach(field => {
        const sorted = [...players].sort((a, b) => (a[field] as number) - (b[field] as number));
        const n = sorted.length;
        sorted.forEach((player, index) => {
            (player as any)[`${field}Percentile`] = Math.round((index / (n - 1 || 1)) * 100);
        });
    });
}

export function calculateHitterValueScore(players: HitterFinal[]) {
    if (!players || players.length < 2) {
        players.forEach(p => { p.valueScore = 0; p.valueRating = 50; });
        return;
    }
    const opsDeviations = players.map(p => p.opsDeviation || 0);
    const wobaDeviations = players.map(p => p.wobaDeviation || 0);
    const opsMean = mean(opsDeviations);
    const opsStd = standardDeviation(opsDeviations) || 1;
    const wobaMean = mean(wobaDeviations);
    const wobaStd = standardDeviation(wobaDeviations) || 1;

    players.forEach(p => {
        const opsZ = ((p.opsDeviation || 0) - opsMean) / opsStd;
        const wobaZ = ((p.wobaDeviation || 0) - wobaMean) / wobaStd;
        p.valueScore = (opsZ + wobaZ) / 2;
        p.valueRating = Math.max(0, Math.min(100, Math.round(50 + (p.valueScore * 15))));
    });
}

export function calculatePitcherValueScore(pitchers: PitcherFinal[]) {
    if (!pitchers || pitchers.length < 2) {
        pitchers.forEach(p => { p.valueScore = 0; p.valueRating = 50; });
        return;
    }
    const whipDeviations = pitchers.map(p => p.whipDeviation || 0);
    const mWhipDeviations = pitchers.map(p => p.mWHIPDeviation || 0);
    const whipMean = mean(whipDeviations);
    const whipStd = standardDeviation(whipDeviations) || 1;
    const mWhipMean = mean(mWhipDeviations);
    const mWhipStd = standardDeviation(mWhipDeviations) || 1;

    pitchers.forEach(p => {
        const whipZ = -((p.whipDeviation || 0) - whipMean) / whipStd;
        const mWhipZ = -((p.mWHIPDeviation || 0) - mWhipMean) / mWhipStd;
        p.valueScore = (whipZ + mWhipZ) / 2;
        p.valueRating = Math.max(0, Math.min(100, Math.round(50 + (p.valueScore * 15))));
    });
}

export function calculatePitcherFinalStats(pitchers: PitcherState[], _weights: SimConfig['WEIGHTS']): PitcherFinal[] {
    return pitchers.map(p => {
        const bf = p.battersFaced || 1;
        const ip = p.outs / 3 || 1;
        const totalHits = p.singles + p.singlepluses + p.doubles + p.triples + p.homeruns;
        const ab = bf - p.walks;

        const kPct = p.strikeouts / bf;
        const bbPct = p.walks / bf;
        const kBbRatio = p.walks === 0 ? p.strikeouts : p.strikeouts / p.walks;
        const hr9 = (p.homeruns / ip) * 9;
        const gbPct = (bf - p.walks) === 0 ? 0 : p.groundballs / (bf - p.walks);
        const oppAvg = ab === 0 ? 0 : totalHits / ab;

        const totalBases = totalBasesOf(p.singles, p.singlepluses, p.doubles, p.triples, p.homeruns);
        const oppObp = bf === 0 ? 0 : (totalHits + p.walks) / bf;
        const oppSlg = ab === 0 ? 0 : totalBases / ab;
        const oppOps = oppObp + oppSlg;

        const kIconSlgImpact = p.iconImpact.K.tbSaved / bf;
        const twentyIconSwingRate = p.twentyUsed > 0 ? (p.iconImpact.twenty.advantageSwings / p.twentyUsed) : 0;
        const rpIconSwingRate = p.RPused > 0 ? (p.iconImpact.RP.advantageSwings / p.RPused) : 0;

        const { iconImpact: _ii, iconLastUsed: _il, ranges: _rg, ...rest } = p;
        void _ii; void _il; void _rg;

        return {
            ...rest,
            kPct, bbPct, kBbRatio, hr9, gbPct, oppAvg, oppOps,
            kIconHRsBlocked: p.iconImpact.K.hrsBlocked,
            kIconTBSaved: p.iconImpact.K.tbSaved,
            kIconSlgImpact,
            twentyIconAdvantageSwings: p.iconImpact.twenty.advantageSwings,
            twentyIconSwingRate,
            rpIconAdvantageSwings: p.iconImpact.RP.advantageSwings,
            rpIconSwingRate,
            totalIconSlgReduction: kIconSlgImpact,
        };
    });
}

// ============================================================================
// REPORT TABS AND COLUMNS (shared by the Simulation page and the HTML export)
// ============================================================================

export const HITTER_POSITIONS = ['All Hitters', 'C', '1B', '2B', '3B', 'SS', 'LF-RF', 'CF', 'DH'];
export const PITCHER_ROLES = ['Starters', 'Relievers+Closers'];

export interface ReportColumn<T> {
    key: keyof T & string;
    label: string;
    decimals?: number;
    desc?: string;
    colorCode?: 'positive-good' | 'negative-good';
}

export const HITTER_COLUMNS: ReportColumn<HitterFinal>[] = [
    { key: 'valueRating', label: 'Val', decimals: 0, desc: 'Value Rating (0-100). Combined z-score of OPS and wOBA deviation vs points, scaled 0-100. 50 = average for cost, higher = better value.' },
    { key: 'name', label: 'Name', desc: 'Player name, year, edition, card number, team.' },
    { key: 'points', label: 'Pts', decimals: 0, desc: 'Card point cost for team building.' },
    { key: 'onBase', label: 'OB', decimals: 0, desc: 'On-Base number. Pitcher must roll d20 + Control > OB to use pitcher chart.' },
    { key: 'Speed', label: 'Spd', decimals: 0, desc: 'Speed rating.' },
    { key: 'Position', label: 'Pos', desc: 'Fielding position(s) with +N fielding bonus.' },
    { key: 'icons', label: 'Ico', desc: 'Icons on this card (V, S, HR, SB, etc.).' },
    { key: 'battingAverage', label: 'AVG', decimals: 3, desc: 'Batting Average = H / AB.' },
    { key: 'onBasePercentage', label: 'OBP', decimals: 3, desc: 'On-Base Pct = (H + BB) / PA.' },
    { key: 'sluggingPercentage', label: 'SLG', decimals: 3, desc: 'Slugging Pct = Total Bases / AB.' },
    { key: 'ops', label: 'OPS', decimals: 3, desc: 'OPS = OBP + SLG.' },
    { key: 'woba', label: 'wOBA', decimals: 3, desc: 'Weighted On-Base Avg — weights each outcome by run value: (0.69·BB + 0.88·1B + 1.08·1B+ + 1.24·2B + 1.56·3B + 1.95·HR) / PA.' },
    { key: 'iso', label: 'ISO', decimals: 3, desc: 'Isolated Power = SLG - AVG.' },
    { key: 'kPct', label: 'K%', decimals: 3, desc: 'Strikeout rate = SO / PA.' },
    { key: 'bbPct', label: 'BB%', decimals: 3, desc: 'Walk rate = BB / PA.' },
    { key: 'hrPct', label: 'HR%', decimals: 3, desc: 'HR rate = HR / AB.' },
    { key: 'opsDeviation', label: 'OPS±', decimals: 3, colorCode: 'positive-good', desc: 'OPS deviation from points regression within position. Positive (green) = overperforming for cost.' },
    { key: 'wobaDeviation', label: 'wOBA±', decimals: 3, colorCode: 'positive-good', desc: 'wOBA deviation from points regression. Positive (green) = overperforming for cost.' },
    { key: 'priceResidual', label: 'Pts±', decimals: 0, colorCode: 'negative-good', desc: 'Points residual from the pricing regression (actual - predicted). Negative (green) = card costs LESS than the stats-formula predicts = underpriced. Positive (red) = overpriced per the formula.' },
    { key: 'combinedScore', label: 'z+/−', decimals: 2, colorCode: 'positive-good', desc: 'Combined z-score within position group: avg[z(OPS±), z(wOBA±)] − z(Pts±). Higher (green) = outperforms AND/OR underpriced; lower (red) = the opposite. Performance averages both OPS and wOBA deviations (same pair that feeds Val) so offense signal is balanced against price.' },
    { key: 'hits', label: 'H', decimals: 0, desc: 'Hits = 1B + 1B+ + 2B + 3B + HR.' },
    { key: 'doubles', label: '2B', decimals: 0, desc: 'Doubles.' },
    { key: 'triples', label: '3B', decimals: 0, desc: 'Triples.' },
    { key: 'homeRuns', label: 'HR', decimals: 0, desc: 'Home runs.' },
    { key: 'walks', label: 'BB', decimals: 0, desc: 'Walks.' },
    { key: 'strikeouts', label: 'SO', decimals: 0, desc: 'Strikeouts.' },
    { key: 'Vused', label: 'V', decimals: 0, desc: 'V (Vision) icon uses — rerolls of outs on hitter chart (max 2 per 5-AB game).' },
    { key: 'Sused', label: 'S', decimals: 0, desc: 'S (Speed) icon uses — singles upgraded to doubles (once per 5-AB game).' },
    { key: 'HRused', label: 'HR*', decimals: 0, desc: 'HR (Power) icon uses — doubles/triples upgraded to HRs (once per 5-AB game).' },
    { key: 'totalIconWobaImpact', label: 'Ico+', decimals: 3, colorCode: 'positive-good', desc: 'Total icon wOBA impact — estimated wOBA boost from all icons combined.' },
];

export const PITCHER_COLUMNS: ReportColumn<PitcherFinal>[] = [
    { key: 'valueRating', label: 'Val', decimals: 0, desc: 'Value Rating (0-100). Combined z-score of WHIP and mWHIP deviation vs points.' },
    { key: 'name', label: 'Name', desc: 'Pitcher name, year, edition, card number, team.' },
    { key: 'points', label: 'Pts', decimals: 0, desc: 'Card point cost.' },
    { key: 'Control', label: 'Ctrl', decimals: 0, desc: 'Control — added to pitcher d20 roll.' },
    { key: 'IP', label: 'IP', decimals: 0, desc: 'Innings Pitched capacity.' },
    { key: 'Icons', label: 'Ico', desc: 'Icons (K, 20, RP).' },
    { key: 'whip', label: 'WHIP', decimals: 3, desc: 'Walks + Hits per IP = (BB + H) / IP. Lower = better.' },
    { key: 'mWHIP', label: 'mWHIP', decimals: 3, desc: 'Modified WHIP weighting baserunners by run value. Lower = better.' },
    { key: 'oppAvg', label: 'OppAVG', decimals: 3, desc: 'Opponent batting avg against this pitcher. Lower = better.' },
    { key: 'oppOps', label: 'OppOPS', decimals: 3, desc: 'Opponent OPS against this pitcher. Lower = better.' },
    { key: 'kPct', label: 'K%', decimals: 3, desc: 'Strikeout rate = SO / BF. Higher = better.' },
    { key: 'bbPct', label: 'BB%', decimals: 3, desc: 'Walk rate = BB / BF. Lower = better.' },
    { key: 'kBbRatio', label: 'K/BB', decimals: 2, desc: 'Strikeout-to-walk ratio.' },
    { key: 'hr9', label: 'HR/9', decimals: 2, desc: 'Home runs per 9 IP.' },
    { key: 'whipDeviation', label: 'WHIP±', decimals: 3, colorCode: 'negative-good', desc: 'WHIP deviation from regression. Negative (green) = better than expected for cost.' },
    { key: 'mWHIPDeviation', label: 'mWHIP±', decimals: 3, colorCode: 'negative-good', desc: 'mWHIP deviation from regression. Negative (green) = better than expected.' },
    { key: 'priceResidual', label: 'Pts±', decimals: 0, colorCode: 'negative-good', desc: 'Points residual from pricing regression (actual - predicted). Negative (green) = underpriced per stats formula.' },
    { key: 'combinedScore', label: 'z+/−', decimals: 2, colorCode: 'positive-good', desc: 'Combined z-score within role group: −avg[z(WHIP±), z(mWHIP±)] − z(Pts±). Higher (green) = lower WHIP AND/OR underpriced; lower (red) = the opposite. Performance averages both WHIP metrics (same pair that feeds Val) so pitching signal is balanced against price.' },
    { key: 'battersFaced', label: 'BF', decimals: 0, desc: 'Batters Faced.' },
    { key: 'strikeouts', label: 'SO', decimals: 0, desc: 'Strikeouts.' },
    { key: 'walks', label: 'BB', decimals: 0, desc: 'Walks.' },
    { key: 'homeruns', label: 'HR', decimals: 0, desc: 'Home runs allowed.' },
    { key: 'kIconHRsBlocked', label: 'K*', decimals: 0, desc: 'K icon uses — HRs converted to strikeouts (once per 9 innings).' },
    { key: 'twentyIconAdvantageSwings', label: '20*', decimals: 0, desc: '20 icon advantage swings — +3 control bonus flipped from hitter to pitcher chart.' },
    { key: 'rpIconAdvantageSwings', label: 'RP*', decimals: 0, desc: 'RP icon advantage swings — first-inning +3 control bonus flipped chart.' },
];

/** CSS class that colours a deviation-style cell green or red. */
export function cellClass<T>(col: ReportColumn<T>, val: unknown): string {
    if (!col.colorCode || typeof val !== 'number') return '';
    if (col.colorCode === 'positive-good') {
        if (val > 0.02) return 'sim-val-good';
        if (val < -0.02) return 'sim-val-bad';
    } else if (col.colorCode === 'negative-good') {
        if (val < -0.02) return 'sim-val-good';
        if (val > 0.02) return 'sim-val-bad';
    }
    return '';
}

/** Card display name → pricing residual (actual − predicted points). */
export type PriceResiduals = Map<string, number>;

/** Combined z-score = avg(perf z-scores) − z(price residual), per row within
 *  the passed group. Each performance getter is z-scored separately and the
 *  results averaged, so the performance axis stays balanced against the single
 *  price axis however many signals are combined.
 *  perfHigherBetter=true for hitters (OPS/wOBA up = good);
 *  perfHigherBetter=false for pitchers (WHIP/mWHIP down = good). */
export function assignCombinedScore<T extends { priceResidual?: number; combinedScore?: number }>(
    rows: T[],
    perfGetters: Array<(r: T) => number | undefined>,
    perfHigherBetter: boolean,
): void {
    if (rows.length < 2 || perfGetters.length === 0) {
        rows.forEach(r => { r.combinedScore = 0; });
        return;
    }
    const perfStats = perfGetters.map(get => {
        const vals = rows.map(r => get(r) ?? 0);
        return { mean: mean(vals), std: standardDeviation(vals) || 1 };
    });
    const priceVals = rows.map(r => r.priceResidual ?? 0);
    const priceMean = mean(priceVals);
    const priceStd = standardDeviation(priceVals) || 1;
    for (const r of rows) {
        let perfZSum = 0;
        for (let i = 0; i < perfGetters.length; i++) {
            const v = perfGetters[i](r) ?? 0;
            perfZSum += (v - perfStats[i].mean) / perfStats[i].std;
        }
        const perfZ = perfZSum / perfGetters.length;
        const priceZ = ((r.priceResidual ?? 0) - priceMean) / priceStd;
        r.combinedScore = (perfHigherBetter ? perfZ : -perfZ) - priceZ;
    }
}

function attachPriceResiduals<T extends { name: string; priceResidual?: number }>(
    rows: T[], priceResiduals: PriceResiduals,
) {
    for (const row of rows) {
        const residual = priceResiduals.get(row.name);
        if (residual !== undefined) row.priceResidual = residual;
    }
}

/**
 * Split hitters into the report's position tabs and fill in the group-relative
 * columns (deviation, value rating, combined score), sorted by value rating.
 *
 * A hitter appears in "All Hitters" and in every position on the card, and
 * those columns differ per group, so each group gets its own copies of the
 * rows. The input rows are never mutated.
 */
export function groupHittersByPosition(
    hitters: HitterFinal[], priceResiduals?: PriceResiduals | null,
): Record<string, HitterFinal[]> {
    const members: Record<string, HitterFinal[]> = Object.fromEntries(HITTER_POSITIONS.map(p => [p, [] as HitterFinal[]]));
    for (const h of hitters) {
        members['All Hitters'].push(h);
        if (!h.Position) continue;
        // A Set so a card like "3B+3, IF+1" doesn't land in 3B twice.
        const targets = new Set<string>();
        for (const part of h.Position.split(',')) {
            const pos = part.trim().split('+')[0];
            if (HITTER_POSITIONS.includes(pos)) targets.add(pos);
            if (pos === 'IF') ['1B', '2B', '3B', 'SS'].forEach(p => targets.add(p));
            if (pos === 'OF') ['LF-RF', 'CF'].forEach(p => targets.add(p));
        }
        targets.forEach(t => members[t].push(h));
    }

    const out: Record<string, HitterFinal[]> = {};
    for (const pos of HITTER_POSITIONS) {
        const rows = members[pos].map(h => ({ ...h }));
        calculateRegressions(rows, 'points', [
            { value: 'ops', deviation: 'opsDeviation' },
            { value: 'woba', deviation: 'wobaDeviation' },
        ]);
        calculatePercentiles(rows, ['ops', 'woba', 'battingAverage', 'onBasePercentage', 'sluggingPercentage']);
        calculateHitterValueScore(rows);
        if (priceResiduals) {
            attachPriceResiduals(rows, priceResiduals);
            assignCombinedScore(rows, [r => r.opsDeviation, r => r.wobaDeviation], true);
        }
        rows.sort((a, b) => (b.valueRating || 0) - (a.valueRating || 0));
        out[pos] = rows;
    }
    return out;
}

/** Pitcher counterpart of groupHittersByPosition: one tab per role group. */
export function groupPitchersByRole(
    pitchers: PitcherFinal[], priceResiduals?: PriceResiduals | null,
): Record<string, PitcherFinal[]> {
    const out: Record<string, PitcherFinal[]> = { 'Starters': [], 'Relievers+Closers': [] };
    for (const p of pitchers) {
        const role = pitcherRole(p.Position);
        if (role === 'Starter') out['Starters'].push({ ...p });
        else if (role === 'Reliever' || role === 'Closer') out['Relievers+Closers'].push({ ...p });
    }
    for (const role of PITCHER_ROLES) {
        const rows = out[role];
        calculateRegressions(rows, 'points', [
            { value: 'whip', deviation: 'whipDeviation' },
            { value: 'mWHIP', deviation: 'mWHIPDeviation' },
        ]);
        calculatePercentiles(rows, ['whip', 'mWHIP']);
        calculatePitcherValueScore(rows);
        if (priceResiduals) {
            attachPriceResiduals(rows, priceResiduals);
            // WHIP and mWHIP are lower-is-better, so the perf z-score is flipped.
            assignCombinedScore(rows, [r => r.whipDeviation, r => r.mWHIPDeviation], false);
        }
        rows.sort((a, b) => (b.valueRating || 0) - (a.valueRating || 0));
    }
    return out;
}
