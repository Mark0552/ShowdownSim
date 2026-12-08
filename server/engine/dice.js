/**
 * Dice rolling and chart resolution helpers.
 */

let _rollSequence = 0;

/** Test-only: when set, rollD20 returns these values in order instead of
 *  random rolls. Production never calls __setRollQueue, so this stays null. */
let _rollQueue = null;

/** Queue exact d20 results for tests. Pass null to restore random rolls. */
export function __setRollQueue(rolls) {
    _rollQueue = rolls ? [...rolls] : null;
}

/** Number of queued test rolls not yet consumed (0 when no queue is set). */
export function __rollQueueLength() {
    return _rollQueue ? _rollQueue.length : 0;
}

export function rollD20() {
    _rollSequence++;
    if (_rollQueue) {
        if (_rollQueue.length === 0) throw new Error('Test roll queue exhausted: the engine rolled more dice than the test queued');
        return _rollQueue.shift();
    }
    return Math.floor(Math.random() * 20) + 1;
}

export function getRollSequence() {
    return _rollSequence;
}

/** Bump the sequence without rolling — used by icon paths that change outcome
 *  but don't roll a new die (K, HR, S, skip-icons). The client uses this to
 *  trigger a display freeze so highlights don't jump before the result settles. */
export function bumpRollSequence() {
    _rollSequence++;
    return _rollSequence;
}

export function parseRange(range) {
    // Charts come from card data the client supplies in lineup mode, so a
    // value that is not a string (or a bare number) counts as "no range".
    if (typeof range === 'number') range = String(range);
    if (typeof range !== 'string' || !range) return null;
    if (range.includes('-')) {
        const [low, high] = range.split('-').map(Number);
        if (high < low) return { low, high: low };
        return { low, high };
    }
    if (range.includes('+')) {
        return { low: parseInt(range.split('+')[0]), high: 99 };
    }
    const num = Number(range);
    if (isNaN(num)) return null;
    return { low: num, high: num };
}

export function resolveChart(chart, roll, isHitter) {
    const fields = isHitter
        ? [['SO','SO'],['GB','GB'],['FB','FB'],['W','W'],['S','S'],['SPlus','SPlus'],['DB','DB'],['TR','TR']]
        : [['PU','PU'],['SO','SO'],['GB','GB'],['FB','FB'],['W','W'],['S','S'],['DB','DB']];
    for (const [field, outcome] of fields) {
        const range = parseRange(chart[field]);
        if (range && roll >= range.low && roll <= range.high) return outcome;
    }
    const hrRange = parseRange(chart.HR);
    if (hrRange && roll >= hrRange.low) return 'HR';
    return 'FB';
}
