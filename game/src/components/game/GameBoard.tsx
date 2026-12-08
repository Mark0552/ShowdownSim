/**
 * MLB Showdown Game Board — Rotated diamond field.
 * Layout (viewBox 1400x950):
 *   Top bar:    y=0..50    [EXIT] ... centered scoreboard ... [LOG][SCORE]
 *   Main area:  y=52..748  [Away 0..360 | Diamond 360..1040 | Home 1040..1400]
 *   Bottom bar: y=750..948 [Actions 0..820 (59%) | Dice 820..1180 (26%) | Result 1180..1400 (16%)]
 */
import { useState, useRef, useCallback, useEffect } from 'react';
import type { DpResult, GameState, GameAction, PlayerSlot, RollType, TeamState } from '../../engine/gameEngine';
import { getCurrentBatter, getCurrentPitcher, getPitcherFatigue } from '../../engine/gameEngine';
import { playSound, queueSound, preloadSounds } from '../../lib/sounds';
import GameToast from './GameToast';
import GameLogOverlay from './GameLogOverlay';
import DiceRollsOverlay from './DiceRollsOverlay';
import BullpenPanel from './BullpenPanel';
import SubstitutionModal from './SubstitutionModal';
import DefenseSetupModal from './DefenseSetupModal';
import BoxScore from './BoxScore';
import ActionButtons from './ActionButtons';
import DiceSpinner, { DICE_ANIMATION_MS, pitchIconTerms, pitchVsLabel } from './DiceSpinner';
import Scoreboard from './Scoreboard';
import LineupPanel, { buildIconItems, surname } from './LineupPanel';
import TopBarControls from './TopBarControls';
import GameLogFooter from './GameLogFooter';
import Diamond, { BASE_COORDS } from './Diamond';
import { DX, HX, TOP, MAIN_TOP, MAIN_BOT, BOT_Y } from './gameBoardLayout';
import CardTooltip from '../cards/CardTooltip';
import { playerSlotToCard } from '../cards/cardAdapters';
import './GameBoard.css';
import './gameBoardMobile.css';

interface RunnerMovement {
    cardId: string;
    imagePath: string;
    fromBase: string;
    toBase: string;
    outTarget?: string;
    segments: number;
}

interface Props {
    state: GameState;
    myRole: 'home' | 'away';
    isMyTurn: boolean;
    onAction: (action: GameAction) => void;
    homeName: string;
    awayName: string;
    pendingMovements?: RunnerMovement[];
    onMovementsConsumed?: () => void;
    /** Series context (when game is part of a multi-game series) */
    seriesInfo?: {
        gameNumber: number;
        bestOf: number;
        homeWins: number;
        awayWins: number;
    };
    /** Exit-to-lobby handler. Used by the EXIT GAME button in the top bar
     *  so users always land on the lobby instead of whatever was last in
     *  browser history (which could be the "waiting for opponent" screen). */
    onExit?: () => void;
    /** Ready-up-for-next-game state (series, post game-over). Clicking the
     *  Ready button toggles the current player's flag; when both flags are
     *  true, GamePage auto-advances. Users can browse box score / logs /
     *  dice rolls freely while waiting. */
    myReadyForNext?: boolean;
    oppReadyForNext?: boolean;
    onToggleReadyForNext?: () => void;
    /** The opponent's connection is gone (GamePage shows its own notice). */
    opponentDisconnected?: boolean;
}

/** React key for a runner overlay. RunnerAnimOverlay builds its path and
 *  starts its animation once, on mount, so the key has to change whenever
 *  the movement does: keyed by card alone, a runner who gets a second
 *  movement while the first overlay is still mounted (sent home before his
 *  first-to-third run has finished) would keep playing the old path. */
const runnerAnimKey = (anim: RunnerMovement) => `ra-${anim.cardId}-${anim.fromBase}-${anim.toBase}`;

/** Where a runner card sits `elapsedMs` into its animation along
 *  `positions` (one waypoint per base, at least two). Each segment eases in
 *  and out on its own.
 *
 *  `elapsedMs` can be negative: the first requestAnimationFrame timestamp
 *  is the frame's start time, which may predate the performance.now() taken
 *  when the animation began. That has to read as "not started yet" — an
 *  unclamped negative progress indexes positions[-1] and throws, which kills
 *  the animation loop and leaves the card frozen at its first base. */
export function runnerPathPoint(
    positions: { x: number; y: number }[], elapsedMs: number, totalMs: number,
): { point: { x: number; y: number }; progress: number } {
    const totalSegs = positions.length - 1;
    const progress = Math.min(Math.max(elapsedMs / totalMs, 0), 1);
    const segFloat = progress * totalSegs;
    const segIdx = Math.min(Math.floor(segFloat), totalSegs - 1);
    const segProgress = segFloat - segIdx;
    const eased = segProgress < 0.5
        ? 2 * segProgress * segProgress
        : 1 - Math.pow(-2 * segProgress + 2, 2) / 2;
    const p0 = positions[segIdx];
    const p1 = positions[segIdx + 1];
    return { point: { x: p0.x + (p1.x - p0.x) * eased, y: p0.y + (p1.y - p0.y) * eased }, progress };
}

/** Animated runner card — pure SVG with requestAnimationFrame interpolation */
function RunnerAnimOverlay({ anim, baseCoords, baseAnimMs }: {
    anim: RunnerMovement; baseCoords: Record<string, { x: number; y: number }>; baseAnimMs: number;
}) {
    const PATH_ORDER = ['home', 'first', 'second', 'third', 'scored'];
    const isOut = anim.toBase === 'out';
    const scoring = anim.toBase === 'scored';
    const from = baseCoords[anim.fromBase];

    // Build waypoint positions in SVG coordinates
    const positions: { x: number; y: number }[] = [{ x: from?.x || 0, y: from?.y || 0 }];
    if (isOut) {
        const target = baseCoords[anim.outTarget || 'home'];
        if (from && target) {
            positions.push({ x: from.x + (target.x - from.x) * 0.6, y: from.y + (target.y - from.y) * 0.6 });
        }
    } else if (from) {
        const fromIdx = PATH_ORDER.indexOf(anim.fromBase);
        const toIdx = PATH_ORDER.indexOf(anim.toBase);
        if (fromIdx >= 0 && toIdx > fromIdx) {
            for (let i = fromIdx + 1; i <= toIdx; i++) {
                const wp = baseCoords[PATH_ORDER[i]];
                if (wp) positions.push({ x: wp.x, y: wp.y });
            }
        }
    }

    const totalSegs = positions.length - 1;
    const segMs = Math.max(baseAnimMs, 400);
    const [pos, setPos] = useState(positions[0]);
    const [opacity, setOpacity] = useState(1);

    useEffect(() => {
        if (totalSegs <= 0) return;
        const totalDur = totalSegs * segMs;
        const startTime = performance.now();
        let raf: number;

        const tick = (now: number) => {
            const { point, progress } = runnerPathPoint(positions, now - startTime, totalDur);
            setPos(point);

            // Out animations fade out on last 30% (visual feedback for the throw).
            // Scoring runners disappear instantly when they touch home — no fade.
            if (isOut && progress > 0.7) {
                setOpacity(1 - (progress - 0.7) / 0.3);
            }
            if (scoring && progress >= 1) {
                setOpacity(0);
            }

            if (progress < 1) raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    if (!from || totalSegs <= 0) return null;

    return (
        <g opacity={opacity} style={{ pointerEvents: 'none' }}>
            {/* Placeholder card behind the image: guarantees the animation is
                visible even if imagePath is missing / fails to load. Matches
                the CardSlot corner-bracket styling so it looks intentional. */}
            <rect x={pos.x} y={pos.y} width={70} height={100} rx="6"
                fill="rgba(0,0,0,0.55)" stroke="#f0e8c0" strokeWidth="2" strokeDasharray="6,4" opacity="0.88" />
            {anim.imagePath && (
                <image href={anim.imagePath} x={pos.x + 3} y={pos.y + 3} width={64} height={94}
                    preserveAspectRatio="xMidYMid slice" />
            )}
            {isOut && (
                <rect x={pos.x} y={pos.y} width={70} height={100} rx="4"
                    fill="rgba(200, 20, 20, 0.7)" stroke="rgba(255, 30, 30, 0.9)" strokeWidth="3" />
            )}
        </g>
    );
}

/** Roll info displayed in the mobile sidebar's per-side roll box.
 *  Render layout (top to bottom):
 *    label (STARTERS / PITCH / SWING / FIELD / THROW / CATCH / BUNT)
 *    big roll number (the d20 result)
 *    breakdown.equation     (e.g. "+ 6(C) − 1(F) + 3(20)")  ← only when breakdown present
 *    big total              (= breakdown.total)             ← only when breakdown present
 *    breakdown.vs           (e.g. "≤ OB 11", "vs SPD 15")   ← optional sub-line
 *  Swing rolls intentionally omit `breakdown` — there's no math, just the number.
 *  Bunt is treated the same way (a single chart roll with no modifier). */
interface SideRoll {
    label: string;
    roll: number;
    color: 'red' | 'green' | 'blue' | 'gold';
    /** Bumped each time a new roll lands so the box can pulse. */
    triggerKey: string;
    breakdown?: {
        equation: string;
        total: number;
        vs?: string;
    };
}

const OUTCOME_NAMES: Record<string, string> = {
    SO: 'STRIKEOUT', GB: 'GROUND OUT', FB: 'FLY OUT', PU: 'POPUP',
    W: 'WALK', S: 'SINGLE', SPlus: 'SINGLE+', DB: 'DOUBLE', TR: 'TRIPLE', HR: 'HOME RUN!',
    SAC: 'SAC BUNT', IBB: 'INTENTIONAL WALK',
};

const ROLL_TYPES: readonly string[] = ['sp', 'pitch', 'swing', 'fielding', 'extra_base', 'steal', 'bunt'];

/** The roll type to draw for state.lastRoll, or null when it is not one this
 *  client knows (a newer server) — callers must treat null as "nothing to
 *  show", never as an error.
 *
 *  Servers from before the roll types were split stamped every defensive
 *  throw as 'fielding' and could leave an older play's pending result
 *  behind. For 'fielding' the pending result whose roll matches lastRoll
 *  says which play this really was, so a state saved by such a server still
 *  reads correctly. */
export function resolveRollType(state: GameState): RollType | null {
    const t = state.lastRollType as string | null;
    if (!t || !ROLL_TYPES.includes(t)) return null;
    if (t !== 'fielding') return t as RollType;
    const roll = state.lastRoll;
    if (state.pendingDpResult?.roll === roll) return 'fielding';
    if (state.pendingStealResult?.roll === roll) return 'steal';
    if (state.pendingExtraBaseResult?.roll === roll) return 'extra_base';
    return 'fielding';
}

/** Everything the mobile sidebar shows for one roll. */
export interface RollReadout {
    /** Whose roll box it lands in — the team that rolled. */
    side: 'home' | 'away';
    label: string;
    color: SideRoll['color'];
    breakdown?: SideRoll['breakdown'];
    /** Outcome line for the result box; null when this roll alone decides
     *  nothing (sp, pitch) or the play's result is not in the state. */
    result: { text: string; goodForMe: boolean } | null;
}

/** Outcome line for an at-bat result, tinted by whether the OUTCOME helps
 *  me — a home run is good for the batter even off the pitcher's chart.
 *  `phase` is the phase the result left the game in. */
function describeOutcome(outcome: string, iAmBatting: boolean, phase: string): { text: string; goodForMe: boolean } {
    // A ground ball the defense still has to play (or that an icon prompt
    // may yet reroll) reads as just that; the fielding decision then says
    // what came of it. With nothing left to decide it was a plain out.
    const groundBallPending = outcome === 'GB' && (phase === 'gb_decision' || phase === 'result_icons');
    const text = groundBallPending ? 'GROUND BALL' : (OUTCOME_NAMES[outcome] || outcome.toUpperCase());
    const isOut = ['SO', 'GB', 'FB', 'PU'].includes(outcome);
    return { text, goodForMe: iAmBatting ? !isOut : isOut };
}

/** Outcome line for a ground-ball decision that rolls nothing, or null for
 *  one that rolls (the roll describes those). */
function describeUnrolledGroundBall(dp: DpResult | null, iAmBatting: boolean): { text: string; goodForMe: boolean } | null {
    if (!dp || dp.roll > 0) return null;
    // FORCE HOME: the lead runner is out at the plate, the batter safe at
    // first. LET ADVANCE: the batter is out at first. Either way the
    // defense got its out.
    return { text: dp.choice === 'force_home' ? 'FORCE OUT AT HOME' : 'GROUND OUT', goodForMe: !iAmBatting };
}

/** Describe state.lastRoll for the mobile sidebar. `halfInningAtRoll` is the
 *  half the roll was made in, which is not state.halfInning when the roll
 *  produced the third out (the server flips the half in the same update).
 *  Returns null for a roll type this client does not know. */
export function describeRoll(
    state: GameState,
    halfInningAtRoll: 'top' | 'bottom',
    myRole: 'home' | 'away',
): RollReadout | null {
    const type = resolveRollType(state);
    if (!type || state.lastRoll == null) return null;

    const fieldingSide: 'home' | 'away' = halfInningAtRoll === 'top' ? 'home' : 'away';
    const battingSide: 'home' | 'away' = halfInningAtRoll === 'top' ? 'away' : 'home';
    const fieldingTeam = halfInningAtRoll === 'top' ? state.homeTeam : state.awayTeam;
    const battingTeam = halfInningAtRoll === 'top' ? state.awayTeam : state.homeTeam;
    const iAmBatting = battingSide === myRole;
    // "+ 8(IF) + 10(G)" — the bonus stack is recovered from the result's
    // total, since the server doesn't send the fielding value it used.
    const throwBreakdown = (
        res: { roll: number; defenseTotal: number; goldGloveUsed?: boolean },
        unit: string, vs: string,
    ): SideRoll['breakdown'] => {
        const gBonus = res.goldGloveUsed ? 10 : 0;
        const parts = [`+ ${res.defenseTotal - res.roll - gBonus}(${unit})`];
        if (gBonus) parts.push(`+ ${gBonus}(G)`);
        return { equation: parts.join(' '), total: res.defenseTotal, vs };
    };

    switch (type) {
        case 'sp':
            // The home team rolls for both rotations.
            return { side: 'home', label: 'STARTERS', color: 'gold', result: null };

        case 'pitch': {
            const batter = battingTeam.lineup[battingTeam.currentBatterIndex];
            const fatigue = state.fatiguePenalty || 0;
            // "+ 6(C) − 1(F) + 3(RP)" — only include non-zero terms. The
            // pitch's own state still holds the RP part of the icon bonus
            // in controlModifier, so the two icons can be told apart.
            const parts = [`+ ${fieldingTeam.pitcher.control || 0}(C)`];
            if (fatigue > 0) parts.push(`− ${fatigue}(F)`);
            parts.push(...pitchIconTerms(state.lastPitchControlMod || 0, state.controlModifier || 0));
            const total = state.lastPitchTotal || state.lastRoll;
            return {
                side: fieldingSide, label: 'PITCH', color: 'red', result: null,
                breakdown: {
                    equation: parts.join(' '),
                    total,
                    vs: batter ? pitchVsLabel(total, batter.onBase) : undefined,
                },
            };
        }

        case 'swing':
            // A raw chart roll — no math to show.
            return {
                side: battingSide, label: 'SWING', color: 'green',
                result: state.lastOutcome ? describeOutcome(state.lastOutcome, iAmBatting, state.phase) : null,
            };

        case 'fielding': {
            // Ground-ball play: d20 + IF (+10 G) vs batter speed (double
            // play) or the batter / lead-runner average (hold).
            // Only a result made by THIS roll: an old server could stamp a
            // bunt 'fielding' while an earlier play's result was still set.
            const dp = state.pendingDpResult?.roll === state.lastRoll ? state.pendingDpResult : null;
            if (!dp) return { side: fieldingSide, label: 'FIELD', color: 'blue', result: null };
            // On a hold the roll decides only the batter: beat the throw
            // (ties go to him) and he is on first with a hit. Every other
            // rolled ground-ball play records an out.
            const batterBeatHoldThrow = dp.choice === 'hold' && !(dp.defenseTotal > dp.offenseSpeed);
            return {
                side: fieldingSide, label: 'FIELD', color: 'blue',
                result: batterBeatHoldThrow
                    ? { text: 'INFIELD SINGLE', goodForMe: iAmBatting }
                    : { text: dp.isDP ? 'DOUBLE PLAY' : 'GROUND OUT', goodForMe: !iAmBatting },
                breakdown: throwBreakdown(dp, 'IF', `vs SPD ${dp.offenseSpeed}`),
            };
        }

        case 'extra_base': {
            // Outfield throw: d20 + OF (+10 G) vs the runner's target (speed + bonuses).
            const eb = state.pendingExtraBaseResult;
            if (!eb) return { side: fieldingSide, label: 'THROW', color: 'blue', result: null };
            return {
                side: fieldingSide, label: 'THROW', color: 'blue',
                result: { text: eb.safe ? 'RUNNER SAFE' : 'RUNNER OUT', goodForMe: iAmBatting ? eb.safe : !eb.safe },
                breakdown: throwBreakdown(eb, 'OF', `vs SPD ${eb.runnerSpeed}`),
            };
        }

        case 'steal': {
            // Catcher's throw: d20 + arm (+5 to third) (+10 G) vs runner speed.
            const sr = state.pendingStealResult;
            if (!sr) return { side: fieldingSide, label: 'CATCH', color: 'blue', result: null };
            return {
                side: fieldingSide, label: 'CATCH', color: 'blue',
                result: { text: sr.safe ? 'STOLEN BASE' : 'CAUGHT STEALING', goodForMe: iAmBatting ? sr.safe : !sr.safe },
                breakdown: throwBreakdown(sr, 'A', `vs SPD ${sr.runnerSpeed}`),
            };
        }

        case 'bunt':
            // One roll on the pitcher's chart, no modifiers. A popup holds
            // the runners; anything else moves them up. The batter is out
            // either way, which is what the tint reflects.
            return {
                side: battingSide, label: 'BUNT', color: 'green',
                result: { text: state.lastOutcome === 'PU' ? 'BUNT POPUP' : 'SAC BUNT', goodForMe: !iAmBatting },
            };
    }
}

/** How long a mobile roll box flickers before it shows the real value. */
const MOBILE_SPIN_MS = 600;
/** How long the settled value (and its breakdown) then stays up before the
 *  box reports completion. Completion unfreezes the board, and for a roll
 *  that ends the at-bat the unfreeze is also what clears both boxes — with
 *  no pause the real number would be on screen for a single frame. */
const MOBILE_SETTLE_MS = 700;
const MOBILE_ANIMATION_MS = MOBILE_SPIN_MS + MOBILE_SETTLE_MS;

/** A roll freezes the board until its animation reports completion. If that
 *  report never comes — a roll type no box or spinner draws, a spinner
 *  unmounted or a box emptied mid-spin — nothing else would ever release the
 *  freeze, so the board releases it itself this long after the roll: the
 *  longest animation plus a margin for throttled timers. */
const DICE_FREEZE_FAILSAFE_MS = Math.max(DICE_ANIMATION_MS, MOBILE_ANIMATION_MS) + 1000;

/** Compact d20-roll readout in the mobile sidebar.
 *  Label → big roll → (equation → big total → vs) when a breakdown is present;
 *  swing/bunt skip the breakdown rows. While spinning, only the big roll
 *  number flickers — the equation/total/vs stay hidden so the user doesn't
 *  see stale calc lines next to a still-rolling value.
 *  Calls onSpinComplete once the settled value has been held for
 *  MOBILE_SETTLE_MS, so the parent's diceAnimating state clears (the role
 *  the desktop SVG DiceSpinner plays). */
function MobileRollBox({ roll, onSpinComplete }: {
    roll: SideRoll | null;
    onSpinComplete?: () => void;
}) {
    const [spinning, setSpinning] = useState(false);
    const [display, setDisplay] = useState<number | null>(null);
    const onCompleteRef = useRef(onSpinComplete);
    onCompleteRef.current = onSpinComplete;
    // Keyed on the roll's triggerKey alone, with no "already spun" guard:
    // every run owns its timers, so a cleanup followed by a re-run for the
    // same roll starts the spin over instead of leaving it cancelled (the
    // board is frozen until onSpinComplete runs). A box that is emptied
    // mid-spin never completes; GameBoard's freeze failsafe covers that.
    const triggerKey = roll?.triggerKey ?? null;
    useEffect(() => {
        if (!roll) { setDisplay(null); setSpinning(false); return; }
        setSpinning(true);
        // Mobile sound parity with desktop's DiceSpinner. Without this,
        // mobile users heard nothing on rolls — DiceSpinner is not mounted
        // on mobile, so its own playSound call never fired.
        playSound('dice-roll');
        const interval = setInterval(() => setDisplay(1 + Math.floor(Math.random() * 20)), 60);
        const settle = setTimeout(() => {
            clearInterval(interval);
            setSpinning(false);
            setDisplay(roll.roll);
        }, MOBILE_SPIN_MS);
        const done = setTimeout(() => onCompleteRef.current?.(), MOBILE_ANIMATION_MS);
        return () => { clearInterval(interval); clearTimeout(settle); clearTimeout(done); };
    }, [triggerKey]); // eslint-disable-line react-hooks/exhaustive-deps
    if (!roll) return <div className="gb-m-sb-roll empty"/>;
    const showBreakdown = !spinning && !!roll.breakdown;
    return (
        <div className={`gb-m-sb-roll ${roll.color}${spinning ? ' spinning' : ''}`}>
            <div className="label">{roll.label}</div>
            <div className="roll-big">{display ?? '–'}</div>
            {showBreakdown && (
                <>
                    <div className="eq">{roll.breakdown!.equation}</div>
                    <div className="total-big">= {roll.breakdown!.total}</div>
                    {roll.breakdown!.vs && <div className="vs">{roll.breakdown!.vs}</div>}
                </>
            )}
        </div>
    );
}

/** Combined advantage indicator + persisted-result panel in the middle of
 *  the sidebar, between the two pitcher cards. Two stacked lines:
 *    - top (small): advantage indicator — "AWAITING PITCH" / "PITCHER ADV"
 *      / "BATTER ADV". Reveals as soon as the pitch lands (gated on
 *      pitchThisAtBat), resets to AWAITING on every new at-bat.
 *    - bottom (larger, optional): persisted result text from the most
 *      recent swing/fielding/throw/catch/bunt — "STRIKEOUT", "DOUBLE
 *      PLAY", "HOME RUN!", etc. Cleared by the next pitch roll (so the
 *      advantage indicator is the only thing visible between pitch and
 *      swing) AND on half-inning flip.
 *  Box border tint priority: result good/bad (when set) > advantage
 *  good/bad > awaiting neutral. The two lines can have different tints
 *  (e.g. PITCHER ADV in red while HOME RUN is in green for the batter
 *  who hit it). */
function MobileResultBox({ advLabel, advKind, result }: {
    advLabel: string;
    advKind: 'awaiting' | 'good' | 'bad';
    result: { text: string; goodForMe: boolean } | null;
}) {
    const borderKind = result ? (result.goodForMe ? 'good' : 'bad') : advKind;
    return (
        <div className={`gb-m-sb-result ${borderKind}`}>
            <div className={`adv ${advKind}`}>{advLabel}</div>
            {result && (
                <div className={`outcome ${result.goodForMe ? 'good' : 'bad'}`}>
                    {result.text}
                </div>
            )}
        </div>
    );
}

/** One pitcher card for the mobile right-sidebar — image, last name, IP,
 *  and icons line. Highlights gold when this team's pitcher is currently
 *  on the mound (their team is fielding). */
function SidebarPitcher({ team, isFielding, displayInning, displayIcon20Used, onHover, onLeave }: {
    team: TeamState;
    isFielding: boolean;
    displayInning: number;
    displayIcon20Used: boolean;
    onHover: (player: PlayerSlot, e: React.MouseEvent) => void;
    onLeave: () => void;
}) {
    const pitcher = team.pitcher;
    const { effectiveIp: effIp, inningsPitching: curInn, penalty } = getPitcherFatigue(team, displayInning);
    const icons = buildIconItems(pitcher, team, isFielding, displayIcon20Used);
    const shortName = surname(pitcher.name);
    return (
        <div className={`gb-m-sb-pitcher${isFielding ? ' active' : ''}`}
            onMouseEnter={(e) => onHover(pitcher, e)} onMouseLeave={onLeave}>
            {pitcher.imagePath && <img src={pitcher.imagePath} alt=""/>}
            <div className="name">{shortName}</div>
            {/* The control penalty, in red, once he is past his IP — the
                diamond's mound tag says the same but is ~4px tall here. */}
            <div className={`ip${penalty > 0 ? ' fatigued' : ''}`}>
                IP {curInn}/{effIp}{penalty > 0 ? ` \u2212${penalty}` : ''}
            </div>
            {icons.length > 0 && (
                <div className="icons">
                    {icons.map((item, idx) => (
                        <span key={idx} className={item.used ? 'used' : ''}>{item.icon}</span>
                    ))}
                </div>
            )}
        </div>
    );
}

/** Guard in front of the board proper. GameBoardInner reads both lineups
 *  unconditionally and calls ~40 hooks, so the "state isn't a full play
 *  state yet" case has to be decided here, in a component with no hooks of
 *  its own — an early return inside the board would change its hook count
 *  between renders the moment a partial state is followed by a full one. */
export default function GameBoard(props: Props) {
    if (!props.state.awayTeam?.lineup || !props.state.homeTeam?.lineup) {
        return <div className="game-board-wrap" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8aade0' }}>Loading game state...</div>;
    }
    return <GameBoardInner {...props} />;
}

function GameBoardInner({ state, myRole, isMyTurn, onAction, homeName, awayName, pendingMovements = [], onMovementsConsumed, seriesInfo, onExit, myReadyForNext, oppReadyForNext, onToggleReadyForNext, opponentDisconnected }: Props) {
    const [hoveredPlayer, setHoveredPlayer] = useState<PlayerSlot | null>(null);
    const [showAwayBullpen, setShowAwayBullpen] = useState(false);
    const [showHomeBullpen, setShowHomeBullpen] = useState(false);
    // Was a boolean — now stores which tab the modal should open to. null
    // means the modal is closed. Set by ActionButtons via onShowSubPanel(tab),
    // which lets each separate button (PINCH HIT / PINCH RUN / CHANGE PITCHER
    // / DEFENSIVE SUB) land directly on its tab instead of a generic
    // SUBSTITUTIONS picker.
    const [subPanelTab, setSubPanelTab] = useState<import('./SubstitutionModal').SubTab | null>(null);
    const [showStats, setShowStats] = useState(false);
    const [showFullLog, setShowFullLog] = useState(false);
    const [showDiceRolls, setShowDiceRolls] = useState(false);
    const [diceAnimating, setDiceAnimating] = useState(false);

    // Mobile sidebar's per-side roll boxes — opponent's most recent roll
    // pinned to the top half, mine pinned to the bottom half. Each persists
    // until that side rolls again, so e.g. the opponent's pitch stays
    // visible while I'm swinging. SVG (desktop) layout doesn't read these.
    const [oppRoll, setOppRoll] = useState<SideRoll | null>(null);
    const [myRoll, setMyRoll] = useState<SideRoll | null>(null);
    // Mobile breakpoint — narrow viewports get a stacked HTML/grid layout
    // instead of the desktop 1400×950 SVG. Updates live on rotate / resize.
    const [isMobile, setIsMobile] = useState(() =>
        typeof window !== 'undefined' && window.matchMedia('(max-width: 899px)').matches
    );
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const mq = window.matchMedia('(max-width: 899px)');
        const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
        mq.addEventListener('change', handler);
        return () => mq.removeEventListener('change', handler);
    }, []);
    // Mobile-only: top bar is gone; this is the popup behind the menu button
    // in the scoreboard row, holding the BOX SCORE / LOG / DICE ROLLS / EXIT
    // affordances that used to live up top.
    const [menuOpen, setMenuOpen] = useState(false);
    // Soft freeze for icon-driven outcome changes (no dice spin) — locks the
    // lineup highlight + frozenRef long enough for the user to see the change.
    const [iconFreezeActive, setIconFreezeActive] = useState(false);
    const prevIconChangeSeqRef = useRef(state.iconChangeSequence ?? 0);
    const iconFreezeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const prevRollKeyRef = useRef('');
    // Ref-based freeze tracking — avoids useEffect timing race with setState.
    // Two separate flags: a dice roll and an icon change each hold the board
    // for their own reason and release on their own schedule, and a roll
    // that lands during the icon hold must still get a full dice freeze.
    const animatingRef = useRef(false);     // a roll is animating
    const iconFreezeRef = useRef(false);    // the short hold after an icon change
    const frozenRef = useRef({
        bases: state.bases, outs: state.outs, score: state.score,
        battingTeam: state.halfInning === 'top' ? state.awayTeam : state.homeTeam,
        fieldingTeam: state.halfInning === 'top' ? state.homeTeam : state.awayTeam,
        homeTeam: state.homeTeam,
        awayTeam: state.awayTeam,
        icon20UsedThisInning: !!state.icon20UsedThisInning,
        halfInning: state.halfInning as string,
        inning: state.inning,
        phase: state.phase as string,
    });
    const handleDiceComplete = useCallback(() => {
        animatingRef.current = false;
        setDiceAnimating(false);
    }, []);

    const batter = getCurrentBatter(state);
    const pitcher = getCurrentPitcher(state);
    const battingTeam = state.halfInning === 'top' ? state.awayTeam : state.homeTeam;
    const fieldingTeam = state.halfInning === 'top' ? state.homeTeam : state.awayTeam;
    const iAmBatting = (state.halfInning === 'top' && myRole === 'away') || (state.halfInning === 'bottom' && myRole === 'home');

    const innings = Array.from({ length: Math.max(9, state.inning) }, (_, i) => i + 1);

    const handlePlayerHover = (player: PlayerSlot, _e: React.MouseEvent) => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => setHoveredPlayer(player), 300);
    };
    const closeTooltip = () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); setHoveredPlayer(null); };
    // On narrow screens the popup comes with a full-screen backdrop, which
    // appears under a pointer that is still on the card. Leaving the card
    // into the popup must not close it, or with a mouse it would shut as
    // soon as it opened and reopen on the next hover, over and over; there
    // the backdrop and the popup's × dismiss it.
    const handlePlayerLeave = (e?: { relatedTarget?: EventTarget | null }) => {
        const to = e?.relatedTarget;
        if (to instanceof Element && to.closest('.ct-backdrop, .card-tooltip')) return;
        closeTooltip();
    };

    const hasRunners = !!(state.bases.first || state.bases.second || state.bases.third);

    // The matchup the last pitch was thrown in. The desktop dice panel keeps
    // drawing the pitch (equation, "vs OB", advantage) next to the swing, but
    // the swing's own state update has usually moved on: the server advances
    // the batter with it and, on a third out, flips the half-inning — so the
    // live batter, pitcher and batting side then belong to the NEXT at-bat.
    const pitchMatchupRef = useRef<{
        pitchRoll: number; pitchTotal: number;
        control: number; rpBonus: number; onBase: number; iAmBatting: boolean;
    } | null>(null);

    // Roll detection + freeze logic (ref-based to avoid useEffect timing race)
    const rollKey = state.rollSequence !== undefined
        ? `seq-${state.rollSequence}`
        : `${state.lastRollType}-${state.lastRoll}-${state.inning}-${state.halfInning}-${state.outs}-${battingTeam.currentBatterIndex}`;
    if (state.lastRoll && rollKey !== prevRollKeyRef.current) {
        prevRollKeyRef.current = rollKey;
        if (state.lastRollType === 'pitch') {
            // A pitch never ends the at-bat, so this is the one moment the
            // live batter, pitcher and half are guaranteed to be the pitch's.
            // controlModifier, too: the RP bonus resets when the half ends.
            pitchMatchupRef.current = {
                pitchRoll: state.lastPitchRoll, pitchTotal: state.lastPitchTotal,
                control: pitcher.control || 0, rpBonus: state.controlModifier || 0,
                onBase: batter.onBase, iAmBatting,
            };
        }
        if (!animatingRef.current) {
            animatingRef.current = true;
            setDiceAnimating(true);
            // frozenRef keeps its current (old) values — this is the freeze point
        }
    }
    // Release the freeze ourselves if the animation never reports back (see
    // DICE_FREEZE_FAILSAFE_MS). Restarted by every new roll, so it cannot
    // cut a running animation short.
    useEffect(() => {
        if (!diceAnimating) return;
        const timer = setTimeout(handleDiceComplete, DICE_FREEZE_FAILSAFE_MS);
        return () => clearTimeout(timer);
    }, [diceAnimating, rollKey, handleDiceComplete]);

    // Track whether the pitch has rolled within the current at-bat. Drives
    // the advantage-indicator state machine: AWAITING PITCH (default) →
    // reveals PITCHER/BATTER ADV as soon as the pitch lands (the pitch
    // roll is what selects the chart, so the advantage is decided then —
    // we don't need to wait for the swing). Reset on at-bat change below.
    const [pitchThisAtBat, setPitchThisAtBat] = useState(false);

    // Persisted last-play result text shown below the advantage indicator.
    // Survives at-bat boundaries so the previous batter's outcome stays
    // visible while the next batter steps up; cleared when the half-inning
    // flips. Updated by the routing useEffect below on swing/fielding/
    // extra-base/steal/bunt rolls.
    const [persistedResult, setPersistedResult] = useState<{
        text: string;
        goodForMe: boolean;
    } | null>(null);

    // Display-only mirrors of pitchThisAtBat and persistedResult, gated on
    // !diceAnimating. The canonical state updates immediately when a roll
    // lands (so logic stays in sync with the engine), but the advantage
    // indicator and result outcome shouldn't *visually* flip until the
    // dice has finished spinning — same UX rule the rest of the board
    // follows via frozenRef. A single effect drains the canonical values
    // into the display values whenever diceAnimating clears.
    const [displayPitchThisAtBat, setDisplayPitchThisAtBat] = useState(false);
    const [displayPersistedResult, setDisplayPersistedResult] = useState<{
        text: string;
        goodForMe: boolean;
    } | null>(null);

    // Clear the persisted result AND both roll boxes when the half-inning
    // changes. Roles flip (pitcher ↔ batter), so any prior-half roll
    // would be contextually wrong. Declared BEFORE the routing useEffect
    // so a 3rd-out roll (which flips the half AND produces a result in
    // the same state update) runs clear → set in that order — React
    // queues the setStates in declaration order so the new roll/result
    // wins and is what the user sees as the new half opens.
    const prevHalfForResultRef = useRef(state.halfInning);
    useEffect(() => {
        if (state.halfInning !== prevHalfForResultRef.current) {
            prevHalfForResultRef.current = state.halfInning;
            setOppRoll(null);
            setMyRoll(null);
            setPersistedResult(null);
        }
    }, [state.halfInning]);

    // At-bat-change handling, split across two refs so two different
    // pieces of state (pitchThisAtBat vs the dice boxes) can be cleared
    // on different timing rules:
    //
    //   - pitchThisAtBat resets immediately on AB change. The display
    //     mirror (displayPitchThisAtBat) handles the dice-animating
    //     gating, so resetting the canonical value early is safe.
    //
    //   - The roll boxes (oppRoll / myRoll) clear ONLY once the dice
    //     animation has finished — gated on !diceAnimating. Clearing
    //     them immediately would kill the in-flight swing mid-tumble
    //     (the server sends AB change and swing in a single state
    //     update). Tracking lastAbForRollClearRef separately means we
    //     still fire the clear when diceAnimating eventually flips
    //     false, even if the AB id changed several renders earlier.
    //
    // persistedResult survives the AB clear — only the dice clear,
    // matching the "AB ended → only the result text remains until the
    // next pitch arrives" model.
    const atBatId = `${state.halfInning}-${state.inning}-${battingTeam.currentBatterIndex}-${batter?.cardId || ''}`;
    const lastAbForPitchThisAtBatRef = useRef(atBatId);
    const lastAbForRollClearRef = useRef(atBatId);
    useEffect(() => {
        if (atBatId !== lastAbForPitchThisAtBatRef.current) {
            lastAbForPitchThisAtBatRef.current = atBatId;
            setPitchThisAtBat(false);
        }
        if (atBatId !== lastAbForRollClearRef.current && !diceAnimating) {
            lastAbForRollClearRef.current = atBatId;
            setOppRoll(null);
            setMyRoll(null);
        }
    }, [atBatId, diceAnimating]);

    // Drain the canonical pitchThisAtBat / persistedResult into their
    // display mirrors with two different timing rules:
    //
    //   - persistedResult CLEARS propagate immediately. The new-pitch
    //     routing fires setPersistedResult(null) — we want that null
    //     to hit the result box instantly so the previous batter's
    //     outcome is gone the moment the new pitch's animation starts.
    //     The display flow becomes: previous swing's result visible →
    //     new pitch arrives → result blanks → advantage indicator
    //     reveals after pitch settles → swing animation → new result
    //     reveals after swing settles.
    //
    //   - persistedResult SETS and pitchThisAtBat sync only when dice
    //     is NOT animating. That keeps the same freeze-then-update
    //     rhythm the rest of the board (scoreboard, bases, batter
    //     highlight) uses via frozenRef — the indicator and result
    //     don't flip mid-animation.
    useEffect(() => {
        if (persistedResult === null) setDisplayPersistedResult(null);
        if (diceAnimating) return;
        setDisplayPitchThisAtBat(pitchThisAtBat);
        setDisplayPersistedResult(persistedResult);
    }, [diceAnimating, pitchThisAtBat, persistedResult]);

    // Track the halfInning as of the previous state update. The server
    // can flip halfInning in the same state update as the roll that caused
    // the 3rd out (a swing strikeout, a DP that's the 3rd out, a throw-out
    // at home, a caught-stealing, etc.) — by the time this effect runs,
    // state.halfInning is the NEXT half. Without this ref, those rolls
    // route to the team that's batting NEXT inning instead of the team
    // that actually rolled, which surfaces as the user seeing their own
    // swing in the opponent's sidebar box on every 3rd-out strikeout.
    const prevHalfInningRef = useRef(state.halfInning);

    // The latest roll's math (d20 + IF + G vs SPD, ...), kept with the roll
    // it belongs to. The desktop dice panel draws it under a throw's die;
    // the mobile boxes get it through oppRoll / myRoll.
    const [rollBreakdown, setRollBreakdown] = useState<{ key: string; breakdown?: SideRoll['breakdown'] } | null>(null);

    // Route the latest roll into the per-side sidebar boxes (mobile) and
    // the breakdown above (desktop). describeRoll decides the side, the
    // box contents and the outcome line for every roll type.
    useEffect(() => {
        if (state.lastRoll == null || !state.lastRollType) return;

        // Determine the halfInning AT THE TIME OF THE ROLL. Half-flips happen
        // atomically with the roll that caused the 3rd out, so if we see a
        // different halfInning than last effect run, the flip just happened
        // and the roll belongs to the previous (pre-flip) half. Update the
        // ref AFTER computing so the next roll has the correct baseline.
        const halfInningAtRoll = prevHalfInningRef.current !== state.halfInning
            ? prevHalfInningRef.current
            : state.halfInning;
        prevHalfInningRef.current = state.halfInning;

        const readout = describeRoll(state, halfInningAtRoll, myRole);
        if (!readout) return;
        const next: SideRoll = {
            label: readout.label, roll: state.lastRoll, color: readout.color,
            triggerKey: rollKey, breakdown: readout.breakdown,
        };
        if (readout.side === myRole) setMyRoll(next);
        else setOppRoll(next);
        setRollBreakdown({ key: rollKey, breakdown: readout.breakdown });
        if (state.lastRollType === 'pitch') {
            // Pitch landed: flip the advantage indicator from AWAITING PITCH
            // to PITCHER/BATTER ADV (gated on pitchThisAtBat below), and clear
            // any stale persistedResult from the previous at-bat so the
            // indicator is the only thing visible until the swing resolves.
            setPitchThisAtBat(true);
            setPersistedResult(null);
        }
        // The outcome line persists across at-bats, is replaced by the next
        // play's result, and is cleared on a half-inning flip.
        if (readout.result) setPersistedResult(readout.result);
        // rollKey is the only dep that matters here — it bumps on every
        // new roll. Other values referenced inside (state.lastPitchTotal,
        // pending* results, team objects) come from the same state update
        // so they're already current at this point. Including them would
        // force re-runs on every render for no benefit.
    }, [rollKey, myRole]); // eslint-disable-line react-hooks/exhaustive-deps

    // An icon changes the outcome without a new roll (K turns a hit into a
    // strikeout; S and HR upgrade one), so the outcome line has to follow
    // iconChangeSequence as well as rollKey. Sits between the half-clear
    // effect and the prevHalfInningRef sync for the same reason the routing
    // effect does: a K for the third out flips the half in this very update,
    // and the line describes — and is tinted for — the half that just ended.
    const iconSeqForResultRef = useRef(state.iconChangeSequence ?? 0);
    useEffect(() => {
        const seq = state.iconChangeSequence ?? 0;
        if (seq === iconSeqForResultRef.current) return;
        iconSeqForResultRef.current = seq;
        if (!state.lastOutcome) return;
        const iWasBatting = (prevHalfInningRef.current === 'top') === (myRole === 'away');
        setPersistedResult(describeOutcome(state.lastOutcome, iWasBatting, state.phase));
    }, [state.iconChangeSequence]); // eslint-disable-line react-hooks/exhaustive-deps

    // A ground-ball decision that rolls nothing (FORCE HOME, LET ADVANCE)
    // settles the play without a new roll, so the routing effect never sees
    // it: follow the ground-ball result instead. Keyed on the choice alone —
    // the next pitch clears the result, so the same choice on a later play
    // still arrives as a change. Such a decision never makes the third out,
    // but the line is tinted for the half it was made in all the same.
    const unrolledGbChoice = state.pendingDpResult && !(state.pendingDpResult.roll > 0)
        ? state.pendingDpResult.choice ?? null
        : null;
    useEffect(() => {
        const iWasBatting = (prevHalfInningRef.current === 'top') === (myRole === 'away');
        const result = describeUnrolledGroundBall(state.pendingDpResult, iWasBatting);
        if (result) setPersistedResult(result);
    }, [unrolledGbChoice]); // eslint-disable-line react-hooks/exhaustive-deps

    // An intentional walk rolls nothing either (the server clears lastRoll),
    // so without this the line kept the previous batter's result. Keyed on
    // the batter it put on base, so back-to-back walks each count.
    const ibbKey = state.lastOutcome === 'IBB' && state.lastRoll == null
        ? `${state.halfInning}-${state.inning}-${battingTeam.currentBatterIndex}`
        : null;
    useEffect(() => {
        if (!ibbKey) return;
        const iWasBatting = (prevHalfInningRef.current === 'top') === (myRole === 'away');
        setPersistedResult({ text: OUTCOME_NAMES.IBB, goodForMe: iWasBatting });
    }, [ibbKey]); // eslint-disable-line react-hooks/exhaustive-deps

    // prevHalfInningRef has to follow EVERY half change, not only the ones
    // that arrive with a roll: a K icon or a declined icon prompt can make
    // the third out with no new roll, and the next half's first pitch would
    // otherwise look like a roll that straddles a flip and be attributed to
    // the half before it. Declared after the routing effect, which must
    // still read the pre-flip half for the update that does the flipping.
    useEffect(() => {
        prevHalfInningRef.current = state.halfInning;
    }, [state.halfInning]);

    // Icon-change soft freeze: when iconChangeSequence increments, freeze the
    // lineup/state for ~700ms so the user sees the icon-driven change before
    // the highlight jumps to the next batter. No dice re-spin.
    const curIconSeq = state.iconChangeSequence ?? 0;
    if (curIconSeq !== prevIconChangeSeqRef.current) {
        prevIconChangeSeqRef.current = curIconSeq;
        if (!animatingRef.current && !iconFreezeRef.current) {
            iconFreezeRef.current = true;
            setIconFreezeActive(true);
            if (iconFreezeTimerRef.current) clearTimeout(iconFreezeTimerRef.current);
            // Ends only the icon hold: a roll that arrived meanwhile keeps
            // the board frozen until its own animation reports back.
            iconFreezeTimerRef.current = setTimeout(() => {
                iconFreezeRef.current = false;
                setIconFreezeActive(false);
            }, 700);
        }
    }
    // Either hold keeps the field, scoreboard and log on the frozen values.
    const boardFrozen = animatingRef.current || iconFreezeRef.current;
    // Runner animation — driven by server-computed movements
    const BASE_ANIM_MS = 1600;
    const [runnerAnims, setRunnerAnims] = useState<RunnerMovement[]>([]);
    const runnerAnimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Update frozen display values when NOT animating
    if (!boardFrozen) {
        frozenRef.current = {
            bases: state.bases, outs: state.outs, score: state.score,
            battingTeam, fieldingTeam,
            homeTeam: state.homeTeam, awayTeam: state.awayTeam,
            icon20UsedThisInning: !!state.icon20UsedThisInning,
            halfInning: state.halfInning, inning: state.inning, phase: state.phase,
        };
    }

    // Consume server-driven movements: wait for dice to finish, then animate
    useEffect(() => {
        if (diceAnimating || pendingMovements.length === 0) return;
        // Start animations from server-computed movements
        const anims = pendingMovements;
        const maxSegments = Math.max(...anims.map(a => a.segments || 1));
        const totalMs = maxSegments * BASE_ANIM_MS;
        setRunnerAnims(anims);
        onMovementsConsumed?.();
        if (runnerAnimTimerRef.current) clearTimeout(runnerAnimTimerRef.current);
        runnerAnimTimerRef.current = setTimeout(() => setRunnerAnims([]), totalMs + 100);
    }, [diceAnimating, pendingMovements]); // eslint-disable-line react-hooks/exhaustive-deps

    // Sound effects — all gated behind !diceAnimating so sounds play after dice settles
    const prevOutcomeRef = useRef(state.lastOutcome);
    // Use content-based keys to avoid re-triggering on new object references
    const dpKey = (d: GameState['pendingDpResult']) => d ? `${d.choice}-${d.roll}-${d.isDP}` : '';
    const ebKey = (e: GameState['pendingExtraBaseResult']) => e ? `${e.runnerId}-${e.roll}-${e.safe}` : '';
    const stKey = (s: GameState['pendingStealResult']) => s ? `${s.runnerId}-${s.roll}-${s.safe}` : '';
    const prevDpKeyRef = useRef(dpKey(state.pendingDpResult));
    const prevEbKeyRef = useRef(ebKey(state.pendingExtraBaseResult));
    const prevStealKeyRef = useRef(stKey(state.pendingStealResult));
    const prevTotalRunsRef = useRef(state.score.home + state.score.away);
    const prevRunIpLossRef = useRef<{ pitcherId: string; loss: number }>({
        pitcherId: pitcher.cardId,
        loss: Math.floor((fieldingTeam.pitcherStats?.[pitcher.cardId]?.r || 0) / 3),
    });
    const prevHalfRef = useRef(state.halfInning);
    const prevInningRef = useRef(state.inning);
    const gameStartedRef = useRef(false);
    useEffect(() => {
        preloadSounds();
        if (!gameStartedRef.current && state.inning >= 1) gameStartedRef.current = true;

        // Everything below waits for dice to finish
        if (diceAnimating) return;


        // At-bat outcome sounds
        if (state.lastOutcome && state.lastOutcome !== prevOutcomeRef.current) {
            const o = state.lastOutcome;
            const wasHit = prevOutcomeRef.current && ['S', 'SPlus', 'DB', 'TR', 'HR'].includes(prevOutcomeRef.current);
            const isUpgrade = wasHit && ['S', 'SPlus', 'DB', 'TR', 'HR'].includes(o);
            if (isUpgrade) {
                if (o === 'HR') { playSound('ssbhomerun'); }
            } else {
                if (o === 'HR') { playSound('ssbhomerun'); }
                else if (['S', 'SPlus', 'DB', 'TR'].includes(o)) playSound('bathitball');
                else if (o === 'SO') playSound('strike-three');
                else if (o === 'GB' || o === 'FB' || o === 'PU') playSound('glove-pop');
                else if (o === 'W') {
                    playSound(state.usedPitcherChart ? 'pitches-that-close' : 'just-a-bit-outside');
                }
            }
        }
        prevOutcomeRef.current = state.lastOutcome;

        // DP / fielding result sounds
        const curDpKey = dpKey(state.pendingDpResult);
        if (state.pendingDpResult && curDpKey !== prevDpKeyRef.current) {
            if (state.pendingDpResult.isDP) playSound('out');
            else if (state.pendingDpResult.choice === 'dp' && !state.pendingDpResult.isDP) playSound('safe');
            else if (state.pendingDpResult.choice === 'hold' && state.pendingDpResult.defenseTotal > state.pendingDpResult.offenseSpeed) playSound('out');
            else if (state.pendingDpResult.choice === 'hold') playSound('safe');
        }
        prevDpKeyRef.current = curDpKey;

        // Extra base result sounds
        const curEbKey = ebKey(state.pendingExtraBaseResult);
        if (state.pendingExtraBaseResult && curEbKey !== prevEbKeyRef.current) {
            playSound(state.pendingExtraBaseResult.safe ? 'safe' : 'out');
        }
        prevEbKeyRef.current = curEbKey;

        // Steal result sounds
        const curStKey = stKey(state.pendingStealResult);
        if (state.pendingStealResult && curStKey !== prevStealKeyRef.current) {
            playSound(state.pendingStealResult.safe ? 'safe' : 'out');
        }
        prevStealKeyRef.current = curStKey;

        // Rack-discipline sound — every 3 runs allowed by current pitcher (-1 effective IP)
        const curRuns = fieldingTeam.pitcherStats?.[pitcher.cardId]?.r || 0;
        const curRunIpLoss = Math.floor(curRuns / 3);
        const prev = prevRunIpLossRef.current;
        if (prev.pitcherId === pitcher.cardId && curRunIpLoss > prev.loss) {
            queueSound('rack-discipline', 300);
        }
        prevRunIpLossRef.current = { pitcherId: pitcher.cardId, loss: curRunIpLoss };

        // Run scored — queue one 'run-scored' per run so grand slams cascade
        const totalRuns = state.score.home + state.score.away;
        const runsDelta = totalRuns - prevTotalRunsRef.current;
        if (runsDelta > 0 && gameStartedRef.current) {
            for (let i = 0; i < runsDelta; i++) {
                queueSound('run-scored', i === 0 ? 200 : 0);
            }
        }
        prevTotalRunsRef.current = totalRuns;
    });

    // Half-inning switch — separate effect runs after main sound effect so queueSound appends
    useEffect(() => {
        if (diceAnimating) return;
        if (prevHalfRef.current !== state.halfInning || prevInningRef.current !== state.inning) {
            if (gameStartedRef.current && !state.isOver) {
                queueSound('switch-sides', 400);
            }
            prevHalfRef.current = state.halfInning;
            prevInningRef.current = state.inning;
        }
    }, [state.halfInning, state.inning, diceAnimating, state.isOver]);

    // Frozen display values for field visuals during dice animation
    const displayBases = frozenRef.current.bases;
    const displayOuts = frozenRef.current.outs;
    const displayScore = frozenRef.current.score;
    const displayTeam = frozenRef.current.battingTeam;
    const displayFieldingTeam = frozenRef.current.fieldingTeam;
    const displayHomeTeam = frozenRef.current.homeTeam;
    const displayAwayTeam = frozenRef.current.awayTeam;
    const displayIcon20Used = frozenRef.current.icon20UsedThisInning;
    const displayHalfInning = frozenRef.current.halfInning;
    const displayInning = frozenRef.current.inning;
    const displayPhase = frozenRef.current.phase;
    // Treat the game as "over for display purposes" only once the final
    // dice roll has settled — otherwise the field clears before the last
    // play's animation plays out. Controls (buttons etc.) still use
    // state.isOver directly; they're gated by diceAnimating elsewhere.
    const displayIsOver = state.isOver && !diceAnimating && !iconFreezeActive;

    // Freeze the running game log while dice is animating or icon-soft-freeze
    // is active so new log entries don't spoil the result before the dice
    // settles. Uses the freeze refs (set synchronously in the same render the
    // freeze begins) instead of React state which lags one render behind.
    const displayedLogLenRef = useRef(state.gameLog?.length || 0);
    if (!boardFrozen) {
        displayedLogLenRef.current = state.gameLog?.length || 0;
    }
    const displayedGameLog = (state.gameLog || []).slice(0, displayedLogLenRef.current);
    // Batter and pitcher use frozen teams so they don't swap during animation
    const displayBatter = displayTeam.lineup[displayTeam.currentBatterIndex] || batter;
    const displayPitcher = displayFieldingTeam.pitcher || pitcher;
    // Frozen IP/fatigue display — uses frozen fielding team and inning
    const {
        effectiveIp: dEffectiveIp, inningsPitching: dInningsPitching, penalty: dFatiguePenalty,
    } = getPitcherFatigue(displayFieldingTeam, displayInning);
    const dFatigueActive = dInningsPitching > dEffectiveIp;
    const animTargets = new Set(runnerAnims.map(a => a.toBase));
    const animSources = new Set(runnerAnims.map(a => a.fromBase));
    const getRunner = (base: 'first' | 'second' | 'third'): PlayerSlot | null => {
        // Hide card at destination during animation, and at source for out animations
        if (animTargets.has(base) || animSources.has(base)) return null;
        const id = displayBases[base];
        if (!id) return null;
        return displayTeam.lineup.find(p => p.cardId === id) || null;
    };
    const runner1 = getRunner('first');
    const runner2 = getRunner('second');
    const runner3 = getRunner('third');

    // Matchup for the dice panel's pitch readout: the one captured with the
    // pitch while the panel is still showing that pitch (see
    // pitchMatchupRef), otherwise live state (first render after a reload).
    const pitchMatchup = pitchMatchupRef.current;
    const dicePitch = (state.lastRollType === 'pitch' || state.lastRollType === 'swing')
        && pitchMatchup
        && pitchMatchup.pitchRoll === state.lastPitchRoll
        && pitchMatchup.pitchTotal === state.lastPitchTotal
        ? pitchMatchup
        : { control: pitcher.control || 0, rpBonus: state.controlModifier || 0, onBase: batter.onBase, iAmBatting };
    // The mobile advantage indicator is held back until the dice settle, so
    // it must be tinted for the half still on display, not the live one.
    const iAmBattingOnDisplay = (displayHalfInning === 'top') === (myRole === 'away');

    if (isMobile) {
        return (
            <div className="game-board-wrap gb-m-wrap">
                {/* Modals + tooltips + overlays — same content as desktop, all
                    use position: fixed/absolute with explicit z-index so DOM
                    order doesn't affect stacking. */}
                {hoveredPlayer && <CardTooltip card={playerSlotToCard(hoveredPlayer)} onClose={closeTooltip} />}
                {showAwayBullpen && <BullpenPanel team={state.awayTeam} side="away" myRole={myRole} onClose={() => setShowAwayBullpen(false)} onHover={handlePlayerHover} onLeave={handlePlayerLeave} />}
                {showHomeBullpen && <BullpenPanel team={state.homeTeam} side="home" myRole={myRole} onClose={() => setShowHomeBullpen(false)} onHover={handlePlayerHover} onLeave={handlePlayerLeave} />}
                {subPanelTab !== null && isMyTurn && (
                    <SubstitutionModal state={state} myRole={myRole} onAction={onAction} initialTab={subPanelTab} onClose={() => setSubPanelTab(null)} />
                )}
                {displayPhase === 'defense_setup' && state.phase === 'defense_setup' && (
                    <DefenseSetupModal state={state} myRole={myRole} isMyTurn={isMyTurn} onAction={onAction}
                        onToggleBoxScore={() => setShowStats(s => !s)} onToggleLog={() => setShowFullLog(s => !s)}
                        onToggleDiceRolls={() => setShowDiceRolls(s => !s)} onExit={onExit} />
                )}
                <GameToast gameLog={state.gameLog} diceAnimating={diceAnimating} myRole={myRole} />
                {/* The log, dice-roll and box-score overlays read the frozen
                    log and teams, like the board behind them: live ones
                    would show a roll's result while its die is still
                    spinning. */}
                {showFullLog && <GameLogOverlay follow gameLog={displayedGameLog} onClose={() => setShowFullLog(false)} />}
                {showDiceRolls && <DiceRollsOverlay gameLog={displayedGameLog} homeName={homeName} awayName={awayName} myRole={myRole} onClose={() => setShowDiceRolls(false)} />}
                {showStats && (
                    <div className="overlay-panel box-score-panel">
                        <div className="overlay-panel-header">
                            <span className="overlay-panel-title">BOX SCORE</span>
                            <button className="overlay-close" onClick={() => setShowStats(false)}>CLOSE</button>
                        </div>
                        <div className="overlay-panel-body" style={{ overflowX: 'auto' }}>
                            <BoxScore awayTeam={displayAwayTeam} homeTeam={displayHomeTeam} awayName={awayName} homeName={homeName} />
                        </div>
                    </div>
                )}

                {/* Mobile menu popup — the four affordances that used to live
                    in the top bar (BOX SCORE / LOG / DICE ROLLS / EXIT GAME).
                    Tap the menu button in the scoreboard row to open. */}
                {menuOpen && (
                    <div className="gb-m-menu-overlay" onClick={() => setMenuOpen(false)}>
                        <div className="gb-m-menu-sheet" onClick={(e) => e.stopPropagation()}>
                            <button className="gb-m-menu-close" onClick={() => setMenuOpen(false)} aria-label="Close">&#x2715;</button>
                            {seriesInfo && (
                                <div className="gb-m-menu-series">
                                    <div className="gb-m-menu-series-game">Game {seriesInfo.gameNumber}/{seriesInfo.bestOf}</div>
                                    {/* Away first, as on the scoreboard. */}
                                    <div className="gb-m-menu-series-score">
                                        <span title={awayName}>{awayName}{myRole === 'away' && ' (you)'}</span>
                                        <span> {seriesInfo.awayWins}{'–'}{seriesInfo.homeWins} </span>
                                        <span title={homeName}>{homeName}{myRole === 'home' && ' (you)'}</span>
                                    </div>
                                </div>
                            )}
                            <button className="gb-m-menu-btn" onClick={() => { setShowStats(true); setMenuOpen(false); }}>BOX SCORE</button>
                            <button className="gb-m-menu-btn" onClick={() => { setShowFullLog(true); setMenuOpen(false); }}>GAME LOG</button>
                            <button className="gb-m-menu-btn" onClick={() => { setShowDiceRolls(true); setMenuOpen(false); }}>DICE ROLLS</button>
                            <button className="gb-m-menu-btn gb-m-menu-btn-exit" onClick={() => { setMenuOpen(false); onExit?.(); }}>EXIT GAME</button>
                        </div>
                    </div>
                )}

                {/* Frozen teams and game-over flag, like every other value
                    here: the per-inning cells read team.runsPerInning, and
                    live teams would show a run before the dice settle. */}
                <Scoreboard
                    layout="html"
                    awayTeam={displayAwayTeam}
                    homeTeam={displayHomeTeam}
                    awayName={awayName}
                    homeName={homeName}
                    innings={innings}
                    displayInning={displayInning}
                    displayHalfInning={displayHalfInning}
                    displayScore={displayScore}
                    displayOuts={displayOuts}
                    isOver={displayIsOver}
                    onMenuClick={() => setMenuOpen(true)}
                />

                {/* Opponent strip — above the diamond. Sandwiches the diamond
                    between the two teams so the on-field perspective matches:
                    opponent's hitters at top, my hitters at bottom. */}
                <LineupPanel
                    layout="html"
                    team={myRole === 'home' ? displayAwayTeam : displayHomeTeam}
                    panelX={0}
                    isHome={myRole !== 'home'}
                    teamName={myRole === 'home' ? awayName : homeName}
                    displayHalfInning={displayHalfInning}
                    displayInning={displayInning}
                    displayIcon20Used={displayIcon20Used}
                    onPlayerHover={handlePlayerHover}
                    onPlayerLeave={handlePlayerLeave}
                    bullpenOpen={myRole === 'home' ? showAwayBullpen : showHomeBullpen}
                    onToggleBullpen={() => myRole === 'home' ? setShowAwayBullpen(!showAwayBullpen) : setShowHomeBullpen(!showHomeBullpen)}
                />

                {/* Diamond + right sidebar (opp bench btn / opp pitcher /
                    my pitcher / my bench btn) — sandwiched between the two
                    lineup strips. The sidebar holds the per-team pitcher
                    cards and bullpen toggles, freeing up the strips to use
                    full row width for 9 batter cells. */}
                <div className="gb-m-diamond-row">
                    <div className="gb-m-diamond-svg-wrap">
                        <svg className="gb-m-diamond-svg" viewBox="360 145 545 620" preserveAspectRatio="xMidYMid meet">
                            <Diamond
                                runner1={runner1}
                                runner2={runner2}
                                runner3={runner3}
                                pitcher={displayPitcher}
                                batter={
                                    diceAnimating ? displayBatter :
                                    (runnerAnims.length === 0 &&
                                     pendingMovements.length === 0 &&
                                     !["extra_base_offer","extra_base"].includes(state.phase))
                                        ? displayBatter : null
                                }
                                displayPhase={displayPhase}
                                displayIsOver={displayIsOver}
                                inningsPitching={dInningsPitching}
                                effectiveIp={dEffectiveIp}
                                fatigueActive={dFatigueActive}
                                fatiguePenalty={dFatiguePenalty}
                                onPlayerHover={handlePlayerHover}
                                onPlayerLeave={handlePlayerLeave}
                            />
                            {runnerAnims.map(anim => (
                                <RunnerAnimOverlay key={runnerAnimKey(anim)} anim={anim} baseCoords={BASE_COORDS} baseAnimMs={BASE_ANIM_MS} />
                            ))}
                        </svg>
                    </div>
                    <aside className="gb-m-side">
                        {/* Top row: opp roll on the left, opp pitcher card on
                            the right. */}
                        <div className="gb-m-side-top">
                            <MobileRollBox roll={oppRoll} onSpinComplete={handleDiceComplete}/>
                            <div className="gb-m-side-pcol">
                                <SidebarPitcher
                                    team={myRole === 'home' ? displayAwayTeam : displayHomeTeam}
                                    isFielding={myRole === 'home' ? displayHalfInning === 'bottom' : displayHalfInning === 'top'}
                                    displayInning={displayInning}
                                    displayIcon20Used={displayIcon20Used}
                                    onHover={handlePlayerHover}
                                    onLeave={handlePlayerLeave}
                                />
                            </div>
                        </div>
                        {/* Middle row: the result box under the roll boxes,
                            and the two BENCH / PEN toggles under the pitcher
                            column, each next to its own team's pitcher. The
                            toggles used to sit above / below the pitcher
                            cards, which left the result box ~25px for its
                            two lines.
                            Result box — two stacked
                            lines. Top: pitch advantage indicator (gated on
                            displayPitchThisAtBat, the dice-settle-deferred
                            mirror of pitchThisAtBat; reset on at-bat
                            change). Bottom: displayPersistedResult — the
                            same deferred mirror of persistedResult.
                            Reading the display mirrors here means the
                            box doesn't visually flip until the dice has
                            finished spinning, matching the freeze-then-
                            update rhythm the rest of the board uses. */}
                        {(() => {
                            const haveAdv = displayPitchThisAtBat
                                && state.usedPitcherChart != null;
                            let advLabel: string;
                            let advKind: 'awaiting' | 'good' | 'bad';
                            if (!haveAdv) {
                                advLabel = 'AWAITING PITCH';
                                advKind = 'awaiting';
                            } else {
                                const pitcherAdv = !!state.usedPitcherChart;
                                advLabel = pitcherAdv ? 'PITCHER ADV' : 'BATTER ADV';
                                advKind = (pitcherAdv === !iAmBattingOnDisplay) ? 'good' : 'bad';
                            }
                            return (
                                <div className="gb-m-side-mid">
                                    <MobileResultBox
                                        advLabel={advLabel}
                                        advKind={advKind}
                                        result={displayPersistedResult}
                                    />
                                    <div className="gb-m-side-pens">
                                        <button className="gb-m-sb-btn" onClick={() => myRole === 'home' ? setShowAwayBullpen(!showAwayBullpen) : setShowHomeBullpen(!showHomeBullpen)}>
                                            <span className="whose">OPP</span>
                                            <span>BENCH</span>
                                            <span>PEN</span>
                                        </button>
                                        <button className="gb-m-sb-btn" onClick={() => myRole === 'home' ? setShowHomeBullpen(!showHomeBullpen) : setShowAwayBullpen(!showAwayBullpen)}>
                                            <span className="whose">MY</span>
                                            <span>BENCH</span>
                                            <span>PEN</span>
                                        </button>
                                    </div>
                                </div>
                            );
                        })()}
                        {/* Bottom row: my roll on the left, my pitcher card on
                            the right. */}
                        <div className="gb-m-side-bot">
                            <MobileRollBox roll={myRoll} onSpinComplete={handleDiceComplete}/>
                            <div className="gb-m-side-pcol">
                                <SidebarPitcher
                                    team={myRole === 'home' ? displayHomeTeam : displayAwayTeam}
                                    isFielding={myRole === 'home' ? displayHalfInning === 'top' : displayHalfInning === 'bottom'}
                                    displayInning={displayInning}
                                    displayIcon20Used={displayIcon20Used}
                                    onHover={handlePlayerHover}
                                    onLeave={handlePlayerLeave}
                                />
                            </div>
                        </div>
                    </aside>
                </div>

                {/* My team strip — below the diamond. */}
                <LineupPanel
                    layout="html"
                    team={myRole === 'home' ? displayHomeTeam : displayAwayTeam}
                    panelX={0}
                    isHome={myRole === 'home'}
                    teamName={myRole === 'home' ? homeName : awayName}
                    displayHalfInning={displayHalfInning}
                    displayInning={displayInning}
                    displayIcon20Used={displayIcon20Used}
                    onPlayerHover={handlePlayerHover}
                    onPlayerLeave={handlePlayerLeave}
                    bullpenOpen={myRole === 'home' ? showHomeBullpen : showAwayBullpen}
                    onToggleBullpen={() => myRole === 'home' ? setShowHomeBullpen(!showHomeBullpen) : setShowAwayBullpen(!showAwayBullpen)}
                />

                {/* Bottom action bar — full-width, fixed height. Dice and
                    advantage indicator moved into the sidebar; this bar is
                    now action buttons only, big tap targets. */}
                <div className="gb-m-action-bar">
                    <div className="gb-m-action-bar-actions">
                        <ActionButtons
                            layout="html"
                            state={state}
                            myRole={myRole}
                            isMyTurn={isMyTurn && !diceAnimating}
                            onAction={onAction}
                            battingTeam={battingTeam}
                            fieldingTeam={fieldingTeam}
                            hasRunners={hasRunners}
                            outcomeNames={OUTCOME_NAMES}
                            onShowSubPanel={(tab) => setSubPanelTab(tab)}
                            seriesStatus={seriesInfo
                                ? (Math.max(seriesInfo.homeWins, seriesInfo.awayWins) > seriesInfo.bestOf / 2
                                   ? 'complete' : 'in-progress')
                                : undefined}
                            diceAnimating={diceAnimating}
                            myReadyForNext={myReadyForNext}
                            oppReadyForNext={oppReadyForNext}
                            onToggleReadyForNext={onToggleReadyForNext}
                            oppName={myRole === 'home' ? awayName : homeName}
                            onExit={onExit}
                            onShowBoxScore={() => setShowStats(true)}
                            recentLog={displayedGameLog.slice(-3)}
                            opponentDisconnected={opponentDisconnected}
                        />
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="game-board-wrap">
            {/* ====== TOOLTIP ====== */}
            {hoveredPlayer && <CardTooltip card={playerSlotToCard(hoveredPlayer)} />}

            {/* Bullpen/Sub panels (HTML overlays) */}
            {showAwayBullpen && <BullpenPanel team={state.awayTeam} side="away" myRole={myRole} onClose={() => setShowAwayBullpen(false)} onHover={handlePlayerHover} onLeave={handlePlayerLeave} />}
            {showHomeBullpen && <BullpenPanel team={state.homeTeam} side="home" myRole={myRole} onClose={() => setShowHomeBullpen(false)} onHover={handlePlayerHover} onLeave={handlePlayerLeave} />}
            {subPanelTab !== null && isMyTurn && (
                <SubstitutionModal
                    state={state}
                    myRole={myRole}
                    onAction={onAction}
                    initialTab={subPanelTab}
                    onClose={() => setSubPanelTab(null)}
                />
            )}
            {/* Wait for the play animation to finish before opening the half-
                inning defense modal — gating on displayPhase (frozen) instead
                of state.phase keeps the modal from popping up while the 3rd
                out is still being animated. */}
            {displayPhase === 'defense_setup' && state.phase === 'defense_setup' && (
                <DefenseSetupModal
                    state={state}
                    myRole={myRole}
                    isMyTurn={isMyTurn}
                    onAction={onAction}
                    onToggleBoxScore={() => setShowStats(s => !s)}
                    onToggleLog={() => setShowFullLog(s => !s)}
                    onToggleDiceRolls={() => setShowDiceRolls(s => !s)}
                    onExit={onExit}
                />
            )}

            <svg viewBox="0 0 1400 950" className="game-board-svg">
                <defs>
                    <linearGradient id="goldGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#f0c840"/><stop offset="45%" stopColor="#d4a018"/><stop offset="100%" stopColor="#a07808"/></linearGradient>
                    <linearGradient id="navyGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#1e42a0"/><stop offset="100%" stopColor="#060e2a"/></linearGradient>
                    <linearGradient id="redGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#d42020"/><stop offset="100%" stopColor="#7a0808"/></linearGradient>
                    <linearGradient id="panelBg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#0c1e3a"/><stop offset="100%" stopColor="#060f1e"/></linearGradient>
                    <linearGradient id="scoreBg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#0e2248"/><stop offset="100%" stopColor="#07101e"/></linearGradient>
                    <linearGradient id="botBg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#0a1832"/><stop offset="100%" stopColor="#050c1a"/></linearGradient>
                    <filter id="dropShadow" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="2" dy="3" stdDeviation="4" floodColor="rgba(0,0,0,0.7)"/></filter>
                    <filter id="cardGlow" x="-80%" y="-80%" width="260%" height="260%"><feDropShadow dx="0" dy="0" stdDeviation="5" floodColor="rgba(255,255,210,0.4)"/></filter>
                </defs>

                <rect width="1400" height="950" fill="#050c1a"/>
                {/* Gold border around entire game board */}
                <rect x="0" y="0" width="1400" height="950" fill="none" stroke="#d4a018" strokeWidth="3"/>

                {/* ====== TOP BAR (y=0..80) ====== */}
                <rect x="0" y="0" width="1400" height={TOP} fill="url(#scoreBg)" stroke="#d4a018" strokeWidth="2" rx="0"/>

                {/* Top-bar controls: EXIT, series indicator, BOX SCORE toggle */}
                <TopBarControls
                    seriesInfo={seriesInfo}
                    homeName={homeName}
                    awayName={awayName}
                    showStats={showStats}
                    onToggleStats={() => setShowStats(!showStats)}
                    onExit={onExit}
                />

                {/* Centered scoreboard + outs. Frozen teams and game-over
                    flag: the per-inning cells read team.runsPerInning, and
                    live teams would show a run before the dice settle. */}
                <Scoreboard
                    awayTeam={displayAwayTeam}
                    homeTeam={displayHomeTeam}
                    awayName={awayName}
                    homeName={homeName}
                    innings={innings}
                    displayInning={displayInning}
                    displayHalfInning={displayHalfInning}
                    displayScore={displayScore}
                    displayOuts={displayOuts}
                    isOver={displayIsOver}
                />


                <line x1="0" y1={TOP} x2="1400" y2={TOP} stroke="#d4a018" strokeWidth="1.5"/>

                {/* ====== LEFT PANEL — AWAY (x=0..360, y=52..748) ====== */}
                <LineupPanel
                    team={displayAwayTeam}
                    panelX={0}
                    isHome={false}
                    teamName={awayName}
                    displayHalfInning={displayHalfInning}
                    displayInning={displayInning}
                    displayIcon20Used={displayIcon20Used}
                    onPlayerHover={handlePlayerHover}
                    onPlayerLeave={handlePlayerLeave}
                    bullpenOpen={showAwayBullpen}
                    onToggleBullpen={() => setShowAwayBullpen(!showAwayBullpen)}
                />

                {/* ====== RIGHT PANEL — HOME (x=1040..1400, y=52..748) ====== */}
                <LineupPanel
                    team={displayHomeTeam}
                    panelX={HX}
                    isHome={true}
                    teamName={homeName}
                    displayHalfInning={displayHalfInning}
                    displayInning={displayInning}
                    displayIcon20Used={displayIcon20Used}
                    onPlayerHover={handlePlayerHover}
                    onPlayerLeave={handlePlayerLeave}
                    bullpenOpen={showHomeBullpen}
                    onToggleBullpen={() => setShowHomeBullpen(!showHomeBullpen)}
                />

                <Diamond
                    runner1={runner1}
                    runner2={runner2}
                    runner3={runner3}
                    pitcher={displayPitcher}
                    batter={
                        diceAnimating ? displayBatter :
                        (runnerAnims.length === 0 &&
                         pendingMovements.length === 0 &&
                         !["extra_base_offer","extra_base"].includes(state.phase))
                            ? displayBatter : null
                    }
                    displayPhase={displayPhase}
                    displayIsOver={displayIsOver}
                    inningsPitching={dInningsPitching}
                    effectiveIp={dEffectiveIp}
                    fatigueActive={dFatigueActive}
                    fatiguePenalty={dFatiguePenalty}
                    onPlayerHover={handlePlayerHover}
                    onPlayerLeave={handlePlayerLeave}
                />

                {/* Panel / diamond border lines */}
                <line x1={DX} y1={MAIN_TOP} x2={DX} y2={MAIN_BOT} stroke="#d4a018" strokeWidth="1.5"/>
                <line x1={HX} y1={MAIN_TOP} x2={HX} y2={MAIN_BOT} stroke="#d4a018" strokeWidth="1.5"/>

                {/* Animated runner overlay — CSS transition via foreignObject */}
                {runnerAnims.map(anim => (
                    <RunnerAnimOverlay key={runnerAnimKey(anim)} anim={anim} baseCoords={BASE_COORDS} baseAnimMs={BASE_ANIM_MS} />
                ))}

                {/* ====== BOTTOM BAR (y=750..948) ====== */}
                <line x1="0" y1={BOT_Y} x2="1400" y2={BOT_Y} stroke="#d4a018" strokeWidth="2"/>
                <rect x="0" y={BOT_Y} width="1400" height={948 - BOT_Y} fill="url(#botBg)"/>

                {/* Section dividers */}
                <line x1="820" y1={BOT_Y + 2} x2="820" y2="946" stroke="#d4a01840" strokeWidth="1"/>
                <line x1="1180" y1={BOT_Y + 2} x2="1180" y2="946" stroke="#d4a01840" strokeWidth="1"/>

                {/* ACTION BUTTONS (left 55%) */}
                <ActionButtons
                    state={state}
                    myRole={myRole}
                    isMyTurn={isMyTurn && !diceAnimating}
                    onAction={onAction}
                    battingTeam={battingTeam}
                    fieldingTeam={fieldingTeam}
                    hasRunners={hasRunners}
                    outcomeNames={OUTCOME_NAMES}
                    onShowSubPanel={(tab) => setSubPanelTab(tab)}
                    seriesStatus={seriesInfo
                        ? (Math.max(seriesInfo.homeWins, seriesInfo.awayWins) > seriesInfo.bestOf / 2
                           ? 'complete' : 'in-progress')
                        : undefined}
                    diceAnimating={diceAnimating}
                    myReadyForNext={myReadyForNext}
                    oppReadyForNext={oppReadyForNext}
                    onToggleReadyForNext={onToggleReadyForNext}
                    oppName={myRole === 'home' ? awayName : homeName}
                    onExit={onExit}
                    opponentDisconnected={opponentDisconnected}
                />

                {/* DICE SECTION (26%: x=820..1180) — spinner + settled display */}
                {/* Persist dice/results between half-innings so the last play is visible */}
                {state.lastRoll && state.lastRollType && state.phase !== 'sp_roll' && (
                    <DiceSpinner
                        cx={1000} botY={BOT_Y}
                        roll={state.lastRoll} rollType={resolveRollType(state) ?? state.lastRollType}
                        triggerKey={rollKey}
                        onAnimationComplete={handleDiceComplete}
                        pitchRoll={state.lastPitchRoll}
                        pitchControl={dicePitch.control}
                        fatiguePenalty={state.fatiguePenalty || 0}
                        controlModifier={state.lastPitchControlMod || 0}
                        rpBonus={dicePitch.rpBonus}
                        pitchTotal={state.lastPitchTotal}
                        batterOnBase={dicePitch.onBase}
                        usedPitcherChart={state.usedPitcherChart}
                        swingRoll={state.lastSwingRoll}
                        iAmBatting={dicePitch.iAmBatting}
                        breakdown={rollBreakdown?.key === rollKey ? rollBreakdown.breakdown : undefined}
                        outcome={displayPersistedResult}
                    />
                )}

                {/* RUNNING GAME LOG (right 16%: x=1180..1400) */}
                <GameLogFooter
                    x={1182}
                    y={BOT_Y + 2}
                    width={216}
                    height={948 - BOT_Y - 4}
                    displayedGameLog={displayedGameLog}
                    onShowDiceRolls={() => setShowDiceRolls(true)}
                    onShowFullLog={() => setShowFullLog(true)}
                />
            </svg>

            {/* Toast notifications */}
            <GameToast gameLog={state.gameLog} diceAnimating={diceAnimating} myRole={myRole} />

            {/* Frozen log and teams, as on mobile: see there. */}
            {showFullLog && <GameLogOverlay follow gameLog={displayedGameLog} onClose={() => setShowFullLog(false)} />}
            {showDiceRolls && (
                <DiceRollsOverlay
                    gameLog={displayedGameLog}
                    homeName={homeName}
                    awayName={awayName}
                    myRole={myRole}
                    onClose={() => setShowDiceRolls(false)}
                />
            )}

            {showStats && (
                <div className="overlay-panel box-score-panel">
                    <div className="overlay-panel-header">
                        <span className="overlay-panel-title">BOX SCORE</span>
                        <button className="overlay-close" onClick={() => setShowStats(false)}>CLOSE</button>
                    </div>
                    <div className="overlay-panel-body" style={{ overflowX: 'auto' }}>
                        <BoxScore awayTeam={displayAwayTeam} homeTeam={displayHomeTeam} awayName={awayName} homeName={homeName} />
                    </div>
                </div>
            )}
        </div>
    );
}
