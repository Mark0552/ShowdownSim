/**
 * MLB Showdown Game Engine — Types Only
 *
 * The server (server/engine.js) is the single source of truth for all game logic.
 * This file exports only types/interfaces and pure read-only helpers used by the UI.
 */

// ============================================================================
// OUTCOME & PHASE
// ============================================================================

export type Outcome = 'SO' | 'GB' | 'FB' | 'PU' | 'W' | 'S' | 'SPlus' | 'DB' | 'TR' | 'HR' | 'SAC' | 'IBB';

/** What the most recent d20 was rolled for (GameState.lastRollType). Stamped
 *  by the server in the same update as lastRoll / rollSequence:
 *    sp         — starting-pitcher roll (home team)
 *    pitch      — pitch roll (fielding team)
 *    swing      — swing roll (batting team)
 *    fielding   — ground-ball play: double-play attempt or hold throw
 *    extra_base — outfield throw at a runner taking an extra base
 *    steal      — catcher's throw on a steal
 *    bunt       — sacrifice-bunt roll on the pitcher's chart (batting team) */
export type RollType = 'sp' | 'pitch' | 'swing' | 'fielding' | 'extra_base' | 'steal' | 'bunt';

export type Phase =
    | 'sp_roll'          // home team rolls for starting pitchers
    | 'defense_setup'    // defense arranges alignment at half-inning start (drag-drop)
    | 'pre_atbat'        // offense can pinch hit, steal, use SB icon
    | 'defense_sub'      // defense can change pitcher, use 20/RP icons, walk the batter intentionally
    | 'bunt_decision'    // offense decides whether to sacrifice bunt
    | 'pitch'
    | 'swing'
    | 'result_icons'     // post-result icon decisions (K, HR, V, S)
    | 'gb_decision'      // defense chooses GB handling (DP, hold, force home)
    | 'steal_sb'                 // offense decides whether to use SB icon for the current pending-sb runner
    | 'steal_trailing_decision'  // offense decides STEAL or STAY for a trailing runner on 1st
    | 'steal_resolve'            // defense picks throw target + optional G icon
    | 'extra_base_offer' // offense decides whether to send runners
    | 'extra_base'       // defense chooses which runner to throw at
    | 'game_over';

// ============================================================================
// ICONS
// ============================================================================

export type IconName = 'K' | 'G' | 'HR' | 'V' | 'SB' | '20' | 'CY' | 'RP' | 'S' | 'R' | 'RY';

export interface IconUsage {
    [cardId: string]: {
        [icon: string]: number; // times used this game
    };
}

export interface IconOption {
    cardId: string;
    icon: string;
    description: string;
}

export interface IconPrompt {
    team: 'home' | 'away';
    availableIcons: IconOption[];
}

// ============================================================================
// PLAYER & TEAM
// ============================================================================

export interface PlayerSlot {
    cardId: string;
    name: string;
    onBase: number;
    speed: number;
    chart: any;
    icons: string[];
    imagePath: string;
    type: 'hitter' | 'pitcher';
    control?: number;
    ip?: number;
    /** Series fatigue: innings taken off `ip` for a reliever who pitched in
     *  consecutive earlier games of the series (set at game init). */
    ipPenalty?: number;
    role?: string;
    assignedPosition?: string;  // "SS", "CF", "LF-RF-1", "DH", etc.
    fielding?: number;          // fielding value at assigned position (pre-penalty)
    arm?: number;               // catcher Arm value (used for steal defense)
    isBackup?: boolean;         // bench player at 1/5 cost (timing restrictions)
    /** Native positions from the card — present on server-built PlayerSlots so
     *  the client can compute the out-of-position penalty for display. */
    positions?: { position: string; fielding: number }[];
    // Card metadata
    cardNumber?: string;
    edition?: string;
    team?: string;
    points?: number;
    year?: string;
    hand?: string;
    expansion?: string;
}

export interface BatterStats {
    pa: number;     // plate appearances
    ab: number;     // at bats
    h: number;      // hits
    r: number;      // runs scored
    rbi: number;    // runs batted in
    bb: number;     // walks
    ibb: number;    // intentional walks
    so: number;     // strikeouts
    hr: number;     // home runs
    db: number;     // doubles
    tr: number;     // triples
    tb: number;     // total bases
    sb: number;     // stolen bases
    cs: number;     // caught stealing
    gidp: number;   // grounded into double play
    sh: number;     // sacrifice hits (bunts)
    sf: number;     // sacrifice flies
}

export interface PitcherStats {
    ip: number;     // innings pitched (in thirds: 3 = 1 full inning)
    h: number;      // hits allowed
    r: number;      // runs allowed
    bb: number;     // walks allowed
    ibb: number;    // intentional walks
    so: number;     // strikeouts
    hr: number;     // home runs allowed
    bf: number;     // batters faced
}

export interface TeamState {
    userId: string;
    lineup: PlayerSlot[];       // 9 batters in order
    pitcher: PlayerSlot;        // active pitcher
    bullpen: PlayerSlot[];      // available relievers/closers
    bench: PlayerSlot[];        // bench hitters
    currentBatterIndex: number;
    runsPerInning: number[];
    // Advanced rules tracking
    usedPlayers: string[];            // cardIds of substituted-out players (can't return)
    iconUsage: IconUsage;             // track icon uses per player per game
    pitcherEntryInning: number;       // inning when current pitcher entered
    /** His team's lead when the current pitcher entered: negative if it was
     *  behind, 0 for the starter. Decides whether a finish is a save.
     *  Missing from games saved by a server that did not record it. */
    pitcherEntryLead?: number;
    outsRecordedByCurrentPitcher?: number; // outs this half-inning, credited to his IP when he leaves or it ends
    cyBonusInnings?: number;          // CY icon: extra effective IP from 1-2-3 innings
    totalInfieldFielding: number;     // sum of 1B+2B+3B+SS fielding (catchers have 0 fielding)
    totalOutfieldFielding: number;    // sum of LF+CF+RF fielding
    catcherArm: number;              // catcher's Arm value for steal defense
    // Per-player stats
    batterStats: { [cardId: string]: BatterStats };
    pitcherStats: { [cardId: string]: PitcherStats };
    // Phase 1 (substitution refactor): defensive alignment + roster lookup,
    // derived from lineup/pitcher/bench/bullpen and kept in sync after substitutions.
    // Will become primary state in later phases when subs can manipulate fielding
    // independently of batting order (double switches, position swaps).
    fieldingAt?: { [slotKey: string]: string };  // slotKey ("P","C","1B","LF-RF-1",...) → cardId
    roster?: { [cardId: string]: PlayerSlot };
    /** Subbed-out players' full PlayerSlot data, kept so the box score can
     *  still show their stats and tooltip after they've left the active lineup. */
    archivedPlayers?: { [cardId: string]: PlayerSlot };
}

// ============================================================================
// GB DECISION
// ============================================================================

export interface GPlayerOption {
    cardId: string;
    name: string;
    position: string;
}

export interface GbOptions {
    hasRunnerFirst: boolean;
    hasRunnerSecond: boolean;
    hasRunnerThird: boolean;
    canDP: boolean;
    canForceHome: boolean;
    canHoldThird: boolean;
    canHoldRunners: boolean;
    canAdvanceRunners: boolean;
    gPlayers: GPlayerOption[];  // all infielders with unused G icon
}

// ============================================================================
// STEAL
// ============================================================================

export type StealOutcome = 'pending-sb' | 'pending-go' | 'sb' | 'steal' | 'stay';

export interface StealThrowTarget {
    runnerId: string;
    runnerName: string;
    runnerSpeed: number;
    fromBase: string;
    toBase: string;
    /** +5 if throwing to 3rd (stays on the catcher's roll, not on speed). */
    throwBonus: number;
    /** Per-runner decision state. Resolved by the offense before the defense
     *  picks a throw target. */
    outcome?: StealOutcome;
    /** Whether this runner has an SB icon available. */
    sbAvailable?: boolean;
}

export interface StealAttempt {
    // Primary stealer (kept for back-compat with code paths that haven't
    // migrated to multi-target yet).
    runnerId: string;
    runnerName: string;
    runnerSpeed: number;
    fromBase: string;
    toBase: string;
    catcherArm: number;
    stealThirdBonus: number;
    catcherGPlayers: GPlayerOption[];
    /** All throw targets the defense can pick from. Single-runner steals
     *  list one target; the auto-advance-on-1st scenario lists two. */
    targets?: StealThrowTarget[];
}

export interface StealResult {
    runnerId: string;
    runnerName: string;
    roll: number;
    defenseTotal: number;
    runnerSpeed: number;
    safe: boolean;
    goldGloveUsed: boolean;
}

// ============================================================================
// DP & EXTRA BASE RESULTS
// ============================================================================

/** How the defense plays a ground ball with runners on. 'dp' and 'hold'
 *  roll; 'force_home' and 'advance' (take the out at first, runners move
 *  up) do not. */
export type GbChoice = 'dp' | 'hold' | 'force_home' | 'advance';

export interface DpResult {
    roll: number;             // 0 for the choices that do not roll
    defenseTotal: number;
    offenseSpeed: number;
    isDP: boolean;
    goldGloveUsed?: boolean;
    choice?: GbChoice;
}

export interface ExtraBaseCandidate {
    runnerId: string;
    runnerName: string;
    fromBase: string;
    toBase: string;
    runnerSpeed: number;
    targetWithBonuses: number; // speed + home bonus + 2-out bonus
}

export interface ExtraBaseResult {
    runnerId: string;
    runnerName: string;
    roll: number;
    defenseTotal: number;
    runnerSpeed: number;
    safe: boolean;
    goldGloveUsed?: boolean;
}

// ============================================================================
// GAME STATE
// ============================================================================

export interface BaseState {
    first: string | null;
    second: string | null;
    third: string | null;
}

export interface GameState {
    inning: number;
    halfInning: 'top' | 'bottom';
    outs: number;
    bases: BaseState;
    score: { home: number; away: number };
    homeTeam: TeamState;
    awayTeam: TeamState;
    phase: Phase;
    lastPitchRoll: number;
    lastPitchTotal: number;
    lastSwingRoll: number;
    lastOutcome: Outcome | null;
    usedPitcherChart: boolean;
    gameLog: string[];
    isOver: boolean;
    winnerId: string | null;
    // Advanced rules state
    fatiguePenalty: number;
    controlModifier: number;            // from 20/RP icons
    lastPitchControlMod: number;        // control modifier used for the last pitch (preserved before stripping)
    pendingDpResult: DpResult | null;
    extraBaseEligible: ExtraBaseCandidate[] | null;
    pendingExtraBaseResult: ExtraBaseResult | null;
    iconPrompt: IconPrompt | null;
    subPhaseStep: 'offense_first' | 'defense' | null;
    halfInningClean: boolean;           // for CY icon: true if no runners reached base
    icon20UsedThisInning: boolean;      // 20 icon: once per inning
    rpActiveInning: number | null;      // RP icon: which inning it's active for
    rpActiveTeam?: string | null;       // RP icon: which team activated it ('home' | 'away')
    rpActivePitcherId?: string | null;  // RP icon: the pitcher who activated it — the +3 is his alone
    rollSequence?: number;              // server-side counter incremented on each d20 roll
    iconChangeSequence?: number;        // server-side counter for icon-driven outcome changes (freezes lineup highlight w/o spinning dice)
    wlTracker?: { homeWP: string | null; awayWP: string | null; homeLP: string | null; awayLP: string | null };
    // GB and steal state
    gbOptions: GbOptions | null;
    pendingSteal: StealAttempt | null;
    pendingStealResult: StealResult | null;
    // True once the "batter vs pitcher" line has been logged for this at-bat,
    // so re-entering pre_atbat (after a steal, a pinch runner) doesn't repeat it.
    matchupLogged?: boolean;
    // One steal attempt per pre-at-bat (true after any steal resolves);
    // resets when the next batter comes up.
    stealUsedThisPreAtBat?: boolean;
    // CardIds of runners who've used their one active steal this trip to the
    // bases — populated on successful steal or S+ arrival, pruned when they
    // leave the bases, and fully reset on half-inning change.
    runnersAlreadyStole?: string[];
    // { [runnerCardId]: pitcherCardId } for the runners now on base: the
    // pitcher who put each one there, who is charged with the run if he scores.
    runnerResponsiblePitcher?: Record<string, string>;
    outsBeforeSwing: number;            // track outs before swing for +5 bonus on extra base
    spRoll: number | null;              // starting pitcher d20 roll result (for animation)
    lastRoll: number | null;            // most recent d20 roll (for dice animation)
    lastRollType: RollType | null;      // what lastRoll was rolled for
}

// ============================================================================
// ACTIONS
// ============================================================================

export type GameAction =
    | { type: 'ROLL_PITCH'; useIcon20?: boolean }
    | { type: 'ROLL_SWING' }
    | { type: 'PINCH_HIT'; benchCardId: string; lineupIndex: number }
    | { type: 'PITCHING_CHANGE'; bullpenCardId: string }
    | { type: 'PINCH_RUN'; base: 'first' | 'second' | 'third'; benchCardId: string }
    | { type: 'USE_ICON'; cardId: string; icon: string; targetId?: string }
    | { type: 'SEND_RUNNERS'; runnerIds: string[] }
    | { type: 'HOLD_RUNNERS' }
    | { type: 'EXTRA_BASE_THROW'; runnerId: string; goldGloveCardId?: string }
    | { type: 'GB_DECISION'; choice: GbChoice; goldGloveCardId?: string }
    | { type: 'STEAL'; runnerId: string }
    | { type: 'STEAL_SB_DECISION'; useSB: boolean }
    | { type: 'STEAL_G_DECISION'; goldGloveCardId?: string; targetRunnerId?: string }
    | { type: 'STEAL_TRAILING_DECISION'; attempt: boolean }
    | { type: 'SKIP_SUB' }
    | { type: 'SKIP_ICONS' }
    | { type: 'ROLL_STARTERS' }
    | { type: 'INTENTIONAL_WALK' }
    | { type: 'SAC_BUNT' }
    | { type: 'SKIP_BUNT' }
    | { type: 'DEFENSE_SETUP_COMMIT'; alignment: { [slotKey: string]: string } };

// ============================================================================
// PURE READ-ONLY HELPERS (used by UI)
// ============================================================================

export function getCurrentBatter(state: GameState): PlayerSlot {
    const team = state.halfInning === 'top' ? state.awayTeam : state.homeTeam;
    return team.lineup[team.currentBatterIndex];
}

export function getCurrentPitcher(state: GameState): PlayerSlot {
    const team = state.halfInning === 'top' ? state.homeTeam : state.awayTeam;
    return team.pitcher;
}

export interface PitcherFatigue {
    /** Innings the pitcher can work before he tires: card IP, less the
     *  series-fatigue penalty, less one per three runs allowed, plus one per
     *  CY-icon inning. */
    effectiveIp: number;
    /** Which inning of his outing `inning` is (1 = the inning he entered). */
    inningsPitching: number;
    /** Control he loses on a pitch thrown in `inning`: one per inning past
     *  effectiveIp. */
    penalty: number;
}

/** Fatigue of `team`'s current pitcher in `inning` — the same sum the server
 *  does when it rolls a pitch (server/engine/phases/pitch.js), for display.
 *  GameState.fatiguePenalty is NOT this: it is the penalty that applied to
 *  the last pitch thrown, by whichever team threw it. */
export function getPitcherFatigue(team: TeamState, inning: number): PitcherFatigue {
    const pitcher = team.pitcher;
    const cardIp = Math.max(0, (pitcher.ip || 0) - (pitcher.ipPenalty || 0));
    const runsAllowed = team.pitcherStats?.[pitcher.cardId]?.r || 0;
    const effectiveIp = Math.max(0, cardIp - Math.floor(runsAllowed / 3) + (team.cyBonusInnings || 0));
    const inningsPitching = inning - (team.pitcherEntryInning || 1) + 1;
    return { effectiveIp, inningsPitching, penalty: Math.max(0, inningsPitching - effectiveIp) };
}
