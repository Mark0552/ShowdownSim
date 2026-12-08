/**
 * Runner movements for one action: who the client animates, from which base
 * to which. Returns [{ cardId, imagePath, fromBase, toBase, outTarget?,
 * segments }], worked out by comparing the state before the action with the
 * state after it.
 *
 * The list sent with each game_state is the authoritative one. The client
 * keeps a copy of these rules (game/src/engine/movements.ts) for a state that
 * arrives without a list, so the two have to give the same answer for the
 * same pair of states.
 */

const BASE_ORDER = ['home', 'first', 'second', 'third', 'scored'];
const BASE_KEYS = ['first', 'second', 'third'];

/**
 * Phases whose action resolves the batter's plate appearance. Only an action
 * taken in one of these can put the batter out or bring him home; an out
 * recorded from any other phase belongs to a runner (caught stealing, thrown
 * out taking an extra base).
 */
const AT_BAT_PHASES = ['swing', 'result_icons', 'gb_decision', 'bunt_decision'];

export function computeRunnerMovements(oldState, newState) {
    if (!oldState || !newState) return [];

    const oldBases = oldState.bases || {};
    const newBases = newState.bases || {};
    const basesChanged = oldBases.first !== newBases.first || oldBases.second !== newBases.second || oldBases.third !== newBases.third;

    // The team that was at bat for this action, before and after it. After a
    // third out it is no longer the team at bat, but these are its runners.
    const battingSide = oldState.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const oldTeam = oldState[battingSide];
    const newTeam = newState[battingSide];
    if (!oldTeam?.lineup) return [];

    const side = oldState.halfInning === 'top' ? 'away' : 'home';
    const runsScored = (newState.score?.[side] || 0) - (oldState.score?.[side] || 0);
    let runsToAccount = runsScored;
    const halfFlipped = oldState.halfInning !== newState.halfInning;
    const outsRecorded = newState.outs > oldState.outs || halfFlipped;

    const movements = [];
    const movedIds = new Set();

    const findPlayer = (cardId) => {
        // Check every roster location on both the old and new team snapshots,
        // plus archivedPlayers for subbed-out cards. A narrow lookup used to
        // miss pinch-runners fresh from bench and archived players, which made
        // the animation silently render a blank image for the full duration.
        return oldTeam.lineup.find(p => p.cardId === cardId)
            || newTeam?.lineup?.find(p => p.cardId === cardId)
            || oldTeam.bench?.find(p => p.cardId === cardId)
            || newTeam?.bench?.find(p => p.cardId === cardId)
            || oldTeam.bullpen?.find(p => p.cardId === cardId)
            || newTeam?.bullpen?.find(p => p.cardId === cardId)
            || (oldTeam.pitcher?.cardId === cardId ? oldTeam.pitcher : null)
            || (newTeam?.pitcher?.cardId === cardId ? newTeam.pitcher : null)
            || oldTeam.archivedPlayers?.[cardId]
            || newTeam?.archivedPlayers?.[cardId];
    };

    const countSegments = (from, to) => {
        const fromIdx = BASE_ORDER.indexOf(from);
        const toIdx = BASE_ORDER.indexOf(to);
        return (fromIdx >= 0 && toIdx > fromIdx) ? toIdx - fromIdx : 1;
    };

    const onBaseIn = (bases, cardId) => BASE_KEYS.some(b => bases[b] === cardId);

    // The batter of this play. Always the old state's batter: the batting
    // order moves on (and on a third out the half-inning flips) in the same
    // update that resolves the at-bat, so the new state already points at the
    // next hitter.
    const batter = AT_BAT_PHASES.includes(oldState.phase)
        ? oldTeam.lineup[oldTeam.currentBatterIndex]
        : undefined;

    // A pinch runner takes over a base without anyone running anywhere: same
    // base, different card, nobody out, nobody scoring.
    const isPinchRunSwap = (base) => {
        const before = oldBases[base];
        const after = newBases[base];
        return !!before && !!after && before !== after
            && !outsRecorded && runsScored === 0
            && !onBaseIn(newBases, before) && !onBaseIn(oldBases, after);
    };

    // When the half-inning flips the bases are simply cleared, so a runner
    // who vanished was not necessarily put out: most are stranded. The
    // play's own fielding result says who, if anyone, the defense got.
    const putOutOnFlip = new Set();
    if (halfFlipped) {
        for (const result of [newState.pendingStealResult, newState.pendingExtraBaseResult]) {
            if (result && result.safe === false) putOutOnFlip.add(result.runnerId);
        }
        // Double play: the runner forced at second is out without a roll.
        if (oldState.phase === 'gb_decision' && newState.pendingDpResult?.choice === 'dp' && oldBases.first) {
            putOutOnFlip.add(oldBases.first);
        }
    }

    // === SECTION 1: Existing runners that moved ===
    // Iterate LEAD runner first (3rd → 2nd → 1st). Runners can't pass each
    // other in baseball, so when multiple runners leave the bases and runs
    // scored, the furthest-along runner is the one who scored. Iterating
    // 1st → 3rd misattributes a forced-out trailing runner as the scorer
    // (e.g. DP-failed with bases loaded: R3 scores, R1 is force-out at 2nd,
    // but the old order assigned 'scored' to R1's animation).
    if (basesChanged) {
        for (const fromBase of ['third', 'second', 'first']) {
            const cardId = oldBases[fromBase];
            if (!cardId) continue;
            if (newBases[fromBase] === cardId) continue;
            if (isPinchRunSwap(fromBase)) continue;
            const toBase = BASE_KEYS.find(b => newBases[b] === cardId);
            const imagePath = findPlayer(cardId)?.imagePath || '';

            if (toBase) {
                movements.push({ cardId, imagePath, fromBase, toBase, segments: countSegments(fromBase, toBase) });
            } else if (runsToAccount > 0) {
                runsToAccount--;
                movements.push({ cardId, imagePath, fromBase, toBase: 'scored', segments: countSegments(fromBase, 'scored') });
            } else if (!halfFlipped || putOutOnFlip.has(cardId)) {
                const fromIdx = BASE_ORDER.indexOf(fromBase);
                const nextBase = fromIdx >= 0 && fromIdx < BASE_ORDER.length - 1 ? BASE_ORDER[fromIdx + 1] : 'scored';
                movements.push({ cardId, imagePath, fromBase, toBase: 'out', outTarget: nextBase, segments: 1 });
            }
            // Otherwise he was left on base at the third out: the base just clears.
            movedIds.add(cardId);
        }

        // Batter reaching base (wasn't on any base before, now is)
        for (const toBase of BASE_KEYS) {
            const cardId = newBases[toBase];
            if (!cardId) continue;
            if (movedIds.has(cardId)) continue;
            if (onBaseIn(oldBases, cardId)) continue;
            if (isPinchRunSwap(toBase)) continue;
            const imagePath = findPlayer(cardId)?.imagePath || '';
            movements.push({ cardId, imagePath, fromBase: 'home', toBase, segments: countSegments('home', toBase) });
            movedIds.add(cardId);
        }
    }

    // === SECTION 2: The batter himself, when he did not end up on a base ===
    // Outside the basesChanged gate: a solo home run and a bases-empty out
    // leave the bases exactly as they were.
    if (batter && !movedIds.has(batter.cardId) && !onBaseIn(newBases, batter.cardId)) {
        const imagePath = batter.imagePath || '';
        if (runsToAccount > 0) {
            // A run no runner accounts for is his home run.
            movements.push({ cardId: batter.cardId, imagePath, fromBase: 'home', toBase: 'scored', segments: 4 });
        } else if (outsRecorded) {
            // A strikeout fades at the plate; any other out is made running
            // toward first.
            const outcome = newState.lastOutcome || oldState.lastOutcome;
            if (outcome === 'SO') {
                movements.push({ cardId: batter.cardId, imagePath, fromBase: 'home', toBase: 'out', outTarget: 'home', segments: 0 });
            } else {
                movements.push({ cardId: batter.cardId, imagePath, fromBase: 'home', toBase: 'out', outTarget: 'first', segments: 1 });
            }
        }
    }

    return movements;
}
