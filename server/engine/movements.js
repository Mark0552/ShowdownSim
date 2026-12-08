/**
 * Compute runner movements by comparing old and new base states.
 * Returns an array of { cardId, imagePath, fromBase, toBase, outTarget?, segments } for the client to animate.
 */

const BASE_ORDER = ['home', 'first', 'second', 'third', 'scored'];
const BASE_KEYS = ['first', 'second', 'third'];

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
    const scoreBefore = oldState.score?.[side] || 0;
    const scoreAfter = newState.score?.[side] || 0;
    let runsToAccount = scoreAfter - scoreBefore;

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

    // The batter of this play. The batting order only moves on once a plate
    // appearance is over, so the old state still points at him, whichever
    // inning or phase the new state is in.
    const batter = oldTeam.lineup[oldTeam.currentBatterIndex];
    // He can be put out at the plate, or come around to score, only on the
    // action that completes his plate appearance. Steals, throws at runners
    // and substitutions change the outs or the bases without involving him.
    const plateAppearances = (team) => team?.batterStats?.[batter?.cardId]?.pa || 0;
    const batterResolved = !!batter && plateAppearances(newTeam) > plateAppearances(oldTeam);
    const batterOffBase = !!batter && !BASE_KEYS.some(b => newBases[b] === batter.cardId);

    // A substitution swaps the card on a base without anybody running: the
    // replaced runner leaves the game and the pinch runner starts on the base.
    const oldLineupIds = new Set(oldTeam.lineup.map(p => p.cardId));
    const newLineupIds = new Set((newTeam?.lineup || []).map(p => p.cardId));
    const leftTheGame = (cardId) => oldLineupIds.has(cardId) && !newLineupIds.has(cardId);
    const cameIntoTheGame = (cardId) => !oldLineupIds.has(cardId) && newLineupIds.has(cardId);

    // When the third out ends the inning every base empties at once. Only a
    // runner the play itself put out is shown going down; the rest were left
    // on base. The fielding result this action produced says who that was.
    const inningOver = newState.halfInning !== oldState.halfInning
        || newState.inning !== oldState.inning
        || newState.outs >= 3;
    const resultOfThisAction = (key) => (newState[key] && newState[key] !== oldState[key] ? newState[key] : null);
    const putOut = new Set();
    for (const key of ['pendingStealResult', 'pendingExtraBaseResult']) {
        const result = resultOfThisAction(key);
        if (result && result.safe === false) putOut.add(result.runnerId);
    }
    // A double-play attempt always forces the runner from 1st at 2nd.
    if (resultOfThisAction('pendingDpResult')?.choice === 'dp' && oldBases.first) putOut.add(oldBases.first);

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
            if (leftTheGame(cardId)) continue;
            const toBase = BASE_KEYS.find(b => newBases[b] === cardId);
            const player = findPlayer(cardId);
            const imagePath = player?.imagePath || '';

            if (toBase) {
                movements.push({ cardId, imagePath, fromBase, toBase, segments: countSegments(fromBase, toBase) });
            } else if (runsToAccount > 0) {
                runsToAccount--;
                movements.push({ cardId, imagePath, fromBase, toBase: 'scored', segments: countSegments(fromBase, 'scored') });
            } else if (putOut.has(cardId) || !inningOver) {
                const fromIdx = BASE_ORDER.indexOf(fromBase);
                const nextBase = fromIdx >= 0 && fromIdx < BASE_ORDER.length - 1 ? BASE_ORDER[fromIdx + 1] : 'scored';
                movements.push({ cardId, imagePath, fromBase, toBase: 'out', outTarget: nextBase, segments: 1 });
            } else {
                // Left on base when the inning ended.
                continue;
            }
            movedIds.add(cardId);
        }

        // Batter reaching base (wasn't on any base before, now is)
        for (const toBase of BASE_KEYS) {
            const cardId = newBases[toBase];
            if (!cardId) continue;
            if (movedIds.has(cardId)) continue;
            const wasOnBase = BASE_KEYS.some(b => oldBases[b] === cardId);
            if (wasOnBase) continue;
            if (cameIntoTheGame(cardId)) continue;
            const player = findPlayer(cardId);
            const imagePath = player?.imagePath || '';
            const segments = countSegments('home', toBase);
            if (segments > 0) movements.push({ cardId, imagePath, fromBase: 'home', toBase, segments });
            movedIds.add(cardId);
        }
    }

    // === SECTION 2: Batter scoring (HR — not on any base after, runs increased) ===
    // This is OUTSIDE the basesChanged gate to handle solo HRs (empty bases before and after)
    if (batterResolved && runsToAccount > 0 && !movedIds.has(batter.cardId) && batterOffBase) {
        movements.push({ cardId: batter.cardId, imagePath: batter.imagePath || '', fromBase: 'home', toBase: 'scored', segments: 4 });
        movedIds.add(batter.cardId);
    }

    // === SECTION 3: Batter out (not on any base, outs increased) ===
    // Handles: SO, PU, FB, GB (simple + all decisions), SAC bunt, DP batter out
    if (batterResolved && (newState.outs > oldState.outs || inningOver) && !movedIds.has(batter.cardId) && batterOffBase) {
        const outcome = newState.lastOutcome || oldState.lastOutcome;
        // SO only: fade at home (strikeout looking). Everything else: run toward 1st and fade.
        const isAtHomeOut = outcome === 'SO';
        if (isAtHomeOut) {
            movements.push({ cardId: batter.cardId, imagePath: batter.imagePath || '', fromBase: 'home', toBase: 'out', outTarget: 'home', segments: 0 });
        } else {
            // GB/SAC/DP: batter ran toward 1st but was thrown out
            movements.push({ cardId: batter.cardId, imagePath: batter.imagePath || '', fromBase: 'home', toBase: 'out', outTarget: 'first', segments: 1 });
        }
    }

    return movements;
}
