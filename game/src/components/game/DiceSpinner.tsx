import { useState, useEffect, useRef } from 'react';
import { playSound } from '../../lib/sounds';
import type { RollType } from '../../engine/gameEngine';

/** Header above the die for each roll type. */
const ROLL_LABELS: Record<RollType, string> = {
    sp: 'SP',
    pitch: 'PITCH',
    swing: 'SWING',
    fielding: 'FIELDING',
    extra_base: 'OF THROW',
    steal: 'CATCHER THROW',
    bunt: 'BUNT',
};

interface DiceSpinnerProps {
    cx: number;
    botY: number;
    roll: number | null;
    rollType: RollType | null;
    triggerKey: string;
    onAnimationComplete?: () => void;
    pitchRoll?: number;
    pitchControl?: number;
    fatiguePenalty?: number;
    controlModifier?: number;
    pitchTotal?: number;
    batterOnBase?: number;
    usedPitcherChart?: boolean;
    swingRoll?: number;
    /** True if this client is the batting team */
    iAmBatting?: boolean;
    /** "svg" (default) renders inside the parent game-board SVG using the
     *  cx/botY props as positioning anchors. "html" renders a compact flex
     *  row of HTML elements (cx/botY ignored). */
    layout?: 'svg' | 'html';
}

const SPIN_DURATION = 900;
const SETTLE_PAUSE = 600;
/** Time from a new roll arriving to onAnimationComplete. */
export const DICE_ANIMATION_MS = SPIN_DURATION + SETTLE_PAUSE;

function D20Hex({ x, y, r, value, color, spinning }: { x: number; y: number; r: number; value: number; color: string; spinning: boolean }) {
    // Regular hexagon (flat-top) — 6 points
    const pts = Array.from({ length: 6 }, (_, i) => {
        const angle = (Math.PI / 3) * i - Math.PI / 6; // start at -30deg for flat top
        return `${x + r * Math.cos(angle)},${y + r * Math.sin(angle)}`;
    }).join(' ');
    return (
        <g>
            <polygon
                points={pts}
                fill="#040c1a" stroke={spinning ? '#888' : color} strokeWidth="2.5" strokeLinejoin="round"
            >
                {spinning && <animate attributeName="stroke" values={`${color};#fff;${color}`} dur="0.3s" repeatCount="indefinite" />}
            </polygon>
            <text x={x} y={y + r * 0.28} textAnchor="middle" fontSize={r * 0.85}
                fill={spinning ? '#aaa' : 'white'} fontWeight="normal" fontFamily="Impact">{value}</text>
        </g>
    );
}

/** Build a linear equation string for pitch: "20 + 6(C) - 1(F) + 3(20) = 28" */
function buildPitchEquation(roll: number, ctrl: number, fatigue: number, iconMod: number, total: number) {
    let eq = `${roll} + ${ctrl}(C)`;
    if (fatigue > 0) eq += ` \u2212 ${fatigue}(F)`;
    if (iconMod > 0) eq += ` + ${iconMod}(I)`;
    eq += ` = ${total}`;
    return eq;
}

export default function DiceSpinner({
    cx, botY, roll, rollType, triggerKey,
    onAnimationComplete,
    pitchRoll, pitchControl = 0, fatiguePenalty = 0, controlModifier = 0,
    pitchTotal, batterOnBase, usedPitcherChart, swingRoll,
    iAmBatting = false,
    layout = 'svg',
}: DiceSpinnerProps) {
    const [displayValue, setDisplayValue] = useState<number>(roll || 1);
    const [spinning, setSpinning] = useState(false);
    const [settled, setSettled] = useState(true);
    // Read when the timer fires, so the effect below restarts for a new roll
    // only — not because the parent handed over a new function.
    const onCompleteRef = useRef(onAnimationComplete);
    onCompleteRef.current = onAnimationComplete;

    // The board stays frozen until onAnimationComplete runs, so a spin must
    // never be cancelled without being started again. Each run owns its
    // timers and its cleanup cancels exactly those; there is deliberately no
    // "already spun this key" guard, because a cleanup followed by a re-run
    // for the same roll (StrictMode's mount check, a remount) would then
    // skip the restart and leave the completion cancelled for good.
    useEffect(() => {
        if (!roll) return;
        setSpinning(true);
        setSettled(false);
        playSound('dice-roll');
        const flicker = setInterval(() => {
            setDisplayValue(Math.floor(Math.random() * 20) + 1);
        }, 50);
        const settle = setTimeout(() => {
            clearInterval(flicker);
            setDisplayValue(roll);
            setSettled(true);
        }, SPIN_DURATION);
        const done = setTimeout(() => {
            setSpinning(false);
            onCompleteRef.current?.();
        }, DICE_ANIMATION_MS);
        return () => {
            clearInterval(flicker);
            clearTimeout(settle);
            clearTimeout(done);
        };
    }, [triggerKey, roll]);

    useEffect(() => {
        if (!spinning && roll) setDisplayValue(roll);
    }, [roll, spinning]);

    if (!roll || !rollType) return null;

    const isPitch = rollType === 'pitch';
    const isSwing = rollType === 'swing';
    const hasPitchData = (pitchRoll ?? 0) > 0;
    const hasSwingData = (swingRoll ?? 0) > 0;
    const showDual = isSwing && settled && !spinning && hasPitchData && hasSwingData;

    // User-perspective colors: green = my action, red = opponent's action
    const pitchColor = iAmBatting ? '#e94560' : '#4ade80';  // pitcher's action: red if I'm batting, green if I'm pitching
    const swingColor = iAmBatting ? '#4ade80' : '#e94560';  // batter's action: green if I'm batting, red if I'm pitching
    // Pitch, swing and bunt belong to one side of the matchup; the defensive
    // throws share the neutral fielding blue.
    const rollColor = (type: RollType) => {
        switch (type) {
            case 'pitch': return pitchColor;
            case 'swing': case 'bunt': return swingColor;
            case 'fielding': case 'extra_base': case 'steal': return '#60a5fa';
            default: return '#d4a018';
        }
    };

    const color = rollColor(rollType);
    // A roll type this build doesn't know still gets a die and a readable header.
    const label = ROLL_LABELS[rollType] ?? String(rollType).toUpperCase();

    // Advantage colors: green = good for this user, red = bad
    // Pitcher chart = pitcher advantage (good for fielding team)
    // Batter chart = hitter advantage (good for batting team)
    const pitcherAdvantage = usedPitcherChart === true;
    const advantageText = pitcherAdvantage ? 'PITCHER ADVANTAGE' : 'HITTER ADVANTAGE';
    // Green if advantage is for me
    const advantageGreen = pitcherAdvantage ? !iAmBatting : iAmBatting;
    const advantageColor = advantageGreen ? '#4ade80' : '#e94560';

    // Advantage bar: full width of dice section at bottom, solid color, white text
    const advH = 32;
    const advY = botY + 178 - advH - 4; // 4px from bottom edge

    // ============ HTML mobile mode ============
    if (layout === 'html') {
        const dieClass = (c: string) => c === '#e94560' ? 'red' : c === '#4ade80' ? 'green' : c === '#60a5fa' ? 'blue' : 'gold';
        return (
            <div className="gb-m-dice-inner">
                <div className="gb-m-dice-row">
                    {showDual ? (
                        <>
                            <div className="gb-m-die-cell">
                                <div className="gb-m-die-label" style={{ color: pitchColor }}>PITCH</div>
                                <div className={`gb-m-die ${dieClass(pitchColor)}`}>{pitchRoll}</div>
                            </div>
                            <div className="gb-m-die-eq">
                                <div>{buildPitchEquation(pitchRoll!, pitchControl, fatiguePenalty, controlModifier, pitchTotal!)}</div>
                                <div>vs OB {batterOnBase}</div>
                            </div>
                            <div className="gb-m-die-cell">
                                <div className="gb-m-die-label" style={{ color: swingColor }}>SWING</div>
                                <div className={`gb-m-die ${dieClass(swingColor)}`}>{swingRoll}</div>
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="gb-m-die-cell">
                                <div className="gb-m-die-label" style={{ color }}>{label}</div>
                                <div className={`gb-m-die ${dieClass(color)}${spinning && !settled ? ' spinning' : ''}`}>{displayValue}</div>
                            </div>
                            {isPitch && settled && !spinning && hasPitchData && (
                                <div className="gb-m-die-eq">
                                    <div>{buildPitchEquation(pitchRoll!, pitchControl, fatiguePenalty, controlModifier, pitchTotal!)}</div>
                                    <div>vs OB {batterOnBase}</div>
                                </div>
                            )}
                        </>
                    )}
                </div>
                {((isPitch && settled && !spinning && hasPitchData) || (isSwing && settled && !spinning)) && (
                    <div className={`gb-m-die-adv ${advantageGreen ? 'green' : 'red'}`}>{advantageText}</div>
                )}
            </div>
        );
    }
    // ============ END HTML mode ============

    // ======== DUAL PITCH + SWING LAYOUT (side by side) ========
    if (showDual) {
        const dieR = 26;
        const dieY = botY + 56;
        const pitchCX = cx - 85;
        const swingCX = cx + 85;

        const equation = buildPitchEquation(pitchRoll!, pitchControl, fatiguePenalty, controlModifier, pitchTotal!);

        return (
            <g>
                {/* Pitch column (left) */}
                <text x={pitchCX} y={botY + 18} textAnchor="middle" fontSize="16" fill={pitchColor}
                    fontWeight="normal" fontFamily="Impact" letterSpacing="1">PITCH</text>
                <D20Hex x={pitchCX} y={dieY} r={dieR} value={pitchRoll!} color={pitchColor} spinning={false} />
                {/* Equation below die */}
                <text x={pitchCX} y={dieY + dieR + 16} textAnchor="middle" fontSize="13" fill="#ddd" fontWeight="normal" fontFamily="monospace">
                    {equation}
                </text>
                <text x={pitchCX} y={dieY + dieR + 34} textAnchor="middle" fontSize="13" fill="#bbb" fontWeight="normal" fontFamily="monospace">
                    vs OB {batterOnBase}
                </text>

                {/* Vertical divider */}
                <line x1={cx} y1={botY + 12} x2={cx} y2={advY - 6} stroke="#d4a01830" strokeWidth="1" />

                {/* Swing column (right) */}
                <text x={swingCX} y={botY + 18} textAnchor="middle" fontSize="16" fill={swingColor}
                    fontWeight="normal" fontFamily="Impact" letterSpacing="1">SWING</text>
                <D20Hex x={swingCX} y={dieY} r={dieR} value={swingRoll!} color={swingColor} spinning={false} />

                {/* Advantage bar (full width, solid, bottom) */}
                <rect x={cx - 178} y={advY} width="356" height={advH} rx="4" fill={advantageColor} />
                <text x={cx} y={advY + advH / 2 + 7} textAnchor="middle" fontSize="20" fill="white"
                    fontWeight="normal" fontFamily="Impact" letterSpacing="2">{advantageText}</text>
            </g>
        );
    }

    // ======== SINGLE ROLL LAYOUT ========
    const dieX = cx;
    const dieY = botY + 64;
    const dieR = 32;

    return (
        <g>
            <text x={cx} y={botY + 22} textAnchor="middle" fontSize="18" fill={color}
                fontWeight="normal" fontFamily="Impact" letterSpacing="2">{label}</text>

            <D20Hex x={dieX} y={dieY} r={dieR} value={displayValue} color={color} spinning={spinning && !settled} />

            {/* Pitch: equation + vs OB + advantage */}
            {isPitch && settled && !spinning && hasPitchData && (
                <g>
                    <text x={cx} y={dieY + dieR + 18} textAnchor="middle" fontSize="14" fill="#ddd" fontWeight="normal" fontFamily="monospace">
                        {buildPitchEquation(pitchRoll!, pitchControl, fatiguePenalty, controlModifier, pitchTotal!)}
                    </text>
                    <text x={cx} y={dieY + dieR + 38} textAnchor="middle" fontSize="14" fill="#bbb" fontWeight="normal" fontFamily="monospace">
                        vs OB {batterOnBase}
                    </text>
                    {/* Advantage bar */}
                    <rect x={cx - 178} y={advY} width="356" height={advH} rx="4" fill={advantageColor} />
                    <text x={cx} y={advY + advH / 2 + 7} textAnchor="middle" fontSize="20" fill="white"
                        fontWeight="normal" fontFamily="Impact" letterSpacing="2">{advantageText}</text>
                </g>
            )}

            {/* Swing single: chart + advantage */}
            {isSwing && settled && !spinning && !showDual && (
                <g>
                    <rect x={cx - 178} y={advY} width="356" height={advH} rx="4" fill={advantageColor} />
                    <text x={cx} y={advY + advH / 2 + 7} textAnchor="middle" fontSize="20" fill="white"
                        fontWeight="normal" fontFamily="Impact" letterSpacing="2">{advantageText}</text>
                </g>
            )}
        </g>
    );
}
