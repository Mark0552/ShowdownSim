/**
 * MLB Showdown Simulator - Tests
 *
 * Run: npm test
 */

const assert = require('assert');
const os = require('os');
const seedrandom = require('seedrandom');
const config = require('./config');
const {
    parseRange, rollInRange, determineOutcome, applyHitterIcons, validateData,
    precomputeRanges, initializePitcher, createHitterStats, simulateAtBat,
    updateHitterStats, updatePitcherStats, calculateFinalStats, calculatePitcherFinalStats,
    calculatePercentiles, groupPitchersByRole, simulateBothModes,
    parseArgs, loadCards, absoluteImageUrl
} = require('./sim');

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  PASS: ${name}`);
    } catch (e) {
        failed++;
        console.log(`  FAIL: ${name}`);
        console.log(`        ${e.message}`);
    }
}

// ============================================================================
// parseRange
// ============================================================================

console.log('\nparseRange:');

test('parses hyphenated range "1-3"', () => {
    const r = parseRange('1-3');
    assert.deepStrictEqual(r, { low: 1, high: 3 });
});

test('parses single number "6"', () => {
    const r = parseRange('6');
    assert.deepStrictEqual(r, { low: 6, high: 6 });
});

test('parses plus format "22+"', () => {
    const r = parseRange('22+');
    assert.deepStrictEqual(r, { low: 22, high: 20 });
});

test('returns null for null/undefined', () => {
    assert.strictEqual(parseRange(null), null);
    assert.strictEqual(parseRange(undefined), null);
});

test('parses wide range "2-9"', () => {
    const r = parseRange('2-9');
    assert.deepStrictEqual(r, { low: 2, high: 9 });
});

// ============================================================================
// rollInRange
// ============================================================================

console.log('\nrollInRange:');

test('returns true when roll is within range', () => {
    assert.strictEqual(rollInRange(5, { low: 3, high: 7 }), true);
});

test('returns true on range boundaries', () => {
    assert.strictEqual(rollInRange(3, { low: 3, high: 7 }), true);
    assert.strictEqual(rollInRange(7, { low: 3, high: 7 }), true);
});

test('returns false when roll is outside range', () => {
    assert.strictEqual(rollInRange(2, { low: 3, high: 7 }), false);
    assert.strictEqual(rollInRange(8, { low: 3, high: 7 }), false);
});

test('returns falsy for null range', () => {
    assert.ok(!rollInRange(5, null));
});

test('works with single-number range', () => {
    assert.strictEqual(rollInRange(6, { low: 6, high: 6 }), true);
    assert.strictEqual(rollInRange(5, { low: 6, high: 6 }), false);
});

// ============================================================================
// determineOutcome
// ============================================================================

console.log('\ndetermineOutcome:');

const mockHitter = {
    Name: 'Test Hitter',
    ranges: {
        SO: { low: 1, high: 3 },
        GB: { low: 4, high: 5 },
        FB: { low: 6, high: 6 },
        W: { low: 7, high: 8 },
        S: { low: 9, high: 14 },
        SPlus: { low: 15, high: 17 },
        DB: { low: 18, high: 19 },
        TR: { low: 20, high: 20 },
        HR: { low: 21, high: 20 }
    }
};

const mockPitcher = {
    Name: 'Test Pitcher',
    ranges: {
        PU: { low: 1, high: 1 },
        SO: { low: 2, high: 8 },
        GB: { low: 9, high: 12 },
        FB: { low: 13, high: 16 },
        W: { low: 17, high: 18 },
        S: { low: 19, high: 20 },
        DB: null,
        HR: null
    }
};

test('hitter chart: strikeout on roll 1', () => {
    assert.strictEqual(determineOutcome(mockHitter, 1, true), 'strikeout');
});

test('hitter chart: walk on roll 7', () => {
    assert.strictEqual(determineOutcome(mockHitter, 7, true), 'walk');
});

test('hitter chart: single on roll 10', () => {
    assert.strictEqual(determineOutcome(mockHitter, 10, true), 'single');
});

test('hitter chart: singleplus on roll 16', () => {
    assert.strictEqual(determineOutcome(mockHitter, 16, true), 'singleplus');
});

test('hitter chart: double on roll 18', () => {
    assert.strictEqual(determineOutcome(mockHitter, 18, true), 'double');
});

test('hitter chart: triple on roll 20', () => {
    assert.strictEqual(determineOutcome(mockHitter, 20, true), 'triple');
});

test('pitcher chart: popup on roll 1', () => {
    assert.strictEqual(determineOutcome(mockPitcher, 1, false), 'popup');
});

test('pitcher chart: strikeout on roll 5', () => {
    assert.strictEqual(determineOutcome(mockPitcher, 5, false), 'strikeout');
});

test('pitcher chart: single on roll 19', () => {
    assert.strictEqual(determineOutcome(mockPitcher, 19, false), 'single');
});

// ============================================================================
// applyHitterIcons
// ============================================================================

console.log('\napplyHitterIcons:');

test('V icon triggers reroll on strikeout (returns null)', () => {
    const stats = {
        hasV: true, hasS: false, hasHR: false,
        gameVuses: 0, gameSused: false, gameHRused: false,
        Vused: 0, iconImpact: { V: { outsAvoided: 0 }, S: { doublesFromSingles: 0, tbGained: 0 }, HR: { hrsFromDoubles: 0, hrsFromTriples: 0, tbGained: 0 } }
    };
    const result = applyHitterIcons('strikeout', stats, true);
    assert.strictEqual(result, null);
    assert.strictEqual(stats.gameVuses, 1);
    assert.strictEqual(stats.Vused, 1);
});

test('V icon does NOT trigger on pitcher chart', () => {
    const stats = {
        hasV: true, hasS: false, hasHR: false,
        gameVuses: 0, gameSused: false, gameHRused: false,
        Vused: 0, iconImpact: { V: { outsAvoided: 0 }, S: { doublesFromSingles: 0, tbGained: 0 }, HR: { hrsFromDoubles: 0, hrsFromTriples: 0, tbGained: 0 } }
    };
    const result = applyHitterIcons('strikeout', stats, false);
    assert.strictEqual(result, 'strikeout');
});

test('V icon limited to 2 per game', () => {
    const stats = {
        hasV: true, hasS: false, hasHR: false,
        gameVuses: 2, gameSused: false, gameHRused: false,
        Vused: 2, iconImpact: { V: { outsAvoided: 2 }, S: { doublesFromSingles: 0, tbGained: 0 }, HR: { hrsFromDoubles: 0, hrsFromTriples: 0, tbGained: 0 } }
    };
    const result = applyHitterIcons('groundball', stats, true);
    assert.strictEqual(result, 'groundball');
});

test('HR icon upgrades double to homeRun', () => {
    const stats = {
        hasV: false, hasS: false, hasHR: true,
        gameVuses: 0, gameSused: false, gameHRused: false,
        HRused: 0, iconImpact: { V: { outsAvoided: 0 }, S: { doublesFromSingles: 0, tbGained: 0 }, HR: { hrsFromDoubles: 0, hrsFromTriples: 0, tbGained: 0 } }
    };
    const result = applyHitterIcons('double', stats, true);
    assert.strictEqual(result, 'homeRun');
    assert.strictEqual(stats.gameHRused, true);
});

test('HR icon upgrades triple to homeRun', () => {
    const stats = {
        hasV: false, hasS: false, hasHR: true,
        gameVuses: 0, gameSused: false, gameHRused: false,
        HRused: 0, iconImpact: { V: { outsAvoided: 0 }, S: { doublesFromSingles: 0, tbGained: 0 }, HR: { hrsFromDoubles: 0, hrsFromTriples: 0, tbGained: 0 } }
    };
    const result = applyHitterIcons('triple', stats, true);
    assert.strictEqual(result, 'homeRun');
});

test('HR icon only fires once per game', () => {
    const stats = {
        hasV: false, hasS: false, hasHR: true,
        gameVuses: 0, gameSused: false, gameHRused: true,
        HRused: 1, iconImpact: { V: { outsAvoided: 0 }, S: { doublesFromSingles: 0, tbGained: 0 }, HR: { hrsFromDoubles: 1, hrsFromTriples: 0, tbGained: 2 } }
    };
    const result = applyHitterIcons('double', stats, true);
    assert.strictEqual(result, 'double');
});

test('S icon upgrades single to double', () => {
    const stats = {
        hasV: false, hasS: true, hasHR: false,
        gameVuses: 0, gameSused: false, gameHRused: false,
        Sused: 0, iconImpact: { V: { outsAvoided: 0 }, S: { doublesFromSingles: 0, tbGained: 0 }, HR: { hrsFromDoubles: 0, hrsFromTriples: 0, tbGained: 0 } }
    };
    const result = applyHitterIcons('single', stats, true);
    assert.strictEqual(result, 'double');
    assert.strictEqual(stats.gameSused, true);
});

test('S icon upgrades singleplus to double', () => {
    const stats = {
        hasV: false, hasS: true, hasHR: false,
        gameVuses: 0, gameSused: false, gameHRused: false,
        Sused: 0, iconImpact: { V: { outsAvoided: 0 }, S: { doublesFromSingles: 0, tbGained: 0 }, HR: { hrsFromDoubles: 0, hrsFromTriples: 0, tbGained: 0 } }
    };
    const result = applyHitterIcons('singleplus', stats, true);
    assert.strictEqual(result, 'double');
});

test('no icon effect on walk', () => {
    const stats = {
        hasV: true, hasS: true, hasHR: true,
        gameVuses: 0, gameSused: false, gameHRused: false,
        Vused: 0, Sused: 0, HRused: 0,
        iconImpact: { V: { outsAvoided: 0 }, S: { doublesFromSingles: 0, tbGained: 0 }, HR: { hrsFromDoubles: 0, hrsFromTriples: 0, tbGained: 0 } }
    };
    const result = applyHitterIcons('walk', stats, true);
    assert.strictEqual(result, 'walk');
});

// ============================================================================
// validateData
// ============================================================================

console.log('\nvalidateData:');

test('valid data produces no errors', () => {
    const hitters = [{
        Name: 'Test', Team: 'Test', Points: 100, onBase: 10, Speed: 15, Position: 'SS',
        SO: '1-3', GB: '4-5', FB: '6', W: '7-8', S: '9-14', DB: '15', HR: '16+'
    }];
    const pitchers = [{
        Name: 'Test', Team: 'Test', Points: 100, Control: 5, Position: 'Starter',
        SO: '1-5', GB: '6-10', FB: '11-15', W: '16', S: '17-18', HR: '19+'
    }];
    const errors = validateData(hitters, pitchers);
    assert.strictEqual(errors.length, 0);
});

test('missing required field is caught', () => {
    const hitters = [{ Name: 'Test', Team: 'Test', Points: 100, Speed: 15, Position: 'SS', SO: '1-3' }];
    const errors = validateData(hitters, []);
    assert.ok(errors.some(e => e.includes('onBase')));
});

test('invalid range format is caught', () => {
    const hitters = [{
        Name: 'Test', Team: 'Test', Points: 100, onBase: 10, Speed: 15, Position: 'SS',
        SO: 'abc', GB: '4-5'
    }];
    const errors = validateData(hitters, []);
    assert.ok(errors.some(e => e.includes('invalid range')));
});

// ============================================================================
// simulateAtBat against real cards
// ============================================================================

const HITTERS = require('./hitters.json');
const PITCHERS = require('./pitchers.json');

/** One real card by name, year and card number, with chart ranges precomputed on a copy. */
function realCard(cards, fields, name, year, num) {
    const raw = cards.find(c => c.Name === name && c['Yr.'] === year && c['#'] === num);
    if (!raw) throw new Error(`card not found: ${name} ${year} #${num}`);
    const card = { ...raw };
    precomputeRanges([card], fields);
    return card;
}
const realHitter = (name, year, num) =>
    realCard(HITTERS, ['SO', 'GB', 'FB', 'W', 'S', 'SPlus', 'DB', 'TR', 'HR'], name, year, num);
const realPitcher = (name, year, num) =>
    realCard(PITCHERS, ['PU', 'SO', 'GB', 'FB', 'W', 'S', 'DB', 'HR'], name, year, num);

/** Seeded d20. */
function seededDie(seed) {
    const rng = seedrandom(seed);
    return () => Math.floor(rng() * 20) + 1;
}

/** A d20 that returns exactly these values, and fails the test if asked for more. */
function scriptedDie(...rolls) {
    const queue = [...rolls];
    return () => {
        if (queue.length === 0) throw new Error('scripted die exhausted');
        return queue.shift();
    };
}

/** Simulate one hitter against one pitcher the way runSingleSim does. */
function runMatchup(hitter, pitcher, { atBats, seed, iconsEnabled = true }) {
    const rollDie = seededDie(seed);
    const rollReroll = seededDie(`${seed}/reroll`);
    const stats = createHitterStats(hitter);
    const pitcherState = initializePitcher(pitcher);
    const outcomes = [];
    for (let i = 0; i < atBats; i++) {
        const outcome = simulateAtBat(hitter, pitcherState, stats, rollDie, iconsEnabled, rollReroll);
        updateHitterStats(stats, outcome);
        updatePitcherStats(pitcherState, outcome, config.WEIGHTS);
        outcomes.push(outcome);
    }
    return { stats, pitcher: pitcherState, outcomes };
}

console.log('\nsimulateAtBat (seeded, real cards):');

test('same seed reproduces the same outcomes, a different seed does not', () => {
    const hitter = realHitter('Albert Pujols', "'05", 311);
    const pitcher = realPitcher('Roy Halladay', "'04", 341);
    const a = runMatchup(hitter, pitcher, { atBats: 2000, seed: 'test-seed' });
    const b = runMatchup(hitter, pitcher, { atBats: 2000, seed: 'test-seed' });
    const c = runMatchup(hitter, pitcher, { atBats: 2000, seed: 'other-seed' });
    assert.deepStrictEqual(a.outcomes, b.outcomes);
    assert.notDeepStrictEqual(a.outcomes, c.outcomes);
});

test('hitter and pitcher tallies agree for a matchup', () => {
    const hitter = realHitter('Albert Pujols', "'05", 311);
    const pitcher = realPitcher('Roy Halladay', "'04", 341);
    const { stats, pitcher: p } = runMatchup(hitter, pitcher, { atBats: 5000, seed: 'tally' });
    const pitcherHits = p.singles + p.singlepluses + p.doubles + p.triples + p.homeruns;
    const hitterOuts = stats.strikeouts + stats.groundballs + stats.flyballs + stats.popups;
    assert.strictEqual(stats.atBats, 5000);
    assert.strictEqual(p.battersFaced, 5000);
    assert.strictEqual(stats.hits, pitcherHits);
    assert.strictEqual(stats.walks, p.walks);
    assert.strictEqual(stats.strikeouts, p.strikeouts);
    assert.strictEqual(hitterOuts, p.outs);
    assert.strictEqual(stats.hits + stats.walks + hitterOuts, 5000);
});

test('icons off never spends an icon', () => {
    const hitter = realHitter('Albert Pujols', "'05", 311);
    const pitcher = realPitcher('Roy Halladay', "'04", 341);
    const { stats, pitcher: p } = runMatchup(hitter, pitcher, { atBats: 2000, seed: 'no-icons', iconsEnabled: false });
    assert.strictEqual(stats.Vused + stats.Sused + stats.HRused, 0);
    assert.strictEqual(p.kused + p.twentyUsed + p.RPused, 0);
});

test('a pitcher allows exactly the OPS the hitter put up against him', () => {
    // Eckstein's chart has a Single+, which both sides have to score as two bases.
    const hitter = realHitter('David Eckstein', "'04", 2);
    const pitcher = realPitcher('C. C. Sabathia', "'04", 109);
    const { stats, pitcher: p } = runMatchup(hitter, pitcher, { atBats: 5000, seed: 'total-bases' });
    assert.ok(stats.singleplus > 0);
    const hitterFinal = calculateFinalStats(stats, config.WEIGHTS);
    calculatePitcherFinalStats([p], config.WEIGHTS);
    assert.ok(Math.abs(p.oppAvg - hitterFinal.battingAverage) < 1e-12);
    assert.ok(Math.abs(p.oppOps - hitterFinal.ops) < 1e-12);
});

console.log('\nK icon against the HR icon:');

// Pujols: OB 13, HR + S icons, DB on 17-18, HR on 19+. Pedro: Control 5, K only.
test('K cannot cancel a home run the HR icon made out of a double', () => {
    const hitter = realHitter('Albert Pujols', "'05", 311);
    const stats = createHitterStats(hitter);
    const pitcher = initializePitcher(realPitcher('Pedro Martinez', "'04", 50));
    // Pitch 1 + 5 stays at or under OB 13, so the swing 17 reads the hitter's chart: a double.
    const outcome = simulateAtBat(hitter, pitcher, stats, scriptedDie(1, 17), true);
    assert.strictEqual(outcome, 'homeRun');
    assert.strictEqual(stats.HRused, 1);
    assert.strictEqual(pitcher.kused, 0);
});

test('K turns a rolled home run into a strikeout and the HR icon stays unspent', () => {
    const hitter = realHitter('Albert Pujols', "'05", 311);
    const stats = createHitterStats(hitter);
    const pitcher = initializePitcher(realPitcher('Pedro Martinez', "'04", 50));
    const outcome = simulateAtBat(hitter, pitcher, stats, scriptedDie(1, 19), true);
    assert.strictEqual(outcome, 'strikeout');
    assert.strictEqual(pitcher.kused, 1);
    assert.strictEqual(pitcher.iconImpact.K.hrsBlocked, 1);
    assert.strictEqual(stats.HRused, 0);
});

console.log('\nV icon:');

// Cepeda: OB 12, V only. SO 1-2, GB 3-4, FB 5-6, W 7-10, S 11-17, DB 18, HR 19+.
// Sabathia: Control 3, no icons.
/** One Cepeda at-bat on the given dice: pitch die, swing die, then any reroll dice. */
function cepedaAtBat(...rolls) {
    const hitter = realHitter('Orlando Cepeda', "'04", 122);
    const stats = createHitterStats(hitter);
    const pitcher = initializePitcher(realPitcher('C. C. Sabathia', "'04", 109));
    const outcome = simulateAtBat(hitter, pitcher, stats, scriptedDie(...rolls), true);
    return { outcome, stats };
}

test('a V reroll swings a new die and can turn the out into a hit', () => {
    // Pitch 1 + 3 keeps the hitter's chart; 1 is a strikeout, the reroll 12 a single.
    const { outcome, stats } = cepedaAtBat(1, 1, 12);
    assert.strictEqual(outcome, 'single');
    assert.strictEqual(stats.Vused, 1);
    assert.strictEqual(stats.iconImpact.V.outsAvoided, 1);
    assert.deepStrictEqual(stats.iconImpact.V.gained, { single: 1 });
});

test('a second out can be rerolled again with the second V use', () => {
    const { outcome, stats } = cepedaAtBat(1, 1, 3, 18);
    assert.strictEqual(outcome, 'double');
    assert.strictEqual(stats.Vused, 2);
    assert.strictEqual(stats.iconImpact.V.outsAvoided, 1);
});

test('two failed V rerolls spend both uses and avoid nothing', () => {
    const { outcome, stats } = cepedaAtBat(1, 1, 3, 5);
    assert.strictEqual(outcome, 'flyball');
    assert.strictEqual(stats.Vused, 2);
    assert.strictEqual(stats.iconImpact.V.outsAvoided, 0);
});

test('icons on beats icons off by exactly the outs V avoided', () => {
    const hitter = realHitter('Orlando Cepeda', "'04", 122);
    const pitcher = realPitcher('C. C. Sabathia', "'04", 109);
    const on = runMatchup(hitter, pitcher, { atBats: 20000, seed: 'v-icon', iconsEnabled: true });
    const off = runMatchup(hitter, pitcher, { atBats: 20000, seed: 'v-icon', iconsEnabled: false });
    const avoided = on.stats.iconImpact.V.outsAvoided;
    assert.ok(avoided > 0);
    assert.ok(on.stats.Vused > avoided);
    // V is the only icon in this matchup and both runs share their pitch and
    // swing rolls, so every difference is a reroll that reached base.
    assert.strictEqual(off.pitcher.outs - on.pitcher.outs, avoided);

    const onFinal = calculateFinalStats(on.stats, config.WEIGHTS);
    const offFinal = calculateFinalStats(off.stats, config.WEIGHTS);
    assert.strictEqual(onFinal.vIconOutsAvoided, avoided);
    assert.ok(Math.abs(onFinal.vIconObpImpact - (onFinal.onBasePercentage - offFinal.onBasePercentage)) < 1e-12);
    assert.ok(Math.abs(onFinal.totalIconWobaImpact - (onFinal.woba - offFinal.woba)) < 1e-12);
});

console.log('\nPitcher icon limits:');

/**
 * Pitch to a three-man lineup in turn, the way a pitcher meets hitter after
 * hitter in a full run, and tally how often `counter` rises in each period of
 * `outsPerPeriod` outs (3 = an inning, 27 = a game).
 */
function usesPerPeriod(pitcherCard, outsPerPeriod, counter) {
    const lineup = [
        realHitter('Albert Pujols', "'04", 314),
        realHitter('Orlando Cepeda', "'04", 122),
        realHitter('David Eckstein', "'04", 2),
    ];
    const pitcher = initializePitcher(pitcherCard);
    const rollDie = seededDie('limits');
    const stats = lineup.map(createHitterStats);
    const uses = new Map();
    const started = new Set();
    for (let i = 0; i < 30000; i++) {
        const h = i % lineup.length;
        const period = Math.floor(pitcher.outs / outsPerPeriod);
        started.add(period);
        const before = counter(pitcher);
        const outcome = simulateAtBat(lineup[h], pitcher, stats[h], rollDie, true);
        updatePitcherStats(pitcher, outcome, config.WEIGHTS);
        const spent = counter(pitcher) - before;
        if (spent > 0) uses.set(period, (uses.get(period) || 0) + spent);
    }
    return { uses: [...uses.values()], periods: started.size };
}

test('the 20 icon is spent exactly once in every inning', () => {
    const { uses, periods } = usesPerPeriod(realPitcher('Russ Ortiz', "'04", 31), 3, p => p.twentyUsed);
    assert.strictEqual(uses.length, periods);
    assert.strictEqual(Math.max(...uses), 1);
});

test('the K icon blocks at most one home run per 27 outs', () => {
    const { uses, periods } = usesPerPeriod(realPitcher('Pedro Martinez', "'04", 50), 27, p => p.kused);
    assert.strictEqual(Math.max(...uses), 1);
    // This lineup homers often enough off its own charts that a working
    // K icon is spent in most games.
    assert.ok(uses.length > periods * 0.5);
});

test('the RP icon is counted once per game', () => {
    const { uses, periods } = usesPerPeriod(realPitcher('Keith Foulke', "'04", 242), 27, p => p.RPused);
    assert.strictEqual(uses.length, periods);
    assert.strictEqual(Math.max(...uses), 1);
});

test('the RP bonus applies in the first inning of a game and not after it', () => {
    const foulke = realPitcher('Keith Foulke', "'04", 242);  // Control 6, PU on 1-3
    const eckstein = realHitter('David Eckstein', "'04", 2); // OB 9, GB on 2-4, no icons
    // Pitch 3 + 6 = 9 loses to OB 9 without the +3 and wins with it.
    const first = initializePitcher(foulke);
    assert.strictEqual(simulateAtBat(eckstein, first, createHitterStats(eckstein), scriptedDie(3, 3), true), 'popup');
    const second = initializePitcher(foulke);
    second.outs = 3;
    assert.strictEqual(simulateAtBat(eckstein, second, createHitterStats(eckstein), scriptedDie(3, 3), true), 'groundball');
});

// ============================================================================
// Full runs
// ============================================================================

/** Run fn with the simulator's progress output switched off. */
function quietly(fn) {
    const log = console.log;
    const write = process.stdout.write;
    console.log = () => {};
    process.stdout.write = () => true;
    try {
        return fn();
    } finally {
        console.log = log;
        process.stdout.write = write;
    }
}

console.log('\nFull runs:');

test('icons-on and icons-off runs share one seed even when none is given', () => {
    // No card here has an icon, so the two runs can only differ through their dice.
    const hitters = [realHitter('David Eckstein', "'04", 2), realHitter('Barry Larkin', "'04", 1)];
    const pitchers = [realPitcher('C. C. Sabathia', "'04", 109), realPitcher('Barry Zito', "'04", 2)];
    const run = quietly(() => simulateBothModes(hitters, pitchers, { ...config, SEED: null, AT_BATS_PER_MATCHUP: 500 }));
    assert.ok(run.seed);
    assert.deepStrictEqual(run.iconsOn.hittersResults, run.iconsOff.hittersResults);
    assert.deepStrictEqual(run.iconsOn.pitchersResults, run.iconsOff.pitchersResults);
});

test('the reported seed reproduces the run', () => {
    const hitters = [realHitter('Albert Pujols', "'05", 311), realHitter('Orlando Cepeda', "'04", 122)];
    const pitchers = [realPitcher('Roy Halladay', "'04", 341), realPitcher('Pedro Martinez', "'04", 50)];
    const options = { ...config, AT_BATS_PER_MATCHUP: 300 };
    const first = quietly(() => simulateBothModes(hitters, pitchers, { ...options, SEED: null }));
    const again = quietly(() => simulateBothModes(hitters, pitchers, { ...options, SEED: first.seed }));
    assert.deepStrictEqual(again.iconsOn.hittersResults, first.iconsOn.hittersResults);
    assert.deepStrictEqual(again.iconsOff.hittersResults, first.iconsOff.hittersResults);
});

// ============================================================================
// Report grouping
// ============================================================================

console.log('\nReport grouping:');

test('percentiles give 100 to the highest value by default', () => {
    const hitters = [{ ops: 0.700 }, { ops: 0.900 }, { ops: 0.800 }];
    calculatePercentiles(hitters, ['ops']);
    assert.deepStrictEqual(hitters.map(h => h.opsPercentile), [0, 100, 50]);
});

test('WHIP percentiles give 100 to the lowest WHIP', () => {
    const pitchers = [{ whip: 1.50, mWHIP: 1.10 }, { whip: 1.00, mWHIP: 1.40 }, { whip: 1.20, mWHIP: 1.25 }];
    calculatePercentiles(pitchers, ['whip', 'mWHIP'], true);
    assert.deepStrictEqual(pitchers.map(p => p.whipPercentile), [0, 100, 50]);
    assert.deepStrictEqual(pitchers.map(p => p.mWHIPPercentile), [100, 0, 50]);
});

test('every real pitcher lands in a role group, including "Closer+0"', () => {
    const groups = groupPitchersByRole(PITCHERS);
    assert.strictEqual(groups['Starters'].length + groups['Relievers+Closers'].length, PITCHERS.length);
    const suffixed = PITCHERS.find(p => p.Position === 'Closer+0');
    assert.ok(suffixed, 'expected the catalog to still contain the "Closer+0" row');
    assert.ok(groups['Relievers+Closers'].includes(suffixed));
});

// ============================================================================
// Command line and file locations
// ============================================================================

console.log('\nCommand line and file locations:');

const cli = (...args) => parseArgs(['node', 'sim.js', ...args]);

test('parseArgs applies the defaults and reads each option', () => {
    assert.strictEqual(cli().OUTPUT, config.OUTPUT);
    const parsed = cli('--at-bats', '25', '--seed', 'abc', '--output', 'out.html');
    assert.strictEqual(parsed.AT_BATS_PER_MATCHUP, 25);
    assert.strictEqual(parsed.SEED, 'abc');
    assert.strictEqual(parsed.OUTPUT, 'out.html');
    assert.strictEqual(cli('--output', 'results.xlsx').FORMAT, 'xlsx');
});

test('parseArgs rejects an option with no value', () => {
    assert.throws(() => cli('--output'), /--output requires a value/);
    assert.throws(() => cli('--seed'), /--seed requires a value/);
    assert.throws(() => cli('--output', '--seed', 'x'), /--output requires a value/);
});

test('parseArgs rejects bad values and unknown options', () => {
    assert.throws(() => cli('--at-bats', 'many'), /positive integer/);
    assert.throws(() => cli('--format', 'pdf'), /"html" or "xlsx"/);
    assert.throws(() => cli('--nope'), /Unknown option: --nope/);
});

test('card data loads from any working directory', () => {
    const cwd = process.cwd();
    process.chdir(os.tmpdir());
    try {
        const cards = loadCards();
        assert.strictEqual(cards.hitters.length, HITTERS.length);
        assert.strictEqual(cards.pitchers.length, PITCHERS.length);
    } finally {
        process.chdir(cwd);
    }
});

test('card image paths become absolute URLs with forward slashes', () => {
    assert.strictEqual(
        absoluteImageUrl('cards\\2004-Base\\349687.jpg'),
        'https://mark0552.github.io/ShowdownSim/cards/2004-Base/349687.jpg'
    );
    assert.strictEqual(absoluteImageUrl('https://example.com/a.jpg'), 'https://example.com/a.jpg');
    assert.strictEqual(absoluteImageUrl(null), '');
});

// ============================================================================
// Summary
// ============================================================================

console.log(`\n${'-'.repeat(40)}`);
console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);

if (failed > 0) {
    process.exit(1);
}
