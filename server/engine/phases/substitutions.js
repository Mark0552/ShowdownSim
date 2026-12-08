/**
 * Substitution phase handlers: pinch hit, pinch run, pitching change, skip sub, enter pre-atbat.
 */

import { canBackupEnter, backupRejection, placeAtSlot, refreshDefense } from '../defense.js';
import { addPitcherStat } from '../stats.js';

/** Archive a substituted-out player so the box score can still show their stats. */
function archivePlayer(team, player) {
    if (!player) return;
    team.archivedPlayers = { ...(team.archivedPlayers || {}), [player.cardId]: player };
}

export function handlePinchHit(state, action) {
    if (state.phase !== 'pre_atbat') return state;
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const team = { ...state[battingSide] };
    const lineup = [...team.lineup];
    const bench = [...team.bench];

    const benchIdx = bench.findIndex(p => p.cardId === action.benchCardId);
    if (benchIdx === -1) return state;

    const idx = action.lineupIndex ?? team.currentBatterIndex;
    if (!Number.isInteger(idx) || idx < 0 || idx >= lineup.length) return state;
    const oldPlayer = lineup[idx];

    // Replacing a player who is on base is a pinch-run: the substitute has
    // to take over the base along with the lineup spot, or the base would
    // keep naming a card that has left the game.
    const occupiedBase = ['first', 'second', 'third'].find(b => state.bases[b] === oldPlayer.cardId);
    if (occupiedBase) {
        return handlePinchRun(state, { type: 'PINCH_RUN', base: occupiedBase, benchCardId: action.benchCardId });
    }

    // Backup player entry rule (unified)
    if (bench[benchIdx].isBackup && !canBackupEnter(state, battingSide === 'homeTeam')) {
        return { ...state, gameLog: [...state.gameLog, backupRejection(battingSide === 'homeTeam')] };
    }

    // The pinch hitter takes over the replaced player's position, fielding
    // it with his own card's rating.
    const newPlayer = placeAtSlot(bench[benchIdx], oldPlayer.assignedPosition);

    lineup[idx] = newPlayer;
    bench.splice(benchIdx, 1);
    team.lineup = lineup;
    team.bench = bench;
    team.usedPlayers = [...team.usedPlayers, oldPlayer.cardId];
    archivePlayer(team, oldPlayer);
    refreshDefense(team);

    const newState = {
        ...state,
        [battingSide]: team,
        // Re-log the matchup when the pinch hitter is the batter. A sub for
        // someone further down the order leaves the matchup as it was.
        matchupLogged: idx === team.currentBatterIndex ? false : state.matchupLogged,
        gameLog: [...state.gameLog, `${newPlayer.name} pinch-hits for ${oldPlayer.name}`],
    };
    // Stay in pre_atbat so the offense can also pinch-run, steal, or use an
    // SB icon before ending their sub phase. enterPreAtBat auto-skips to
    // defense_sub if no further offense options remain (matches the PR flow).
    return enterPreAtBat(newState);
}

export function handlePitchingChange(state, action) {
    if (state.phase !== 'defense_sub') return state;
    const fieldingSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';
    let team = { ...state[fieldingSide] };
    const bullpen = [...team.bullpen];

    const bpIdx = bullpen.findIndex(p => p.cardId === action.bullpenCardId);
    if (bpIdx === -1) return state;

    // Can only bring in relievers/closers, not starters
    const newPitcherCandidate = bullpen[bpIdx];
    if (newPitcherCandidate.role === 'Starter') {
        return { ...state, gameLog: [...state.gameLog, `Can only bring in relievers or closers (not starters)`] };
    }

    // Starter can't be removed before inning 5 unless 10+ runs scored
    const battingSide = state.halfInning === 'top' ? 'away' : 'home';
    const isStarter = team.pitcher.role === 'Starter' && team.pitcherEntryInning === 1;
    if (isStarter && state.inning < 5) {
        if (state.score[battingSide] < 10) {
            return { ...state, gameLog: [...state.gameLog, `Starter can't be removed before inning 5 (unless 10+ runs scored)`] };
        }
    }

    const oldPitcher = team.pitcher;
    const newPitcher = { ...bullpen[bpIdx] };
    bullpen.splice(bpIdx, 1);

    // Credit departing pitcher with their outs recorded this half-inning
    const outsRecorded = team.outsRecordedByCurrentPitcher || 0;
    if (outsRecorded > 0) {
        team = addPitcherStat(team, oldPitcher.cardId, 'ip', outsRecorded);
    }

    team.pitcher = newPitcher;
    team.bullpen = bullpen;
    team.usedPlayers = [...team.usedPlayers, oldPitcher.cardId];
    archivePlayer(team, oldPitcher);
    team.pitcherEntryInning = state.inning;
    // His team's lead when he came in (negative when behind). A save depends
    // on it and it cannot be worked out from the final score.
    const fieldingScoreKey = state.halfInning === 'top' ? 'home' : 'away';
    team.pitcherEntryLead = state.score[fieldingScoreKey] - state.score[battingSide];
    team.outsRecordedByCurrentPitcher = 0;
    team.cyBonusInnings = 0; // new pitcher doesn't inherit CY bonuses
    refreshDefense(team);

    // Fix 3: If the departing pitcher had RP active, clear it
    const rpCleared = state.rpActivePitcherId && state.rpActivePitcherId === oldPitcher.cardId;

    // The pitcher changed, so the offense gets its options again (pinch hit,
    // steal). enterPreAtBat hands the turn straight back to the defense when
    // the offense has nothing to choose from.
    return enterPreAtBat({
        ...state,
        [fieldingSide]: team,
        controlModifier: 0,
        rpActivePitcherId: rpCleared ? null : state.rpActivePitcherId,
        gameLog: [...state.gameLog, `${newPitcher.name} replaces ${oldPitcher.name} on the mound`],
    });
}

// Defensive substitutions are not here: the team in the field changes its
// alignment, bench players included, with DEFENSE_SETUP_COMMIT
// (defenseSetup.js). Double switches are intentionally not modelled: with a
// DH in every game they only matter when the DH is forfeited.

/** Pinch run: replace the runner on `base` with a player from the bench.
 *  The new runner takes that base AND replaces the original in battingOrder
 *  (since the original was the previous batter who reached base).
 *  action: { type:'PINCH_RUN', base:'first'|'second'|'third', benchCardId:string } */
export function handlePinchRun(state, action) {
    if (state.phase !== 'pre_atbat') return state;
    const battingSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const team = { ...state[battingSide] };
    const bench = [...team.bench];

    const benchIdx = bench.findIndex(p => p.cardId === action.benchCardId);
    if (benchIdx === -1) {
        return { ...state, gameLog: [...state.gameLog, 'Pinch runner not on bench'] };
    }
    const base = action.base;
    if (!['first', 'second', 'third'].includes(base)) return state;
    const runnerCardId = state.bases[base];
    if (!runnerCardId) {
        return { ...state, gameLog: [...state.gameLog, `No runner on ${base} to replace`] };
    }
    if (bench[benchIdx].isBackup && !canBackupEnter(state, battingSide === 'homeTeam')) {
        return { ...state, gameLog: [...state.gameLog, backupRejection(battingSide === 'homeTeam')] };
    }

    // Find the runner in the lineup and swap them out. A runner is always a
    // lineup player; without his lineup spot there is nowhere to put the
    // substitute, so the bench player is not spent.
    const lineup = [...team.lineup];
    const lineupIdx = lineup.findIndex(p => p.cardId === runnerCardId);
    if (lineupIdx === -1) return state;
    const oldPlayer = lineup[lineupIdx];
    // New runner inherits the lineup spot AND the original's defensive position.
    const newRunner = placeAtSlot(bench[benchIdx], oldPlayer.assignedPosition);
    lineup[lineupIdx] = newRunner;

    bench.splice(benchIdx, 1);
    team.lineup = lineup;
    team.bench = bench;
    team.usedPlayers = [...team.usedPlayers, runnerCardId];
    archivePlayer(team, oldPlayer);

    const newBases = { ...state.bases, [base]: newRunner.cardId };

    // The pinch runner stands in for a runner some pitcher put on base, so
    // he inherits that pitcher: a run he scores is charged where the
    // original runner's would have been.
    let runnerResponsiblePitcher = state.runnerResponsiblePitcher;
    if (runnerResponsiblePitcher && runnerCardId in runnerResponsiblePitcher) {
        const { [runnerCardId]: pitcherId, ...others } = runnerResponsiblePitcher;
        runnerResponsiblePitcher = { ...others, [newRunner.cardId]: pitcherId };
    }

    refreshDefense(team);

    // Back through enterPreAtBat: the offense keeps its menu only while it
    // still has something to choose (another sub, a steal).
    return enterPreAtBat({
        ...state,
        [battingSide]: team,
        bases: newBases,
        runnerResponsiblePitcher,
        gameLog: [...state.gameLog, `${newRunner.name} pinch-runs for ${oldPlayer.name} at ${base}`],
    });
}

export function handleSkipSub(state) {
    // The phase alone decides what declining means. subPhaseStep is only a
    // label on the state: a saved game may carry one this version never
    // writes, and must not be left without a way out of pre_atbat.
    if (state.phase === 'pre_atbat') {
        return enterDefenseSub(state);
    }
    if (state.phase === 'defense_sub') {
        return enterBuntOrPitch(state);
    }
    return state;
}

/** Enter defense_sub phase — defense always gets this phase (IBB is always an option) */
function enterDefenseSub(state) {
    return { ...state, phase: 'defense_sub', subPhaseStep: 'defense' };
}

/** After defense skips/finishes, go to bunt decision (if eligible) or pitch */
function enterBuntOrPitch(state) {
    const bases = state.bases;
    const canBunt = state.outs < 2 && (bases.first || bases.second) && !bases.third;
    if (canBunt) {
        return { ...state, phase: 'bunt_decision', subPhaseStep: null };
    }
    return { ...state, phase: 'pitch', controlModifier: state.controlModifier || 0 };
}

export function enterPreAtBat(state) {
    const offSide = state.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const defSide = state.halfInning === 'top' ? 'homeTeam' : 'awayTeam';

    // Prune runnersAlreadyStole: drop cardIds no longer on base (scored,
    // thrown out, or just left the basepaths some other way). A card that
    // leaves and later returns via a fresh hit starts unflagged.
    const onBases = new Set([state.bases.first, state.bases.second, state.bases.third].filter(Boolean));
    const pruned = (state.runnersAlreadyStole || []).filter(id => onBases.has(id));
    if (pruned.length !== (state.runnersAlreadyStole || []).length) {
        state = { ...state, runnersAlreadyStole: pruned };
    }

    // Log matchup once per at-bat (not on re-entries from steal etc.)
    if (!state.matchupLogged) {
        const batter = state[offSide].lineup[state[offSide].currentBatterIndex];
        const pitcher = state[defSide].pitcher;
        if (batter && pitcher) {
            state = {
                ...state,
                matchupLogged: true,
                gameLog: [...state.gameLog, `${batter.name} vs ${pitcher.name}`],
            };
        }
    }

    // Only bench players who may enter now count as an option: backups have
    // to wait for the 7th (bottom of the 6th for the home team).
    const backupAllowed = canBackupEnter(state, offSide === 'homeTeam');
    const hasBench = state[offSide].bench.some(p => !p.isBackup || backupAllowed);

    const bases = state.bases;

    // Check steal eligibility. A runner is eligible if their target base is
    // open AND they haven't already used their one steal (via prior success
    // or via S+ auto-advance). Also gate on the per-pre-at-bat cap. This
    // covers the SB icon too: it is only usable by a runner who could steal.
    const alreadyStole = new Set(state.runnersAlreadyStole || []);
    const firstCanSteal = !!bases.first && !bases.second && !alreadyStole.has(bases.first);
    const secondCanSteal = !!bases.second && !bases.third && !alreadyStole.has(bases.second);
    const canSteal = !state.stealUsedThisPreAtBat && (firstCanSteal || secondCanSteal);

    // Bunt is now in bunt_decision phase (after IBB), not pre_atbat

    if (hasBench || canSteal) {
        return { ...state, phase: 'pre_atbat', subPhaseStep: 'offense_first' };
    }

    // Always go to defense_sub — defense always has IBB as an option
    return enterDefenseSub(state);
}
