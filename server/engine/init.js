/**
 * Game state initialization.
 */

import { rollD20 } from './dice.js';
import { getFieldingFromSlot, computeFieldingTotals, buildFieldingAt, buildRoster } from './fielding.js';
import { enterPreAtBat } from './phases/substitutions.js';
import { enterDefenseSetupOrPreAtBat } from './phases/defenseSetup.js';

/**
 * @param seriesContext Optional: { gameNumber, homeStarterOffset, awayStarterOffset, relieverHistory, creatorUserId }
 *   - gameNumber: which game in the series (1-indexed)
 *   - homeStarterOffset / awayStarterOffset: SP number from game 1 roll (1-4)
 *   - relieverHistory: { creator: { cardId: [gameNums...] }, opponent: { ... } }
 *     (legacy format { home, away } is also accepted — interpreted as
 *     home=creator, opponent=away, valid before MLB home-field swaps landed)
 *   - creatorUserId: series.home_user_id — the higher seed / series creator.
 *     Used to map each team's reliever_history bucket once home/away can swap
 *     per the postseason schedule.
 */
export function initializeGame(homeLineupData, awayLineupData, homeUserId, awayUserId, seriesContext) {
    const homeTeam = buildTeam(homeLineupData, homeUserId);
    const awayTeam = buildTeam(awayLineupData, awayUserId);

    const logs = [];
    let startPhase = 'sp_roll'; // default: wait for SP roll button
    let spRollResult = null;

    const gameNumber = Number.isInteger(seriesContext?.gameNumber) ? seriesContext.gameNumber : 1;
    if (gameNumber > 1) {
        // Series game 2+: auto-select starters based on rotation
        const homeSpNum = rotationSpot(seriesContext.homeStarterOffset, gameNumber);
        const awaySpNum = rotationSpot(seriesContext.awayStarterOffset, gameNumber);
        selectStarter(homeTeam, homeSpNum);
        selectStarter(awayTeam, awaySpNum);
        logs.push(`Series Game ${gameNumber}`);
        logs.push(`Home: ${homeTeam.pitcher.name} (SP${homeSpNum})`);
        logs.push(`Away: ${awayTeam.pitcher.name} (SP${awaySpNum})`);
        logs.push('Play ball!');
        startPhase = 'pre_atbat';

        // Apply reliever fatigue. Pick each team's bucket by identifying who
        // is the creator (higher seed) — home/away swap per MLB schedule, so
        // we can't just key by side anymore.
        if (seriesContext.relieverHistory) {
            const rh = seriesContext.relieverHistory;
            const creatorHistory = rh.creator || rh.home || {};
            const opponentHistory = rh.opponent || rh.away || {};
            const creatorUserId = seriesContext.creatorUserId;
            const homeIsCreator = creatorUserId ? homeUserId === creatorUserId : true;
            applyRelieverFatigue(homeTeam, homeIsCreator ? creatorHistory : opponentHistory, gameNumber);
            applyRelieverFatigue(awayTeam, homeIsCreator ? opponentHistory : creatorHistory, gameNumber);
        }
    } else {
        // Game 1 or single game: wait for ROLL_STARTERS button
        logs.push('Roll for starting pitchers!');
    }

    const initialState = {
        inning: 1,
        halfInning: 'top',
        outs: 0,
        bases: { first: null, second: null, third: null },
        score: { home: 0, away: 0 },
        homeTeam,
        awayTeam,
        phase: startPhase,
        subPhaseStep: startPhase === 'pre_atbat' ? 'offense_first' : null,
        lastPitchRoll: 0,
        lastPitchTotal: 0,
        lastSwingRoll: 0,
        lastOutcome: null,
        usedPitcherChart: false,
        gameLog: logs,
        isOver: false,
        winnerId: null,
        fatiguePenalty: 0,
        controlModifier: 0,
        pendingDpResult: null,
        extraBaseEligible: null,
        pendingExtraBaseResult: null,
        iconPrompt: null,
        halfInningClean: true,
        icon20UsedThisInning: false,
        rpActiveInning: null,
        rpActivePitcherId: null,
        gbOptions: null,
        pendingSteal: null,
        pendingStealResult: null,
        // Steal limits: one attempt per pre-at-bat, and each runner may use
        // only one active steal per trip to the bases (S+ auto-steal counts).
        stealUsedThisPreAtBat: false,
        runnersAlreadyStole: [],
        outsBeforeSwing: 0,
        spRoll: spRollResult,
        lastRoll: null,
        lastRollType: null,
        rollSequence: 0,
        // Win/Loss/Save tracking
        wlTracker: {
            homeWP: null, awayWP: null,  // potential winning pitcher for each team
            homeLP: null, awayLP: null,  // potential losing pitcher for each team
        },
    };

    // For series game 2+ (which skips SP roll), pipe through the defense-
    // setup check so the home team can fix any OOP alignment before the
    // first pitch. Falls through to enterPreAtBat when already native.
    if (startPhase === 'pre_atbat') {
        return enterDefenseSetupOrPreAtBat(initialState);
    }
    return initialState;
}

/**
 * Handle ROLL_STARTERS action: roll d20 for starting pitchers.
 */
export function handleRollStarters(state) {
    if (state.phase !== 'sp_roll') return state;

    const spRoll = rollD20();
    const spNum = Math.min(4, Math.ceil(spRoll / 5));

    const homeTeam = { ...state.homeTeam };
    const awayTeam = { ...state.awayTeam };
    selectStarter(homeTeam, spNum);
    selectStarter(awayTeam, spNum);

    const logs = [
        ...state.gameLog,
        `Starting pitcher roll: d20(${spRoll}) = SP${spNum}`,
        `Home: ${homeTeam.pitcher.name}`,
        `Away: ${awayTeam.pitcher.name}`,
        'Play ball!',
    ];

    const postRollState = {
        ...state,
        homeTeam,
        awayTeam,
        gameLog: logs,
        spRoll: spRoll,
        lastRoll: spRoll,
        lastRollType: 'sp',
    };

    // Game 1: home defense takes the field first — route through the
    // defense-setup check so OOP alignment can be fixed before play.
    return enterDefenseSetupOrPreAtBat(postRollState);
}

/**
 * Rotation spot (1-4) for a series game after the first: the spot game 1's
 * roll picked, moved on one per game. A missing offset counts as SP1 so the
 * result is always a rotation spot.
 */
function rotationSpot(game1Spot, gameNumber) {
    const start = Number.isInteger(game1Spot) ? game1Spot : 1;
    return ((start + gameNumber - 2) % 4) + 1;
}

/**
 * Select the Nth starter (1-4) as the active pitcher.
 * Remaining starters stay in bullpen (but can't be used as relievers).
 */
function selectStarter(team, spNum) {
    // Find all starters sorted by their slot number
    const starters = [];
    const nonStarters = [];
    for (const p of [team.pitcher, ...team.bullpen]) {
        if (p.assignedPosition?.startsWith('Starter')) {
            starters.push(p);
        } else {
            nonStarters.push(p);
        }
    }

    // Sort starters by their number (Starter-1, Starter-2, etc.)
    starters.sort((a, b) => {
        const numA = parseInt(a.assignedPosition?.split('-')[1] || '1');
        const numB = parseInt(b.assignedPosition?.split('-')[1] || '1');
        return numA - numB;
    });

    // Pick the selected starter (1-indexed, clamped to available)
    const idx = Math.min(spNum - 1, starters.length - 1);
    const selected = starters[idx] || team.pitcher;

    // Set as active pitcher
    team.pitcher = selected;

    // All other pitchers (starters + relievers/closers) go to bullpen
    team.bullpen = [...starters.filter(s => s !== selected), ...nonStarters];

    // Re-init pitcher stats
    team.pitcherStats[selected.cardId] = team.pitcherStats[selected.cardId] || { ip: 0, h: 0, r: 0, bb: 0, ibb: 0, so: 0, hr: 0, bf: 0 };

    // Phase 1: keep fieldingAt + roster in sync after starter selection
    team.fieldingAt = buildFieldingAt(team);
    team.roster = buildRoster(team);
}

/**
 * Apply reliever fatigue for series games.
 * Stacking penalty: -1 effective IP per consecutive prior game pitched.
 * A single game of rest fully resets — count stops at the first prior
 * game the reliever didn't appear in. Starters are exempt.
 */
function applyRelieverFatigue(team, history, currentGameNum) {
    if (!history) return;
    for (const p of team.bullpen) {
        if (p.role === 'Starter') continue;
        const gamesPlayed = Array.isArray(history[p.cardId]) ? history[p.cardId] : [];
        let consecutive = 0;
        for (let g = currentGameNum - 1; g >= 1; g--) {
            if (gamesPlayed.includes(g)) consecutive++;
            else break; // any rest game wipes the streak
        }
        if (consecutive > 0) {
            p.ipPenalty = consecutive;
        }
    }
}

const LINEUP_SLOTS = ['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH'];

/**
 * Roster slots that carry a card. In lineup mode the data is whatever the
 * client sent, so anything that is not a slot with a card object is dropped
 * here rather than tripping the code that reads it.
 */
function usableSlots(data) {
    const slots = Array.isArray(data?.slots) ? data.slots : [];
    return slots
        .filter(s => s && typeof s === 'object' && s.card && typeof s.card === 'object' && (s.card.id || s.card.name))
        .map(s => (typeof s.assignedPosition === 'string' ? s : { ...s, assignedPosition: '' }));
}

/**
 * The lineup hitters in batting order. battingOrder 1-9 is a hitter's spot.
 * A hitter saved without a usable one takes a spot nobody claimed: the team
 * builder leaves battingOrder empty on a card dropped onto a filled slot, and
 * the spot left open is the one the replaced card batted in. He must not be
 * left out of the game.
 */
function inBattingOrder(lineupSlots) {
    const spots = new Array(9).fill(null);
    const unplaced = [];
    for (const s of lineupSlots) {
        const i = s.battingOrder - 1;
        if (Number.isInteger(i) && i >= 0 && i < 9 && !spots[i]) spots[i] = s;
        else unplaced.push(s);
    }
    const orderOf = (s) => (typeof s.battingOrder === 'number' && !Number.isNaN(s.battingOrder) ? s.battingOrder : Infinity);
    unplaced.sort((a, b) => (orderOf(a) === orderOf(b) ? 0 : orderOf(a) < orderOf(b) ? -1 : 1));
    for (let i = 0; i < spots.length && unplaced.length > 0; i++) {
        if (!spots[i]) spots[i] = unplaced.shift();
    }
    return spots.filter(Boolean);
}

function buildTeam(data, userId) {
    const slots = usableSlots(data);

    const batters = inBattingOrder(slots.filter(s => s.card.type === 'hitter' && s.assignedPosition !== 'bench'))
        .map(s => toPlayer(s));

    // Initially pick Starter-1 (will be overridden by selectStarter)
    const starterSlot = slots.find(s => s.card.type === 'pitcher' && s.assignedPosition === 'Starter-1')
        || slots.find(s => s.card.type === 'pitcher' && s.assignedPosition?.startsWith('Starter'))
        || slots.find(s => s.card.type === 'pitcher');

    const pitcher = starterSlot ? toPlayer(starterSlot) : {
        cardId: 'default', name: 'Pitcher', onBase: 0, speed: 8,
        chart: { PU: '1', SO: '2-7', GB: '8-12', FB: '13-16', W: '17-18', S: '19-20' },
        icons: [], imagePath: '', type: 'pitcher', control: 4, ip: 7,
        assignedPosition: 'Starter-1', fielding: 0, arm: 0, isBackup: false,
    };

    const bullpen = slots
        .filter(s => s.card.type === 'pitcher' && s !== starterSlot)
        .map(s => toPlayer(s));

    const bench = slots
        .filter(s => s.assignedPosition === 'bench' && s.card.type === 'hitter')
        .map(s => toPlayer(s));

    // A lineup is always nine distinct players covering the nine slots: the
    // batting order wraps at 9 and a base holds a card id. A short lineup is
    // filled with placeholders, never with a second copy of a real player.
    const openSlots = LINEUP_SLOTS.filter(slot => !batters.some(b => b.assignedPosition === slot));
    while (batters.length < 9) {
        const n = batters.length + 1;
        batters.push({
            cardId: `empty-${n}`, name: 'Empty', onBase: 8, speed: 10,
            chart: { SO: '1-10', GB: '11-15', FB: '16-18', W: '19', S: '20' },
            icons: [], imagePath: '', type: 'hitter', positions: [],
            assignedPosition: openSlots.shift() || 'DH', fielding: 0, arm: 0, isBackup: false,
        });
    }

    const lineup = batters;
    const { totalInfieldFielding, totalOutfieldFielding, catcherArm } = computeFieldingTotals(lineup);

    // Initialize per-player stats
    const batterStats = {};
    for (const b of lineup) {
        batterStats[b.cardId] = { ab: 0, h: 0, r: 0, rbi: 0, bb: 0, ibb: 0, so: 0, hr: 0, sb: 0, cs: 0 };
    }
    const pitcherStats = {};
    pitcherStats[pitcher.cardId] = { ip: 0, h: 0, r: 0, bb: 0, ibb: 0, so: 0, hr: 0, bf: 0 };
    for (const p of bullpen) {
        pitcherStats[p.cardId] = { ip: 0, h: 0, r: 0, bb: 0, ibb: 0, so: 0, hr: 0, bf: 0 };
    }

    const team = {
        userId, lineup, pitcher, bullpen, bench,
        currentBatterIndex: 0, runsPerInning: [0], hits: 0,
        usedPlayers: [], iconUsage: {},
        inningsPitched: 0, pitcherEntryInning: 1,
        totalInfieldFielding, totalOutfieldFielding, catcherArm,
        batterStats, pitcherStats,
        // Archive of players who've been substituted out — preserves their
        // full PlayerSlot data so the box score can still display their stats
        // and tooltip after they've left the active lineup/bullpen.
        archivedPlayers: {},
    };
    // Phase 1 (substitution refactor): defensive alignment + roster lookup
    // derived from the lineup. Will be kept in sync after substitutions and
    // become primary state in later phases.
    team.fieldingAt = buildFieldingAt(team);
    team.roster = buildRoster(team);
    return team;
}

function toPlayer(slot) {
    const c = slot.card;
    const assignedPos = slot.assignedPosition || '';
    // The engine walks these three on every play; a card that arrives with
    // the wrong shape gets an empty one instead of throwing mid-game.
    const positions = Array.isArray(c.positions) ? c.positions.filter(p => p && typeof p === 'object') : [];
    const icons = Array.isArray(c.icons) ? c.icons : [];
    const chart = c.chart && typeof c.chart === 'object' ? c.chart : {};
    const rawFielding = getFieldingFromSlot(positions, assignedPos);
    const normalizedPos = assignedPos.replace(/-\d+$/, '');
    const isCatcher = normalizedPos === 'C';
    return {
        cardId: c.id || c.name, name: c.name, onBase: c.onBase || 0, speed: c.speed || 8,
        chart, icons, imagePath: c.imagePath || '',
        type: c.type, control: c.control, ip: c.ip, role: c.role,
        assignedPosition: assignedPos,
        fielding: isCatcher ? 0 : rawFielding,
        arm: isCatcher ? rawFielding : 0,
        positions,
        isBackup: !!slot.isBackup,
        // Card metadata for tooltip display
        cardNumber: c.cardNum || c['#'] || c.cardNumber,
        edition: c.edition || c.Ed,
        team: c.team || c.Team,
        points: c.points || c.Points,
        year: c.year || c['Yr.'],
        hand: c.hand || c.H,
        expansion: c.expansion,
    };
}
