/**
 * Client-side copy of server/engine/movements.js.
 *
 * Computes runner movements by diffing the previous game state against the
 * new one. Every state an action produced arrives with the server's own
 * list, which GamePage animates as is (even when it is empty); this diff is
 * used only for a state that has no such list, which is one sent on join or
 * rejoin. movements.parity.test.ts runs both over the same pairs of states
 * from real games, so a rule changed on one side only fails the build.
 */

import type { GameState, PlayerSlot } from './gameEngine';

export interface RunnerMovement {
    cardId: string;
    imagePath: string;
    fromBase: 'home' | 'first' | 'second' | 'third';
    toBase: 'first' | 'second' | 'third' | 'scored' | 'out';
    outTarget?: 'home' | 'first' | 'second' | 'third' | 'scored';
    segments: number;
}

type BaseKey = 'first' | 'second' | 'third';

const BASE_ORDER = ['home', 'first', 'second', 'third', 'scored'] as const;
const BASE_KEYS: readonly BaseKey[] = ['first', 'second', 'third'];

/** Phases whose action resolves the batter's plate appearance. Only a
 *  transition out of one of these can put the batter out or bring him home;
 *  an out recorded from any other phase belongs to a runner (caught
 *  stealing, thrown out taking an extra base). */
const AT_BAT_PHASES: readonly string[] = ['swing', 'result_icons', 'gb_decision', 'bunt_decision'];

export function computeRunnerMovements(oldState: GameState | null, newState: GameState | null): RunnerMovement[] {
    if (!oldState || !newState) return [];

    const oldBases = oldState.bases || { first: null, second: null, third: null };
    const newBases = newState.bases || { first: null, second: null, third: null };
    const basesChanged = oldBases.first !== newBases.first
        || oldBases.second !== newBases.second
        || oldBases.third !== newBases.third;

    // The team that was at bat for this action, before and after it. After a
    // third out it is no longer the team at bat, but these are its runners.
    const battingSide = oldState.halfInning === 'top' ? 'awayTeam' : 'homeTeam';
    const oldTeam = oldState[battingSide];
    const newTeam = newState[battingSide];
    if (!oldTeam?.lineup) return [];

    const side = oldState.halfInning === 'top' ? 'away' : 'home';
    const scoreBefore = oldState.score?.[side] ?? 0;
    const scoreAfter = newState.score?.[side] ?? 0;
    const runsScored = scoreAfter - scoreBefore;
    let runsToAccount = runsScored;
    const halfFlipped = oldState.halfInning !== newState.halfInning;
    const outsRecorded = newState.outs > oldState.outs || halfFlipped;

    const movements: RunnerMovement[] = [];
    const movedIds = new Set<string>();

    const findPlayer = (cardId: string): PlayerSlot | undefined => {
        return oldTeam.lineup.find(p => p.cardId === cardId)
            || newTeam?.lineup?.find(p => p.cardId === cardId)
            || (oldTeam.bench || []).find(p => p.cardId === cardId)
            || (newTeam?.bench || []).find(p => p.cardId === cardId)
            || (oldTeam.bullpen || []).find(p => p.cardId === cardId)
            || (newTeam?.bullpen || []).find(p => p.cardId === cardId)
            || (oldTeam.pitcher?.cardId === cardId ? oldTeam.pitcher : undefined)
            || (newTeam?.pitcher?.cardId === cardId ? newTeam.pitcher : undefined)
            || (oldTeam.archivedPlayers && oldTeam.archivedPlayers[cardId])
            || (newTeam?.archivedPlayers && newTeam.archivedPlayers[cardId]);
    };

    const countSegments = (from: string, to: string): number => {
        const fromIdx = (BASE_ORDER as readonly string[]).indexOf(from);
        const toIdx = (BASE_ORDER as readonly string[]).indexOf(to);
        return (fromIdx >= 0 && toIdx > fromIdx) ? toIdx - fromIdx : 1;
    };

    const onBaseIn = (bases: typeof oldBases, cardId: string) => BASE_KEYS.some(b => bases[b] === cardId);

    // The batter of the play being diffed. Always the OLD state's batter: the
    // server advances currentBatterIndex — and on a third out flips the half —
    // in the same update that resolves the at-bat, so the new state already
    // points at the next hitter.
    const batter = AT_BAT_PHASES.includes(oldState.phase)
        ? oldTeam.lineup[oldTeam.currentBatterIndex]
        : undefined;

    // A pinch runner takes over a base without anyone running anywhere: same
    // base, different card, nobody out, nobody scoring.
    const isPinchRunSwap = (base: BaseKey): boolean => {
        const before = oldBases[base];
        const after = newBases[base];
        return !!before && !!after && before !== after
            && !outsRecorded && runsScored === 0
            && !onBaseIn(newBases, before) && !onBaseIn(oldBases, after);
    };

    // When the half-inning flips the bases are simply cleared, so a runner
    // who vanished was not necessarily put out — most are stranded. The
    // play's own result says who, if anyone, the defense actually got.
    const putOutOnFlip = new Set<string>();
    if (halfFlipped) {
        for (const result of [newState.pendingStealResult, newState.pendingExtraBaseResult]) {
            if (result && result.safe === false) putOutOnFlip.add(result.runnerId);
        }
        // Double play: the runner forced at second is out without a roll.
        if (oldState.phase === 'gb_decision' && newState.pendingDpResult?.choice === 'dp' && oldBases.first) {
            putOutOnFlip.add(oldBases.first);
        }
    }

    // Existing runners that moved (or scored, or were thrown out).
    // Iterate LEAD runner first (3rd → 2nd → 1st): runners can't pass each
    // other, so the furthest-along missing runner is the one who scored.
    if (basesChanged) {
        const LEAD_FIRST = ['third', 'second', 'first'] as const;
        for (const fromBase of LEAD_FIRST) {
            const cardId = oldBases[fromBase];
            if (!cardId) continue;
            if (newBases[fromBase] === cardId) continue;
            if (isPinchRunSwap(fromBase)) continue;
            const toBase = BASE_KEYS.find(b => newBases[b] === cardId);
            const player = findPlayer(cardId);
            const imagePath = player?.imagePath || '';
            if (toBase) {
                movements.push({ cardId, imagePath, fromBase, toBase, segments: countSegments(fromBase, toBase) });
            } else if (runsToAccount > 0) {
                runsToAccount--;
                movements.push({ cardId, imagePath, fromBase, toBase: 'scored', segments: countSegments(fromBase, 'scored') });
            } else if (!halfFlipped || putOutOnFlip.has(cardId)) {
                const fromIdx = (BASE_ORDER as readonly string[]).indexOf(fromBase);
                const nextBase = (fromIdx >= 0 && fromIdx < BASE_ORDER.length - 1 ? BASE_ORDER[fromIdx + 1] : 'scored') as 'home' | 'first' | 'second' | 'third' | 'scored';
                movements.push({ cardId, imagePath, fromBase, toBase: 'out', outTarget: nextBase, segments: 1 });
            }
            // Otherwise: stranded at the third out — the base just clears.
            movedIds.add(cardId);
        }

        // Batter reaching base (wasn't on any base before, now is)
        for (const toBase of BASE_KEYS) {
            const cardId = newBases[toBase];
            if (!cardId) continue;
            if (movedIds.has(cardId)) continue;
            if (onBaseIn(oldBases, cardId)) continue;
            if (isPinchRunSwap(toBase)) continue;
            const player = findPlayer(cardId);
            const imagePath = player?.imagePath || '';
            const segments = countSegments('home', toBase);
            if (segments > 0) movements.push({ cardId, imagePath, fromBase: 'home', toBase, segments });
            movedIds.add(cardId);
        }
    }

    const batterLeftThePlate = !!batter && !movedIds.has(batter.cardId) && !onBaseIn(newBases, batter.cardId);

    // Batter scoring: a run no runner accounts for is his home run (this is
    // the only signal for a solo shot — bases empty before and after).
    if (batter && batterLeftThePlate && runsToAccount > 0) {
        movements.push({ cardId: batter.cardId, imagePath: batter.imagePath || '', fromBase: 'home', toBase: 'scored', segments: 4 });
        movedIds.add(batter.cardId);
    } else if (batter && batterLeftThePlate && outsRecorded) {
        // Batter out. A strikeout fades at the plate; anything else is run
        // out toward first.
        const outcome = newState.lastOutcome || oldState.lastOutcome;
        if (outcome === 'SO') {
            movements.push({ cardId: batter.cardId, imagePath: batter.imagePath || '', fromBase: 'home', toBase: 'out', outTarget: 'home', segments: 0 });
        } else {
            movements.push({ cardId: batter.cardId, imagePath: batter.imagePath || '', fromBase: 'home', toBase: 'out', outTarget: 'first', segments: 1 });
        }
    }

    return movements;
}
