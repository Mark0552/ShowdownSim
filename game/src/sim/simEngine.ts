/**
 * MLB Showdown simulator — core engine (browser-compatible ES module port of simulation/sim.js).
 *
 * Runs every hitter against every pitcher for N at-bats each, tracking outcomes
 * and stats. The parent (Web Worker) is responsible for orchestrating calls and
 * reporting progress.
 */

// ============================================================================
// TYPES
// ============================================================================

export interface RawHitter {
    '#': number;
    Name: string;
    Ed: string;
    Team: string;
    Points: number;
    'Yr.': string;
    onBase: number;
    Speed: number;
    Position: string;
    H: string;
    Icons: string | null;
    SO: string | null; GB: string | null; FB: string | null; W: string | null;
    S: string | null; SPlus: string | null; DB: string | null; TR: string | null; HR: string | null;
    expansion?: string;
    imagePath?: string;
}

export interface RawPitcher {
    '#': number;
    Name: string;
    Ed: string;
    Team: string;
    Points: number;
    'Yr.': string;
    Control: number;
    IP?: number;
    Position: string;
    H: string;
    Icons: string | null;
    PU: string | null; SO: string | null; GB: string | null; FB: string | null;
    W: string | null; S: string | null; DB: string | null; HR: string | null;
    expansion?: string;
    imagePath?: string;
}

export interface Range { low: number; high: number }

export interface SimConfig {
    AT_BATS_PER_MATCHUP: number;
    SEED: string | null;
    WEIGHTS: {
        walk: number; single: number; singlePlus: number;
        double: number; triple: number; hr: number;
    };
}

export const DEFAULT_CONFIG: SimConfig = {
    AT_BATS_PER_MATCHUP: 100,
    SEED: null,
    WEIGHTS: {
        walk: 0.69,
        single: 0.88,
        singlePlus: 1.08,
        double: 1.24,
        triple: 1.56,
        hr: 1.95,
    },
};

// ============================================================================
// OUTCOME CONSTANTS
// ============================================================================

export const OUTCOME = {
    STRIKEOUT: 'strikeout',
    GROUNDBALL: 'groundball',
    FLYBALL: 'flyball',
    POPUP: 'popup',
    WALK: 'walk',
    SINGLE: 'single',
    SINGLEPLUS: 'singleplus',
    DOUBLE: 'double',
    TRIPLE: 'triple',
    HOMERUN: 'homeRun',
} as const;

export type OutcomeName = typeof OUTCOME[keyof typeof OUTCOME];

const HITTER_CHART_FIELDS: { field: string; outcome: OutcomeName }[] = [
    { field: 'SO', outcome: OUTCOME.STRIKEOUT },
    { field: 'GB', outcome: OUTCOME.GROUNDBALL },
    { field: 'FB', outcome: OUTCOME.FLYBALL },
    { field: 'W', outcome: OUTCOME.WALK },
    { field: 'S', outcome: OUTCOME.SINGLE },
    { field: 'SPlus', outcome: OUTCOME.SINGLEPLUS },
    { field: 'DB', outcome: OUTCOME.DOUBLE },
    { field: 'TR', outcome: OUTCOME.TRIPLE },
];

const PITCHER_CHART_FIELDS: { field: string; outcome: OutcomeName }[] = [
    { field: 'PU', outcome: OUTCOME.POPUP },
    { field: 'SO', outcome: OUTCOME.STRIKEOUT },
    { field: 'GB', outcome: OUTCOME.GROUNDBALL },
    { field: 'FB', outcome: OUTCOME.FLYBALL },
    { field: 'W', outcome: OUTCOME.WALK },
    { field: 'S', outcome: OUTCOME.SINGLE },
    { field: 'DB', outcome: OUTCOME.DOUBLE },
];

const OUT_OUTCOMES: OutcomeName[] = [OUTCOME.STRIKEOUT, OUTCOME.GROUNDBALL, OUTCOME.FLYBALL, OUTCOME.POPUP];

// ============================================================================
// UTILITIES
// ============================================================================

export function parseRange(range: string | null | undefined): Range | null {
    if (!range) return null;
    if (range.includes('-')) {
        const [low, high] = range.split('-').map(Number);
        if (high < low) return { low, high: low };
        return { low, high };
    }
    if (range.includes('+')) {
        return { low: parseInt(range.split('+')[0]), high: 20 };
    }
    const num = Number(range);
    if (isNaN(num)) return null;
    return { low: num, high: num };
}

export function rollInRange(roll: number, range: Range | null): boolean {
    return !!range && roll >= range.low && roll <= range.high;
}

/** A pitcher's role without the fielding-style suffix a card row can carry
 *  (one Closer is listed as "Closer+0"). */
export function pitcherRole(position: string | null | undefined): string {
    return (position ?? '').split('+')[0].trim();
}

// ============================================================================
// DATA PREPROCESSING
// ============================================================================

export interface PreparedHitter extends RawHitter {
    ranges: Record<string, Range | null>;
}
export interface PreparedPitcher extends RawPitcher {
    ranges: Record<string, Range | null>;
}

export function precomputeRanges<T extends { ranges?: Record<string, Range | null> } & Record<string, any>>(
    players: T[], fields: string[]
) {
    players.forEach(player => {
        player.ranges = {};
        fields.forEach(f => {
            player.ranges![f] = parseRange(player[f]);
        });
        if (player.HR) player.ranges!.HR = parseRange(player.HR);
    });
}

// ============================================================================
// PITCHER / HITTER STATE (mutable during sim)
// ============================================================================

export interface PitcherState {
    // Raw card metadata (carried over)
    Name: string; 'Yr.': string; Ed: string; '#': number; Team: string;
    Control: number; Position: string; IP?: number; H: string; Icons: string | null;
    Points: number;
    ranges: Record<string, Range | null>;
    // Display fields
    name: string; points: number; hand: string; team: string; edition: string;
    year: string | null; expansion: string | null;
    chart: Record<string, string>;
    imagePath?: string;
    // Counters
    battersFaced: number; outs: number;
    strikeouts: number; popups: number; groundballs: number; flyballs: number;
    walks: number; singles: number; singlepluses: number; doubles: number; triples: number; homeruns: number;
    kused: number; twentyUsed: number; RPused: number;
    /** Inning (20) and game (K, RP) in which each limited icon was last spent,
     *  counted on this pitcher's own outs: 3 to an inning, 27 to a game.
     *  -1 until first use. */
    iconLastUsed: { twentyInning: number; kGame: number; rpGame: number };
    hasRP: boolean; has20: boolean; hasK: boolean;
    iconImpact: {
        K: { hrsBlocked: number; tbSaved: number };
        twenty: { advantageSwings: number };
        RP: { advantageSwings: number };
    };
    whip?: number;
    mWHIP?: number;
}

export interface HitterState {
    name: string; points: number; icons: string | null;
    onBase: number; Speed: number; Position: string; hand: string; team: string;
    edition: string; year: string | null; expansion: string | null;
    imagePath?: string;
    chart: Record<string, string>;
    hits: number; singleplus: number; doubles: number; triples: number; homeRuns: number;
    walks: number; strikeouts: number; popups: number; flyballs: number; groundballs: number;
    atBats: number; gameAbCount: number; gameVuses: number; gameSused: boolean; gameHRused: boolean;
    Vused: number; Sused: number; HRused: number;
    iconImpact: {
        V: {
            /** Rerolls that reached base instead of making the out they replaced. */
            outsAvoided: number;
            /** What those rerolls came up as on the chart, before any S / HR upgrade. */
            gained: Partial<Record<OutcomeName, number>>;
        };
        S: { doublesFromSingles: number; tbGained: number };
        HR: { hrsFromDoubles: number; hrsFromTriples: number; tbGained: number };
    };
    iconList: string[];
    hasV: boolean; hasS: boolean; hasHR: boolean;
}

export function initializePitcher(pitcher: PreparedPitcher): PitcherState {
    return {
        Name: pitcher.Name, 'Yr.': pitcher['Yr.'], Ed: pitcher.Ed, '#': pitcher['#'], Team: pitcher.Team,
        Control: pitcher.Control, Position: pitcher.Position, IP: pitcher.IP,
        H: pitcher.H, Icons: pitcher.Icons, Points: pitcher.Points,
        ranges: pitcher.ranges,
        name: `${pitcher.Name} ${pitcher['Yr.']} ${pitcher.Ed} ${pitcher['#']} ${pitcher.Team}`,
        points: pitcher.Points,
        hand: pitcher.H,
        team: pitcher.Team,
        edition: pitcher.Ed,
        year: pitcher['Yr.'] || null,
        expansion: pitcher.expansion || null,
        chart: {
            PU: pitcher.PU || '-', SO: pitcher.SO || '-', GB: pitcher.GB || '-', FB: pitcher.FB || '-',
            W: pitcher.W || '-', S: pitcher.S || '-', DB: pitcher.DB || '-', HR: pitcher.HR || '-',
        },
        imagePath: pitcher.imagePath,
        battersFaced: 0, outs: 0,
        strikeouts: 0, popups: 0, groundballs: 0, flyballs: 0,
        walks: 0, singles: 0, singlepluses: 0, doubles: 0, triples: 0, homeruns: 0,
        kused: 0, twentyUsed: 0, RPused: 0,
        iconLastUsed: { twentyInning: -1, kGame: -1, rpGame: -1 },
        hasRP: pitcher.Icons?.includes('RP') || false,
        has20: pitcher.Icons?.includes('20') || false,
        hasK: pitcher.Icons?.includes('K') || false,
        iconImpact: {
            K: { hrsBlocked: 0, tbSaved: 0 },
            twenty: { advantageSwings: 0 },
            RP: { advantageSwings: 0 },
        },
    };
}

export function createHitterStats(hitter: PreparedHitter): HitterState {
    const icons = hitter.Icons ? hitter.Icons.split(' ') : [];
    return {
        name: `${hitter.Name} ${hitter['Yr.']} ${hitter.Ed} ${hitter['#']} ${hitter.Team}`,
        points: hitter.Points,
        icons: hitter.Icons,
        onBase: hitter.onBase,
        Speed: hitter.Speed,
        Position: hitter.Position,
        hand: hitter.H,
        team: hitter.Team,
        edition: hitter.Ed,
        year: hitter['Yr.'] || null,
        expansion: hitter.expansion || null,
        imagePath: hitter.imagePath,
        chart: {
            SO: hitter.SO || '-', GB: hitter.GB || '-', FB: hitter.FB || '-', W: hitter.W || '-',
            S: hitter.S || '-', SPlus: hitter.SPlus || '-', DB: hitter.DB || '-',
            TR: hitter.TR || '-', HR: hitter.HR || '-',
        },
        hits: 0, singleplus: 0, doubles: 0, triples: 0, homeRuns: 0,
        walks: 0, strikeouts: 0, popups: 0, flyballs: 0, groundballs: 0,
        atBats: 0, gameAbCount: 0, gameVuses: 0, gameSused: false, gameHRused: false,
        Vused: 0, Sused: 0, HRused: 0,
        iconImpact: {
            V: { outsAvoided: 0, gained: {} },
            S: { doublesFromSingles: 0, tbGained: 0 },
            HR: { hrsFromDoubles: 0, hrsFromTriples: 0, tbGained: 0 },
        },
        iconList: icons,
        hasV: icons.includes('V'),
        hasS: icons.includes('S'),
        hasHR: icons.includes('HR'),
    };
}

// ============================================================================
// SIMULATION CORE
// ============================================================================

function determineOutcome(player: { ranges: Record<string, Range | null> }, roll: number, isHitter: boolean): OutcomeName {
    const fields = isHitter ? HITTER_CHART_FIELDS : PITCHER_CHART_FIELDS;
    for (const { field, outcome } of fields) {
        if (rollInRange(roll, player.ranges[field])) return outcome;
    }
    if (player.ranges.HR && roll >= player.ranges.HR.low) return OUTCOME.HOMERUN;
    return OUTCOME.FLYBALL;
}

export type IconsMode = 'on' | 'off';

/** Linear weight of an outcome in wOBA / mWHIP. Outs weigh nothing. */
export function outcomeWeight(outcome: OutcomeName, weights: SimConfig['WEIGHTS']): number {
    switch (outcome) {
        case OUTCOME.WALK: return weights.walk;
        case OUTCOME.SINGLE: return weights.single;
        case OUTCOME.SINGLEPLUS: return weights.singlePlus;
        case OUTCOME.DOUBLE: return weights.double;
        case OUTCOME.TRIPLE: return weights.triple;
        case OUTCOME.HOMERUN: return weights.hr;
        default: return 0;
    }
}

function applyHitterIcons(outcome: OutcomeName, stats: HitterState, usingHitterChart: boolean, mode: IconsMode): OutcomeName | null {
    if (mode === 'off') return outcome;
    if (stats.hasV && stats.gameVuses < 2 && usingHitterChart && OUT_OUTCOMES.includes(outcome)) {
        stats.gameVuses++;
        stats.Vused++;
        return null;
    }
    if (stats.hasHR && !stats.gameHRused && (outcome === OUTCOME.DOUBLE || outcome === OUTCOME.TRIPLE)) {
        stats.gameHRused = true;
        stats.HRused++;
        if (outcome === OUTCOME.DOUBLE) {
            stats.iconImpact.HR.hrsFromDoubles++;
            stats.iconImpact.HR.tbGained += 2;
        } else {
            stats.iconImpact.HR.hrsFromTriples++;
            stats.iconImpact.HR.tbGained += 1;
        }
        return OUTCOME.HOMERUN;
    }
    if (stats.hasS && !stats.gameSused && (outcome === OUTCOME.SINGLE || outcome === OUTCOME.SINGLEPLUS)) {
        stats.gameSused = true;
        stats.Sused++;
        stats.iconImpact.S.doublesFromSingles++;
        stats.iconImpact.S.tbGained += 1;
        return OUTCOME.DOUBLE;
    }
    return outcome;
}

/**
 * @param rollReroll die for V rerolls. Giving it its own stream keeps an
 *   icons-on run drawing the same pitch and swing rolls as the icons-off run
 *   it is compared with, however many rerolls happen along the way.
 */
export function simulateAtBat(
    hitter: PreparedHitter, pitcher: PitcherState, stats: HitterState,
    rollDie: () => number, mode: IconsMode,
    rollReroll: () => number = rollDie,
): OutcomeName {
    const iconsEnabled = mode !== 'off';

    stats.gameAbCount++;
    if (stats.gameAbCount > 5) {
        stats.gameAbCount = 1;
        stats.gameVuses = 0;
        stats.gameSused = false;
        stats.gameHRused = false;
    }

    const basePitchDie = rollDie();
    const baseRoll = basePitchDie + pitcher.Control;
    let pitcherRoll = baseRoll;
    let hitterRoll = rollDie();

    const wouldUsePitcherChartWithoutIcons = baseRoll > hitter.onBase;

    // The outs recorded before this at-bat say which inning and game it
    // belongs to; a limited icon is available when it was last spent in an
    // earlier one.
    const inning = Math.floor(pitcher.outs / 3);
    const game = Math.floor(pitcher.outs / 27);
    const lastUsed = pitcher.iconLastUsed;

    if (iconsEnabled) {
        // RP: +3 through the first inning of each game.
        if (pitcher.hasRP && inning % 9 === 0) {
            pitcherRoll += 3;
            if (lastUsed.rpGame !== game) {
                pitcher.RPused++;
                lastUsed.rpGame = game;
            }
            if (!wouldUsePitcherChartWithoutIcons && pitcherRoll > hitter.onBase) {
                pitcher.iconImpact.RP.advantageSwings++;
            }
        }
        if (pitcher.has20 && lastUsed.twentyInning !== inning) {
            const rollBefore20 = pitcherRoll;
            pitcherRoll += 3;
            lastUsed.twentyInning = inning;
            pitcher.twentyUsed++;
            if (rollBefore20 <= hitter.onBase && pitcherRoll > hitter.onBase) {
                pitcher.iconImpact.twenty.advantageSwings++;
            }
        }
    }

    const usePitcherChart = pitcherRoll > hitter.onBase;
    const usingHitterChart = !usePitcherChart;

    let outcome: OutcomeName | null;
    let rerolled = false;
    do {
        const raw = usePitcherChart
            ? determineOutcome(pitcher, hitterRoll, false)
            : determineOutcome(hitter, hitterRoll, true);
        // As in the game, the defense answers the chart result first: K is
        // spent on a rolled home run, never on one the HR icon produces, and
        // the strikeout it makes is final (no hitter icon follows it).
        if (iconsEnabled && raw === OUTCOME.HOMERUN && pitcher.hasK && lastUsed.kGame !== game) {
            outcome = OUTCOME.STRIKEOUT;
            pitcher.kused++;
            lastUsed.kGame = game;
            pitcher.iconImpact.K.hrsBlocked++;
            pitcher.iconImpact.K.tbSaved += 4;
        } else {
            outcome = applyHitterIcons(raw, stats, usingHitterChart, mode);
            if (outcome === null) {
                // V: swing again on the same chart.
                hitterRoll = rollReroll();
                rerolled = true;
            } else if (rerolled && !OUT_OUTCOMES.includes(raw)) {
                const v = stats.iconImpact.V;
                v.outsAvoided++;
                v.gained[raw] = (v.gained[raw] ?? 0) + 1;
            }
        }
    } while (outcome === null);

    return outcome;
}

// ============================================================================
// STAT UPDATES
// ============================================================================

const STAT_UPDATES: Record<string, (s: HitterState) => void> = {
    [OUTCOME.SINGLE]: s => { s.hits++; },
    [OUTCOME.SINGLEPLUS]: s => { s.hits++; s.singleplus++; },
    [OUTCOME.DOUBLE]: s => { s.hits++; s.doubles++; },
    [OUTCOME.TRIPLE]: s => { s.hits++; s.triples++; },
    [OUTCOME.HOMERUN]: s => { s.hits++; s.homeRuns++; },
    [OUTCOME.WALK]: s => { s.walks++; },
    [OUTCOME.STRIKEOUT]: s => { s.strikeouts++; },
    [OUTCOME.POPUP]: s => { s.popups++; },
    [OUTCOME.FLYBALL]: s => { s.flyballs++; },
    [OUTCOME.GROUNDBALL]: s => { s.groundballs++; },
};

const PITCHER_STAT_UPDATES: Record<string, (p: PitcherState) => void> = {
    [OUTCOME.STRIKEOUT]: p => { p.strikeouts++; p.outs++; },
    [OUTCOME.POPUP]: p => { p.popups++; p.outs++; },
    [OUTCOME.FLYBALL]: p => { p.flyballs++; p.outs++; },
    [OUTCOME.GROUNDBALL]: p => { p.groundballs++; p.outs++; },
    [OUTCOME.WALK]: p => { p.walks++; },
    [OUTCOME.SINGLE]: p => { p.singles++; },
    [OUTCOME.SINGLEPLUS]: p => { p.singlepluses++; },
    [OUTCOME.DOUBLE]: p => { p.doubles++; },
    [OUTCOME.TRIPLE]: p => { p.triples++; },
    [OUTCOME.HOMERUN]: p => { p.homeruns++; },
};

export function updateHitterStats(stats: HitterState, outcome: OutcomeName) {
    stats.atBats++;
    STAT_UPDATES[outcome]?.(stats);
}

export function updatePitcherStats(pitcher: PitcherState, outcome: OutcomeName, weights: SimConfig['WEIGHTS']) {
    pitcher.battersFaced++;
    PITCHER_STAT_UPDATES[outcome]?.(pitcher);

    if (pitcher.outs > 0 && pitcher.outs % 3 === 0) {
        const ip = pitcher.outs / 3;
        const hits = pitcher.singles + pitcher.singlepluses + pitcher.doubles + pitcher.triples + pitcher.homeruns;
        pitcher.whip = (pitcher.walks + hits) / ip;
        const w = weights;
        pitcher.mWHIP = (
            pitcher.walks * w.walk +
            pitcher.singles * w.single +
            pitcher.singlepluses * w.singlePlus +
            pitcher.doubles * w.double +
            pitcher.triples * w.triple +
            pitcher.homeruns * w.hr
        ) / ip;
    }
}
