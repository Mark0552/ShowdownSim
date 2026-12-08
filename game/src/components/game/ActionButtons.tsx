import { Children } from 'react';
import type { GameState, GameAction, TeamState, BaseState, ExtraBaseCandidate, GPlayerOption } from '../../engine/gameEngine';
import { getCurrentBatter, getCurrentPitcher, getPitcherFatigue } from '../../engine/gameEngine';
import { normalizePosition, penaltyForAssignment } from '../../lib/fielding';
import type { SubTab } from './SubstitutionModal';

interface ActionButtonsProps {
    state: GameState;
    myRole: 'home' | 'away';
    isMyTurn: boolean;
    iAmBatting: boolean;
    onAction: (action: GameAction) => void;
    battingTeam: TeamState;
    fieldingTeam: TeamState;
    hasRunners: boolean;
    outcomeNames: Record<string, string>;
    /** Open the substitution modal directly to the given tab. The action
     *  bar surfaces PINCH HIT / PINCH RUN (offense, pre_atbat) and CHANGE
     *  PITCHER / DEFENSIVE SUB (defense, defense_sub) as separate buttons
     *  rather than one combined SUBSTITUTIONS entry, so each call passes
     *  the matching tab. None of these buttons commit an action — they
     *  just open the picker. */
    onShowSubPanel: (tab: SubTab) => void;
    /** Series-end callback: when set, the game-over screen shows a NEXT GAME
     *  button (or SERIES COMPLETE if the series is decided). */
    onNextSeriesGame?: () => void;
    seriesStatus?: 'in-progress' | 'complete';
    /** True while the last dice roll is still animating. The game-over card
     *  holds off rendering until this flips back to false so users see the
     *  final roll resolve before "YOU WIN!" takes over. */
    diceAnimating?: boolean;
    /** Ready-for-next-series-game state. If onToggleReadyForNext is provided,
     *  the game-over card shows a Ready toggle (and an opponent indicator)
     *  instead of an immediate NEXT GAME button. Game advances automatically
     *  once both players are ready; GamePage handles that side. */
    myReadyForNext?: boolean;
    oppReadyForNext?: boolean;
    onToggleReadyForNext?: () => void;
    /** "svg" (default) renders SVG groups inside the parent game-board SVG
     *  using the fixed BOT_TOP/CX coordinates. "html" renders a flex-wrap
     *  list of native HTML buttons sized for mobile portrait. */
    layout?: 'svg' | 'html';
}

type BtnColor = 'red' | 'green' | 'blue' | 'gold' | 'purple' | 'gray';

/**
 * Color semantics for the mobile action buttons (always-applies rules):
 *   red    — rolls dice / executes the central event of this phase
 *   green  — discretionary OFFENSIVE choice (steal, sac bunt, send runners)
 *   purple — discretionary DEFENSIVE non-roll choice (intentional walk,
 *            force home)
 *   blue   — icon usage (RP, 20, SB, G — any context)
 *   gold   — substitutions menu only
 *   gray   — skip / decline / passive (no roll, no real action)
 *
 * Same action MUST get the same color across every phase. If you find
 * yourself reaching for a different color for the same semantic action,
 * pick a different label first.
 */

/** A single mobile action button — bold label on top, dim sub-text below. */
function MobileBtn({ label, sub, onClick, color }: {
    label: string; sub?: string; onClick: () => void; color: BtnColor;
}) {
    return (
        <button className={`gb-m-act-btn gb-m-act-btn-${color}`} onClick={onClick}>
            <span className="gb-m-act-btn-label">{label}</span>
            {sub && <span className="gb-m-act-btn-sub">{sub}</span>}
        </button>
    );
}

/**
 * Wraps the main action buttons in a CSS Grid that fills the action bar
 * vertically and distributes buttons evenly based on count:
 *   1 → 1×1 (full width × full height)
 *   2 → 2×1
 *   3 → 3×1
 *   4 → 2×2
 *   5–6 → 3×2
 *   7+ → 3 columns auto rows, scrollable
 *
 * Falsy children (the conditional `{cond && <MobileBtn/>}` pattern) are
 * filtered before counting so the data-count matches what's actually
 * rendered. `data-count` drives the CSS variant in gameBoardMobile.css.
 */
function MainGrid({ children }: { children: React.ReactNode }) {
    const filtered = Children.toArray(children).filter(Boolean);
    return (
        <div className="gb-m-actions-main" data-count={String(filtered.length)}>
            {filtered}
        </div>
    );
}

/** Runners the offense may send on their own. A runner can only take a base
 *  that is being vacated: if another runner still stands on his target base,
 *  sending him alone would put two men on it (the server rejects it), so he
 *  can only go together with that runner — which SEND ALL covers. */
function soloSendable(eligible: ExtraBaseCandidate[], bases: BaseState): ExtraBaseCandidate[] {
    return eligible.filter(r => r.toBase === 'home' || !bases[r.toBase as keyof BaseState]);
}

const OUTFIELD_POSITIONS = ['LF', 'CF', 'RF', 'LF-RF'];

/** Outfielders whose G icon the server will honour on an extra-base throw:
 *  unused, and held by a player at a position on his own card. The server
 *  drops the +10 for anyone else but still makes the throw, so offering
 *  them would spend the click on a bonus that never arrives. */
function outfieldGPlayers(team: TeamState): GPlayerOption[] {
    return team.lineup
        .filter(p => p.icons?.includes('G')
            && !team.iconUsage?.[p.cardId]?.['G']
            && OUTFIELD_POSITIONS.includes(normalizePosition(p.assignedPosition || ''))
            && penaltyForAssignment(p.positions, p.assignedPosition) === 0)
        .map(p => ({ cardId: p.cardId, name: p.name, position: normalizePosition(p.assignedPosition || '') }));
}

// Layout constants for the bottom-left actions section (x=2..820, y=750..948)
const CX = 410;       // center of actions section (59% of 1400)
const MAX_ACTION_W = 790; // usable width for button rows
const BOT_TOP = 770;  // bottom bar top
const BOT_H = 178;    // bottom bar height
const ROW1_H = 78;    // button height — taller for big readable labels + math
const ROW1 = BOT_TOP + (BOT_H - ROW1_H) / 2; // vertically centered = 820
const ROW2 = ROW1 + ROW1_H + 4; // secondary row (G sub-buttons) below buttons
const LABEL_Y = ROW1 - 6;  // context label above buttons
const G_ROW_H = 28;        // compact "USE G" sub-button under a main button
const G_ROW_PITCH = G_ROW_H + 4;

/** Vertical placement (desktop) of a labelled main row with `gRows` compact
 *  G-icon rows stacked under each button. The usual single G row fits below
 *  the vertically centred main row. More do not — the bar ends at y=948 —
 *  so the block then starts at the top of the bar and the G rows tighten
 *  until the last one ends inside the board. */
function stackedRows(gRows: number) {
    if (gRows <= 1) return { labelY: LABEL_Y, mainY: ROW1, gY: ROW2, gPitch: G_ROW_PITCH, gH: G_ROW_H };
    const mainY = BOT_TOP + 22; // leaves room for the context label above
    const gY = mainY + ROW1_H + 4;
    const gPitch = Math.min(G_ROW_PITCH, Math.floor((BOT_TOP + BOT_H - 4 - gY) / gRows));
    return { labelY: mainY - 6, mainY, gY, gPitch, gH: gPitch - 4 };
}

/** One compact gold "USE G" button (desktop). The math line is dropped when
 *  the row has been tightened below two lines' height. */
function GSubButton({ x, y, w, h, title, math, onClick }: {
    x: number; y: number; w: number; h: number; title: string; math: string; onClick: () => void;
}) {
    const twoLines = h >= G_ROW_H;
    return (
        <g className="roll-button" onClick={onClick} cursor="pointer">
            <rect x={x} y={y} width={w} height={h} rx="4" fill="#d4a018" stroke="#f0c840" strokeWidth="1.5"/>
            <text x={x + w / 2} y={twoLines ? y + 12 : y + h / 2 + 4} textAnchor="middle"
                fontSize={twoLines ? 12 : Math.min(12, h - 5)} fill="#002" fontWeight="normal" fontFamily="Impact">{title}</text>
            {twoLines && <text x={x + w / 2} y={y + 24} textAnchor="middle" fontSize="10" fill="rgba(0,0,0,0.7)" fontFamily="monospace">{math}</text>}
        </g>
    );
}

/** All phase-specific action button groups rendered as an SVG <g> element */
export default function ActionButtons({ state, myRole, isMyTurn, iAmBatting, onAction, battingTeam, fieldingTeam, hasRunners, outcomeNames, onShowSubPanel, onNextSeriesGame, seriesStatus, diceAnimating, myReadyForNext, oppReadyForNext, onToggleReadyForNext, layout = 'svg' }: ActionButtonsProps) {
    const curBatter = getCurrentBatter(state);
    const curPitcher = getCurrentPitcher(state);
    const ctrl = curPitcher.control || 0;
    const ob = curBatter.onBase || 0;
    // The preview has to match what the server will roll with, term for term:
    //   fatigue — computed live for the pitcher now on the mound.
    //             state.fatiguePenalty is the LAST pitch's penalty, often the
    //             other team's pitcher or the man this one just relieved.
    //   icons   — an RP bonus only counts for the pitcher who activated it.
    //   total   — effective control never goes below zero.
    const fatigue = getPitcherFatigue(fieldingTeam, state.inning).penalty;
    const rpIsAnotherPitchers = !!state.rpActivePitcherId && state.rpActivePitcherId !== curPitcher.cardId;
    const ctrlMod = Math.max(0, (state.controlModifier || 0) - (rpIsAnotherPitchers ? 3 : 0));
    const effCtrl = Math.max(0, ctrl - fatigue + ctrlMod);
    const effCtrl20 = Math.max(0, ctrl - fatigue + ctrlMod + 3);
    const pitchMath = `d20+Ctrl(${ctrl}${fatigue ? `-${fatigue}` : ''}${ctrlMod ? `+${ctrlMod}` : ''}${(fatigue || ctrlMod) ? `=${effCtrl}` : ''}) vs OB(${ob})`;
    const pitch20Math = `d20+Ctrl(${ctrl}${fatigue ? `-${fatigue}` : ''}+3${ctrlMod ? `+${ctrlMod}` : ''}=${effCtrl20}) vs OB(${ob})`;
    const swingMath = `d20 on ${state.usedPitcherChart ? 'Pitcher' : 'Batter'} chart`;

    // ============ HTML mobile mode ============
    if (layout === 'html') {
        // Game over takes priority over phase-driven buttons.
        if (state.isOver && !diceAnimating) {
            const iWon = state.winnerId === (myRole === 'home' ? state.homeTeam.userId : state.awayTeam.userId);
            const titleCls = iWon ? 'win' : 'lose';
            return (
                <div className={`gb-m-actions-gameover ${titleCls}`}>
                    <div className="gb-m-go-title">{iWon ? 'YOU WIN!' : 'YOU LOSE!'}</div>
                    <div className="gb-m-go-score">{state.score.away} {'–'} {state.score.home}</div>
                    {onToggleReadyForNext && seriesStatus === 'in-progress' && (
                        <>
                            <button className={`gb-m-go-ready${myReadyForNext ? ' on' : ''}`} onClick={onToggleReadyForNext}>
                                <span className="gb-m-act-btn-label">{myReadyForNext ? 'READY ✓' : 'READY UP'}</span>
                                <span className="gb-m-act-btn-sub">{myReadyForNext ? 'Click to cancel' : 'Toggle ready for next game'}</span>
                            </button>
                            <div className={`gb-m-go-opp${oppReadyForNext ? ' on' : ''}`}>
                                {oppReadyForNext ? 'Opponent: READY ✓' : 'Opponent: not ready'}
                            </div>
                        </>
                    )}
                    {!onToggleReadyForNext && onNextSeriesGame && seriesStatus === 'in-progress' && (
                        <button className="gb-m-go-ready" onClick={onNextSeriesGame}>
                            <span className="gb-m-act-btn-label">NEXT GAME</span>
                            <span className="gb-m-act-btn-sub">Continue series</span>
                        </button>
                    )}
                    {seriesStatus === 'complete' && (
                        <div className="gb-m-go-complete">SERIES OVER</div>
                    )}
                </div>
            );
        }

        // Opponent's turn — phase-specific waiting message.
        if (!isMyTurn) {
            const waitMsg: Record<string, string> = {
                sp_roll: 'Waiting for home team to roll...',
                pre_atbat: 'Batter choosing action...',
                defense_sub: 'Pitcher choosing action...',
                ibb_decision: 'Pitcher choosing action...',
                pitch: 'Pitcher rolling...',
                swing: 'Batter swinging...',
                bunt_decision: 'Batter deciding bunt...',
                gb_decision: 'Defense making fielding play...',
                extra_base_offer: 'Offense deciding extra bases...',
                extra_base: 'Defense choosing throw...',
                steal_sb: 'Runner deciding steal...',
                steal_trailing_decision: 'Trailing runner deciding steal...',
                steal_resolve: 'Defense deciding throw...',
                result_icons: 'Deciding on icon use...',
                offense_re: 'Batter choosing action...',
            };
            return <div className="gb-m-actions-wait">{waitMsg[state.phase] || 'Waiting for opponent...'}</div>;
        }

        // My turn — phase switch.
        switch (state.phase) {
            case 'sp_roll':
                return (
                    <div className="gb-m-actions">
                        <MainGrid>
                            <MobileBtn label="ROLL FOR PITCHERS" onClick={() => onAction({ type: 'ROLL_STARTERS' })} color="red"/>
                        </MainGrid>
                    </div>
                );

            case 'pre_atbat': {
                const isHomeBatting = state.halfInning === 'bottom';
                const backupAllowed = isHomeBatting ? state.inning >= 6 : state.inning >= 7;
                const eligibleBench = battingTeam.bench.filter(p => !p.isBackup || backupAllowed);
                const stealUsed = !!state.stealUsedThisPreAtBat;
                const alreadyStoleSet = new Set<string>(state.runnersAlreadyStole || []);
                const canStealFromFirst = !stealUsed && !!state.bases.first && !state.bases.second && !alreadyStoleSet.has(state.bases.first);
                const canStealFromSecond = !stealUsed && !!state.bases.second && !state.bases.third && !alreadyStoleSet.has(state.bases.second);
                const sbRunners: { cardId: string; name: string; fromBase: string; toBase: string }[] = [];
                if (canStealFromFirst) {
                    const r = battingTeam.lineup.find(p => p.cardId === state.bases.first);
                    if (r?.icons?.includes('SB') && !battingTeam.iconUsage?.[r.cardId]?.['SB']) {
                        sbRunners.push({ cardId: r.cardId, name: r.name, fromBase: '1st', toBase: '2nd' });
                    }
                }
                if (canStealFromSecond) {
                    const r = battingTeam.lineup.find(p => p.cardId === state.bases.second);
                    if (r?.icons?.includes('SB') && !battingTeam.iconUsage?.[r.cardId]?.['SB']) {
                        sbRunners.push({ cardId: r.cardId, name: r.name, fromBase: '2nd', toBase: '3rd' });
                    }
                }
                const arm = fieldingTeam.catcherArm || 0;
                const r1 = battingTeam.lineup.find(p => p.cardId === state.bases.first);
                const r2 = battingTeam.lineup.find(p => p.cardId === state.bases.second);
                return (
                    <div className="gb-m-actions">
                        <MainGrid>
                            {eligibleBench.length > 0 && <MobileBtn label="PINCH HIT" sub="Sub a batter" color="gold" onClick={() => onShowSubPanel('PH')}/>}
                            {eligibleBench.length > 0 && hasRunners && <MobileBtn label="PINCH RUN" sub="Sub a baserunner" color="gold" onClick={() => onShowSubPanel('PR')}/>}
                            {sbRunners.map(sb => (
                                <MobileBtn key={`sb-${sb.cardId}`} label={`SB: ${sb.name}`} sub={`${sb.fromBase}→${sb.toBase} (auto safe)`} color="blue"
                                    onClick={() => onAction({ type: 'USE_ICON', cardId: sb.cardId, icon: 'SB' })}/>
                            ))}
                            {canStealFromFirst && <MobileBtn label="STEAL 2ND" sub={`Spd ${r1?.speed ?? '?'} vs d20+Arm(${arm})`} color="green"
                                onClick={() => onAction({ type: 'STEAL', runnerId: state.bases.first! })}/>}
                            {canStealFromSecond && <MobileBtn label="STEAL 3RD" sub={`Spd ${r2?.speed ?? '?'} vs d20+Arm(${arm})+5`} color="green"
                                onClick={() => onAction({ type: 'STEAL', runnerId: state.bases.second! })}/>}
                            <MobileBtn label="NO ACTION" sub="Skip to defense" color="gray" onClick={() => onAction({ type: 'SKIP_SUB' })}/>
                        </MainGrid>
                    </div>
                );
            }

            case 'defense_sub':
            case 'ibb_decision': {
                // Both phases share button set; defense_sub may also show
                // SUBSTITUTIONS in row 1.
                const hasRelievers = fieldingTeam.bullpen.filter(p => p.role !== 'Starter').length > 0;
                const isStarter = fieldingTeam.pitcher.role === 'Starter' && fieldingTeam.pitcherEntryInning === 1;
                const battingSideKey = state.halfInning === 'top' ? 'away' : 'home';
                const runsAgainst = state.score[battingSideKey];
                const canChangePitcher = state.phase === 'defense_sub' && hasRelievers && (!isStarter || state.inning >= 5 || runsAgainst >= 10);
                const rpUsed = !!fieldingTeam.iconUsage?.[fieldingTeam.pitcher.cardId]?.['RP'];
                const hasRP = state.inning > 6 && !rpUsed && fieldingTeam.pitcher.icons?.includes('RP');
                const has20 = !state.icon20UsedThisInning && fieldingTeam.pitcher.icons?.includes('20');
                const bases = state.bases;
                const canBunt = state.outs < 2 && (bases.first || bases.second) && !bases.third;
                const skipAction = state.phase === 'defense_sub' ? 'SKIP_SUB' : 'SKIP_IBB';
                return (
                    <div className="gb-m-actions">
                        <MainGrid>
                            {canChangePitcher && <MobileBtn label="CHANGE PITCHER" sub="Bring in a reliever" color="gold" onClick={() => onShowSubPanel('PC')}/>}
                            {state.phase === 'defense_sub' && <MobileBtn label="DEFENSIVE SUB" sub="Rearrange field / sub bench" color="gold" onClick={() => onShowSubPanel('DS')}/>}
                            {/* Using RP moves straight to the pitch. While a bunt
                                is possible that would skip the offense's bunt
                                decision, so — like the 20 icon — RP waits for
                                the pitch phase, where it is offered again. */}
                            {hasRP && !canBunt && <MobileBtn label="RP ICON (+3 CTRL)" sub="Rest of inning" color="blue"
                                onClick={() => onAction({ type: 'USE_ICON', cardId: fieldingTeam.pitcher.cardId, icon: 'RP' })}/>}
                            <MobileBtn label="INTENTIONAL WALK" sub="Walk batter to 1st" color="purple"
                                onClick={() => onAction({ type: 'INTENTIONAL_WALK' })}/>
                            {canBunt
                                ? <MobileBtn label="READY TO PITCH" sub="Bunt option next" color="gray"
                                    onClick={() => onAction({ type: skipAction as any })}/>
                                : <MobileBtn label="ROLL PITCH" sub={pitchMath} color="red"
                                    onClick={() => onAction({ type: 'ROLL_PITCH' })}/>}
                            {!canBunt && has20 && <MobileBtn label="USE 20 ICON" sub={pitch20Math} color="blue"
                                onClick={() => onAction({ type: 'ROLL_PITCH', useIcon20: true })}/>}
                        </MainGrid>
                    </div>
                );
            }

            case 'bunt_decision':
                return (
                    <div className="gb-m-actions">
                        <MainGrid>
                            <MobileBtn label="SAC BUNT" sub="Batter out, runners advance" color="green"
                                onClick={() => onAction({ type: 'SAC_BUNT' })}/>
                            <MobileBtn label="NO BUNT" sub="Proceed to pitch" color="gray"
                                onClick={() => onAction({ type: 'SKIP_BUNT' })}/>
                        </MainGrid>
                    </div>
                );

            case 'pitch': {
                const has20 = !state.icon20UsedThisInning && fieldingTeam.pitcher.icons?.includes('20');
                const rpUsed = !!fieldingTeam.iconUsage?.[fieldingTeam.pitcher.cardId]?.['RP'];
                const hasRP = state.inning > 6 && !rpUsed && fieldingTeam.pitcher.icons?.includes('RP');
                return (
                    <div className="gb-m-actions">
                        <MainGrid>
                            <MobileBtn label="ROLL PITCH" sub={pitchMath} color="red"
                                onClick={() => onAction({ type: 'ROLL_PITCH' })}/>
                            {has20 && <MobileBtn label="USE 20 ICON" sub={pitch20Math} color="blue"
                                onClick={() => onAction({ type: 'ROLL_PITCH', useIcon20: true })}/>}
                            {hasRP && <MobileBtn label="RP ICON (+3 CTRL)" sub="Rest of inning" color="blue"
                                onClick={() => onAction({ type: 'USE_ICON', cardId: fieldingTeam.pitcher.cardId, icon: 'RP' })}/>}
                        </MainGrid>
                    </div>
                );
            }

            case 'swing':
                return (
                    <div className="gb-m-actions">
                        <MainGrid>
                            <MobileBtn label="ROLL SWING" sub={swingMath} color="red"
                                onClick={() => onAction({ type: 'ROLL_SWING' })}/>
                        </MainGrid>
                    </div>
                );

            case 'result_icons': {
                if (!state.iconPrompt) return null;
                const icons = state.iconPrompt.availableIcons;
                return (
                    <div className="gb-m-actions">
                        <div className="gb-m-actions-label">
                            {state.lastOutcome ? `Result: ${outcomeNames[state.lastOutcome] || state.lastOutcome}` : 'Icon Decision'}
                        </div>
                        <MainGrid>
                            {icons.map((ic, i) => (
                                <MobileBtn key={`ic-${i}`} label={ic.description.split(':')[0]} color="blue"
                                    onClick={() => onAction({ type: 'USE_ICON', cardId: ic.cardId, icon: ic.icon })}/>
                            ))}
                            <MobileBtn label="DECLINE" color="gray" onClick={() => onAction({ type: 'SKIP_ICONS' })}/>
                        </MainGrid>
                    </div>
                );
            }

            case 'extra_base_offer': {
                if (!state.extraBaseEligible) return null;
                const runners = state.extraBaseEligible;
                const truncate = (n: string, m: number) => n.length > m ? n.slice(0, m - 1) + '…' : n;
                return (
                    <div className="gb-m-actions">
                        <div className="gb-m-actions-label gb-m-actions-label-go">Send runners for extra bases?</div>
                        <MainGrid>
                            {soloSendable(runners, state.bases).map((r, i) => {
                                const target = (r as any).targetWithBonuses ?? r.runnerSpeed;
                                const homeBonus = r.toBase === 'home' ? 5 : 0;
                                const twoOutBonus = target - r.runnerSpeed - homeBonus;
                                const fb = r.fromBase === 'second' ? '2nd' : r.fromBase === 'third' ? '3rd' : '1st';
                                const tb = r.toBase === 'home' ? 'H' : r.toBase === 'third' ? '3rd' : '2nd';
                                const parts = [`${r.runnerSpeed}`];
                                if (homeBonus) parts.push('+5h');
                                if (twoOutBonus > 0) parts.push(`+${twoOutBonus}(2o)`);
                                return (
                                    <MobileBtn key={`ebo-${i}`} label={`SEND: ${truncate(r.runnerName, 12)}`}
                                        sub={`${fb}→${tb} Spd ${parts.join('')}=${target}`} color="green"
                                        onClick={() => onAction({ type: 'SEND_RUNNERS', runnerIds: [r.runnerId] })}/>
                                );
                            })}
                            {runners.length > 1 && <MobileBtn label="SEND ALL" sub="All runners advance" color="green"
                                onClick={() => onAction({ type: 'SEND_RUNNERS', runnerIds: runners.map(r => r.runnerId) })}/>}
                            <MobileBtn label="HOLD RUNNERS" sub="Stay at current bases" color="gray"
                                onClick={() => onAction({ type: 'HOLD_RUNNERS' })}/>
                        </MainGrid>
                    </div>
                );
            }

            case 'gb_decision': {
                if (!state.gbOptions) return null;
                const batter = getCurrentBatter(state);
                const ifField = fieldingTeam.totalInfieldFielding || 0;
                const batSpd = batter.speed;
                let leadRunnerSpd = 0;
                if (state.bases.third) { const r = battingTeam.lineup.find(p => p.cardId === state.bases.third); if (r) leadRunnerSpd = r.speed; }
                else if (state.bases.second) { const r = battingTeam.lineup.find(p => p.cardId === state.bases.second); if (r) leadRunnerSpd = r.speed; }
                else if (state.bases.first) { const r = battingTeam.lineup.find(p => p.cardId === state.bases.first); if (r) leadRunnerSpd = r.speed; }
                const avgSpd = leadRunnerSpd ? Math.round((batSpd + leadRunnerSpd) / 2) : batSpd;
                const rollVs = `d20+IF(${ifField}) vs Spd ${batSpd}`;
                const rollVsG = `d20+IF(${ifField}+10) vs Spd ${batSpd}`;
                const holdRollVs = `d20+IF(${ifField}) vs AvgSpd ${avgSpd}`;
                const holdRollVsG = `d20+IF(${ifField}+10) vs AvgSpd ${avgSpd}`;
                type Btn = { label: string; sub: string; choice: string; color: BtnColor; needsRoll: boolean; useHoldRoll?: boolean };
                const btns: Btn[] = [];
                // GB defensive choices: DP and HOLD both roll dice → red.
                // FORCE HOME doesn't roll → purple (defensive non-roll).
                // LET ADVANCE is passive → gray. Sub-row of "USE G + ..."
                // variants is icon-usage → blue.
                if (state.gbOptions.canDP) btns.push({ label: 'DOUBLE PLAY', sub: rollVs, choice: 'dp', color: 'red', needsRoll: true });
                if (state.gbOptions.canForceHome) btns.push({ label: 'FORCE HOME', sub: 'Out at home, batter to 1st', choice: 'force_home', color: 'purple', needsRoll: false });
                if (state.gbOptions.canHoldThird) btns.push({ label: 'HOLD RUNNER', sub: holdRollVs, choice: 'hold', color: 'red', needsRoll: true, useHoldRoll: true });
                if (state.gbOptions.canHoldRunners) btns.push({ label: 'HOLD RUNNERS', sub: holdRollVs, choice: 'hold', color: 'red', needsRoll: true, useHoldRoll: true });
                if (state.gbOptions.canAdvanceRunners) btns.push({ label: 'LET ADVANCE', sub: 'Runners advance, out at 1st', choice: 'advance', color: 'gray', needsRoll: false });
                if (btns.length === 0) btns.push({ label: 'LET ADVANCE', sub: 'Runners advance', choice: 'advance', color: 'gray', needsRoll: false });
                const gPlayers = state.gbOptions.gPlayers || [];
                return (
                    <div className="gb-m-actions">
                        <div className="gb-m-actions-label gb-m-actions-label-bad">
                            Ground Ball — IF: {ifField} | Batter Spd: {batSpd}{leadRunnerSpd ? ` | Avg Spd: ${avgSpd}` : ''}
                        </div>
                        <MainGrid>
                            {btns.map((b, i) => (
                                <MobileBtn key={`gb-${i}`} label={b.label} sub={b.sub} color={b.color}
                                    onClick={() => onAction({ type: 'GB_DECISION', choice: b.choice as any })}/>
                            ))}
                        </MainGrid>
                        {gPlayers.length > 0 && (
                            <div className="gb-m-actions-sub">
                                {btns.filter(b => b.needsRoll).map((b, bi) => gPlayers.map((gp, gi) => (
                                    <MobileBtn key={`gbg-${bi}-${gi}`} label={`USE G: ${gp.name}`}
                                        sub={`(${gp.position}) ${b.useHoldRoll ? holdRollVsG : rollVsG} → ${b.label}`} color="blue"
                                        onClick={() => onAction({ type: 'GB_DECISION', choice: b.choice as any, goldGloveCardId: gp.cardId })}/>
                                )))}
                            </div>
                        )}
                    </div>
                );
            }

            case 'steal_sb': {
                if (!state.pendingSteal) return null;
                const ps: any = state.pendingSteal;
                const targets: any[] = ps.targets || [];
                const t = targets.find(x => x.outcome === 'pending-sb') || targets[0] || ps;
                const arm = ps.catcherArm || 0;
                const bonus = t.throwBonus ?? ps.stealThirdBonus ?? 0;
                return (
                    <div className="gb-m-actions">
                        <div className="gb-m-actions-label gb-m-actions-label-go">
                            {t.runnerName} {t.fromBase ? `(${t.fromBase} → ${t.toBase})` : ''} — Use SB icon for automatic safe?
                        </div>
                        <MainGrid>
                            <MobileBtn label="USE SB (AUTO SAFE)" sub="Runner safe automatically" color="blue"
                                onClick={() => onAction({ type: 'STEAL_SB_DECISION', useSB: true })}/>
                            <MobileBtn label="NORMAL STEAL" sub={`Spd ${t.runnerSpeed} vs d20+Arm(${arm})${bonus ? `+${bonus}` : ''}`} color="gray"
                                onClick={() => onAction({ type: 'STEAL_SB_DECISION', useSB: false })}/>
                        </MainGrid>
                    </div>
                );
            }

            case 'steal_trailing_decision': {
                if (!state.pendingSteal) return null;
                const ps: any = state.pendingSteal;
                const t = (ps.targets || []).find((x: any) => x.outcome === 'pending-go');
                if (!t) return null;
                return (
                    <div className="gb-m-actions">
                        <div className="gb-m-actions-label gb-m-actions-label-go">
                            Trailing runner {t.runnerName} on {t.fromBase} — attempt to steal {t.toBase}?
                        </div>
                        <MainGrid>
                            <MobileBtn label="ATTEMPT STEAL" sub={`${t.runnerName} → ${t.toBase}`} color="green"
                                onClick={() => onAction({ type: 'STEAL_TRAILING_DECISION', attempt: true })}/>
                            <MobileBtn label={`STAY ON ${String(t.fromBase).toUpperCase()}`} sub={`${t.runnerName} holds`} color="gray"
                                onClick={() => onAction({ type: 'STEAL_TRAILING_DECISION', attempt: false })}/>
                        </MainGrid>
                    </div>
                );
            }

            case 'steal_resolve': {
                if (!state.pendingSteal) return null;
                const ps: any = state.pendingSteal;
                const arm = ps.catcherArm || 0;
                const allTargets = (ps.targets && ps.targets.length > 0)
                    ? ps.targets
                    : [{ runnerId: ps.runnerId, runnerName: ps.runnerName, runnerSpeed: ps.runnerSpeed,
                         fromBase: ps.fromBase, toBase: ps.toBase, throwBonus: ps.stealThirdBonus || 0,
                         outcome: 'steal' }];
                const targets = allTargets.filter((t: any) => !t.outcome || t.outcome === 'steal');
                if (targets.length === 0) return null;
                const catchers = ps.catcherGPlayers || [];
                const hasG = catchers.length > 0;
                const isMulti = targets.length > 1;
                return (
                    <div className="gb-m-actions">
                        <div className="gb-m-actions-label gb-m-actions-label-bad">
                            {isMulti ? 'Double steal! Catcher chooses throw target.' : `${targets[0].runnerName} stealing ${targets[0].toBase} — defense throws.`}
                        </div>
                        <MainGrid>
                            {targets.map((t: any, i: number) => {
                                const def = `d20+Arm(${arm})${t.throwBonus ? `+${t.throwBonus}(${t.toBase})` : ''} vs Spd ${t.runnerSpeed}`;
                                return (
                                    <MobileBtn key={`thr-${i}`} label={`THROW TO ${String(t.toBase).toUpperCase()}`}
                                        sub={`(${t.runnerName}) ${def}`} color="red"
                                        onClick={() => onAction({ type: 'STEAL_G_DECISION', targetRunnerId: t.runnerId })}/>
                                );
                            })}
                        </MainGrid>
                        {hasG && (
                            <div className="gb-m-actions-sub">
                                {targets.map((t: any, i: number) => {
                                    const def = `d20+Arm(${arm}+10)${t.throwBonus ? `+${t.throwBonus}(${t.toBase})` : ''} vs Spd ${t.runnerSpeed}`;
                                    return (
                                        <MobileBtn key={`gt-${i}`} label={`USE G + THROW TO ${String(t.toBase).toUpperCase()}`}
                                            sub={`(${catchers[0].name}) ${def}`} color="blue"
                                            onClick={() => onAction({ type: 'STEAL_G_DECISION', targetRunnerId: t.runnerId, goldGloveCardId: catchers[0].cardId })}/>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                );
            }

            case 'extra_base': {
                if (!state.extraBaseEligible) return null;
                const ofField = fieldingTeam.totalOutfieldFielding || 0;
                const gPlayers = outfieldGPlayers(fieldingTeam);
                const runners = state.extraBaseEligible;
                const truncate = (n: string, m: number) => n.length > m ? n.slice(0, m - 1) + '…' : n;
                return (
                    <div className="gb-m-actions">
                        <div className="gb-m-actions-label gb-m-actions-label-bad">
                            Runners advancing — OF: {ofField} | Choose throw target:
                        </div>
                        <MainGrid>
                            {runners.map((r, i) => {
                                const target = (r as any).targetWithBonuses ?? r.runnerSpeed;
                                return (
                                    <MobileBtn key={`eb-${i}`} label={`THROW: ${truncate(r.runnerName, 14)}`}
                                        sub={`${r.fromBase}→${r.toBase} | d20+OF(${ofField}) vs ${target}`} color="red"
                                        onClick={() => onAction({ type: 'EXTRA_BASE_THROW', runnerId: r.runnerId })}/>
                                );
                            })}
                        </MainGrid>
                        {gPlayers.length > 0 && (
                            <div className="gb-m-actions-sub">
                                {runners.map((r, i) => gPlayers.map((gp: any, gi: number) => {
                                    const target = (r as any).targetWithBonuses ?? r.runnerSpeed;
                                    return (
                                        <MobileBtn key={`ebg-${i}-${gi}`} label={`USE G: ${gp.name}`}
                                            sub={`(${gp.position}) d20+OF(${ofField}+10) vs ${target}`} color="blue"
                                            onClick={() => onAction({ type: 'EXTRA_BASE_THROW', runnerId: r.runnerId, goldGloveCardId: gp.cardId })}/>
                                    );
                                }))}
                            </div>
                        )}
                    </div>
                );
            }

            default:
                return <div className="gb-m-actions-wait">{`(no actions in phase: ${state.phase})`}</div>;
        }
    }
    // ============ END HTML mode ============

    return (
        <g>
            {/* SP Roll phase: home team rolls for starting pitchers */}
            {!state.isOver && isMyTurn && state.phase === 'sp_roll' && (
                <g className="roll-button" onClick={() => onAction({ type: 'ROLL_STARTERS' })} cursor="pointer">
                    <rect x={CX - 130} y={ROW1} width="260" height={ROW1_H} rx="8" fill="#d4a018" stroke="#f0c840" strokeWidth="2"/>
                    <text x={CX} y={ROW1 + 46} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact,sans-serif" letterSpacing="3">ROLL FOR PITCHERS</text>
                </g>
            )}
            {!state.isOver && !isMyTurn && state.phase === 'sp_roll' && (
                <g>
                    <rect x={CX - 160} y={ROW1} width="320" height={ROW1_H} rx="6" fill="rgba(0,0,0,0.6)"/>
                    <text x={CX} y={ROW1 + 46} textAnchor="middle" fontSize="16" fill="#888" fontStyle="italic" fontFamily="Arial">Waiting for home team to roll...</text>
                </g>
            )}

            {/* Pre-atbat phase: offense can pinch hit, steal, use SB, or skip */}
            {!state.isOver && isMyTurn && state.phase === 'pre_atbat' && (() => {
                const isHomeBatting = state.halfInning === 'bottom';
                const backupAllowed = isHomeBatting ? state.inning >= 6 : state.inning >= 7;
                const eligibleBench = battingTeam.bench.filter(p => !p.isBackup || backupAllowed);
                // Steal caps: one event per pre-at-bat, and each runner at most
                // one active steal per trip to the bases (S+ arrival also counts).
                const stealUsed = !!state.stealUsedThisPreAtBat;
                const alreadyStoleSet = new Set<string>(state.runnersAlreadyStole || []);
                const canStealFromFirst = !stealUsed
                    && !!state.bases.first && !state.bases.second
                    && !alreadyStoleSet.has(state.bases.first);
                const canStealFromSecond = !stealUsed
                    && !!state.bases.second && !state.bases.third
                    && !alreadyStoleSet.has(state.bases.second);
                // Find runners with unused SB icon — but only if they haven't
                // already used their steal on this trip to the bases.
                const sbRunners: { cardId: string; name: string; fromBase: string; toBase: string }[] = [];
                if (canStealFromFirst) {
                    const runner = battingTeam.lineup.find(p => p.cardId === state.bases.first);
                    if (runner?.icons?.includes('SB') && !battingTeam.iconUsage?.[runner.cardId]?.['SB']) {
                        sbRunners.push({ cardId: runner.cardId, name: runner.name, fromBase: '1st', toBase: '2nd' });
                    }
                }
                if (canStealFromSecond) {
                    const runner = battingTeam.lineup.find(p => p.cardId === state.bases.second);
                    if (runner?.icons?.includes('SB') && !battingTeam.iconUsage?.[runner.cardId]?.['SB']) {
                        sbRunners.push({ cardId: runner.cardId, name: runner.name, fromBase: '2nd', toBase: '3rd' });
                    }
                }
                // Collect all buttons, then center them
                const items: { type: string; width: number; data?: any }[] = [];
                if (eligibleBench.length > 0) items.push({ type: 'ph', width: 180 });
                if (eligibleBench.length > 0 && hasRunners) items.push({ type: 'pr', width: 180 });
                sbRunners.forEach(sb => items.push({ type: 'sb', width: 190, data: sb }));
                if (canStealFromFirst) items.push({ type: 'steal2', width: 200 });
                if (canStealFromSecond) items.push({ type: 'steal3', width: 200 });
                items.push({ type: 'skip', width: 130 });
                const gap = 10;
                const totalW = items.reduce((s, it) => s + it.width, 0) + (items.length - 1) * gap;
                let bx = CX - totalW / 2;
                return (
                <g>
                    {items.map((item, idx) => {
                        const x = bx;
                        bx += item.width + gap;
                        if (item.type === 'ph') return (
                            <g key="ph" className="roll-button" onClick={() => onShowSubPanel('PH')} cursor="pointer">
                                <rect x={x} y={ROW1} width={item.width} height={ROW1_H} rx="6" fill="#d4a018" stroke="#f0c840" strokeWidth="1.5"/>
                                <text x={x + item.width / 2} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">PINCH HIT</text>
                                <text x={x + item.width / 2} y={ROW1 + 58} textAnchor="middle" fontSize="13" fill="rgba(0,0,0,0.7)" fontFamily="Arial">Sub a batter</text>
                            </g>
                        );
                        if (item.type === 'pr') return (
                            <g key="pr" className="roll-button" onClick={() => onShowSubPanel('PR')} cursor="pointer">
                                <rect x={x} y={ROW1} width={item.width} height={ROW1_H} rx="6" fill="#d4a018" stroke="#f0c840" strokeWidth="1.5"/>
                                <text x={x + item.width / 2} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">PINCH RUN</text>
                                <text x={x + item.width / 2} y={ROW1 + 58} textAnchor="middle" fontSize="13" fill="rgba(0,0,0,0.7)" fontFamily="Arial">Sub a baserunner</text>
                            </g>
                        );
                        if (item.type === 'sb') {
                            const sb = item.data;
                            return (
                                <g key={`sb-${idx}`} className="roll-button" onClick={() => onAction({ type: 'USE_ICON', cardId: sb.cardId, icon: 'SB' })} cursor="pointer">
                                    <rect x={x} y={ROW1} width={item.width} height={ROW1_H} rx="6" fill="#60a5fa" stroke="#93c5fd" strokeWidth="1.5"/>
                                    <text x={x + item.width / 2} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">SB: {sb.name}</text>
                                    <text x={x + item.width / 2} y={ROW1 + 58} textAnchor="middle" fontSize="15" fill="rgba(0,0,0,0.7)" fontFamily="Arial">{sb.fromBase}{'\u2192'}{sb.toBase} (auto safe)</text>
                                </g>
                            );
                        }
                        if (item.type === 'steal2') {
                            const r = battingTeam.lineup.find(p => p.cardId === state.bases.first);
                            const arm = fieldingTeam.catcherArm || 0;
                            return (
                                <g key="steal2" className="roll-button" onClick={() => onAction({ type: 'STEAL', runnerId: state.bases.first! })} cursor="pointer">
                                    <rect x={x} y={ROW1} width={item.width} height={ROW1_H} rx="6" fill="#22c55e" stroke="#4ade80" strokeWidth="1.5"/>
                                    <text x={x + item.width / 2} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">STEAL 2ND</text>
                                    <text x={x + item.width / 2} y={ROW1 + 58} textAnchor="middle" fontSize="12" fill="rgba(0,0,0,0.8)" fontFamily="monospace">Spd {r?.speed ?? '?'} vs d20+Arm({arm})</text>
                                </g>
                            );
                        }
                        if (item.type === 'steal3') {
                            const r = battingTeam.lineup.find(p => p.cardId === state.bases.second);
                            const arm = fieldingTeam.catcherArm || 0;
                            return (
                                <g key="steal3" className="roll-button" onClick={() => onAction({ type: 'STEAL', runnerId: state.bases.second! })} cursor="pointer">
                                    <rect x={x} y={ROW1} width={item.width} height={ROW1_H} rx="6" fill="#22c55e" stroke="#4ade80" strokeWidth="1.5"/>
                                    <text x={x + item.width / 2} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">STEAL 3RD</text>
                                    <text x={x + item.width / 2} y={ROW1 + 58} textAnchor="middle" fontSize="12" fill="rgba(0,0,0,0.8)" fontFamily="monospace">Spd {r?.speed ?? '?'} vs d20+Arm({arm})+5</text>
                                </g>
                            );
                        }
                        // skip
                        return (
                            <g key="skip" className="roll-button" onClick={() => onAction({ type: 'SKIP_SUB' })} cursor="pointer">
                                <rect x={x} y={ROW1} width={item.width} height={ROW1_H} rx="6" fill="#334155" stroke="#64748b" strokeWidth="1.5"/>
                                <text x={x + item.width / 2} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#ccc" fontWeight="normal" fontFamily="Impact">NO ACTION</text>
                                <text x={x + item.width / 2} y={ROW1 + 58} textAnchor="middle" fontSize="15" fill="rgba(255,255,255,0.7)" fontFamily="Arial">Skip to defense</text>
                            </g>
                        );
                    })}
                </g>
                );
            })()}

            {/* Defense sub phase: change pitcher, RP, IBB, or roll pitch */}
            {!state.isOver && isMyTurn && state.phase === 'defense_sub' && (() => {
                const hasRelievers = fieldingTeam.bullpen.filter(p => p.role !== 'Starter').length > 0;
                const isStarter = fieldingTeam.pitcher.role === 'Starter' && fieldingTeam.pitcherEntryInning === 1;
                const battingSideKey = state.halfInning === 'top' ? 'away' : 'home';
                const runsAgainst = state.score[battingSideKey];
                const canChangePitcher = hasRelievers && (!isStarter || state.inning >= 5 || runsAgainst >= 10);
                const rpAlreadyUsed = !!fieldingTeam.iconUsage?.[fieldingTeam.pitcher.cardId]?.['RP'];
                const hasRP = state.inning > 6 && !rpAlreadyUsed && fieldingTeam.pitcher.icons?.includes('RP');
                const has20 = !state.icon20UsedThisInning && fieldingTeam.pitcher.icons?.includes('20');
                const bases = state.bases;
                const canBunt = state.outs < 2 && (bases.first || bases.second) && !bases.third;

                // Row 1: pitcher change options (if any)
                // Row 2: IBB | ROLL PITCH (+ 20 option) — always shown
                const row1Items: { type: string; width: number }[] = [];
                if (canChangePitcher) row1Items.push({ type: 'pc', width: 200 });
                row1Items.push({ type: 'ds', width: 200 });
                // Using RP moves straight to the pitch. While a bunt is
                // possible that would skip the offense's bunt decision, so —
                // like the 20 icon — RP waits for the pitch phase.
                if (hasRP && !canBunt) row1Items.push({ type: 'rp', width: 190 });

                const row2Items: { type: string; width: number }[] = [];
                row2Items.push({ type: 'ibb', width: 200 });
                if (canBunt) {
                    row2Items.push({ type: 'pitch_bunt', width: 190 }); // goes to bunt decision
                } else {
                    row2Items.push({ type: 'roll_pitch', width: 200 });
                    if (has20) row2Items.push({ type: '20', width: 220 });
                }

                const gap = 10;
                const renderRow = (items: typeof row1Items, y: number) => {
                    const totalW = items.reduce((s, it) => s + it.width, 0) + (items.length - 1) * gap;
                    let bx = CX - totalW / 2;
                    return items.map((item, idx) => {
                        const x = bx;
                        bx += item.width + gap;
                        switch (item.type) {
                            case 'pc': return (
                                <g key="pc" className="roll-button" onClick={() => onShowSubPanel('PC')} cursor="pointer">
                                    <rect x={x} y={y} width={item.width} height={ROW1_H} rx="6" fill="#d4a018" stroke="#f0c840" strokeWidth="1.5"/>
                                    <text x={x + item.width / 2} y={y + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">CHANGE PITCHER</text>
                                    <text x={x + item.width / 2} y={y + 58} textAnchor="middle" fontSize="13" fill="rgba(0,0,0,0.7)" fontFamily="Arial">Bring in a reliever</text>
                                </g>
                            );
                            case 'ds': return (
                                <g key="ds" className="roll-button" onClick={() => onShowSubPanel('DS')} cursor="pointer">
                                    <rect x={x} y={y} width={item.width} height={ROW1_H} rx="6" fill="#d4a018" stroke="#f0c840" strokeWidth="1.5"/>
                                    <text x={x + item.width / 2} y={y + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">DEFENSIVE SUB</text>
                                    <text x={x + item.width / 2} y={y + 58} textAnchor="middle" fontSize="13" fill="rgba(0,0,0,0.7)" fontFamily="Arial">Rearrange field / sub bench</text>
                                </g>
                            );
                            case 'rp': return (
                                <g key="rp" className="roll-button" onClick={() => onAction({ type: 'USE_ICON', cardId: fieldingTeam.pitcher.cardId, icon: 'RP' })} cursor="pointer">
                                    <rect x={x} y={y} width={item.width} height={ROW1_H} rx="6" fill="#60a5fa" stroke="#93c5fd" strokeWidth="1.5"/>
                                    <text x={x + item.width / 2} y={y + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">RP ICON (+3 CTRL)</text>
                                    <text x={x + item.width / 2} y={y + 58} textAnchor="middle" fontSize="15" fill="rgba(0,0,0,0.7)" fontFamily="Arial">Rest of inning</text>
                                </g>
                            );
                            case 'ibb': return (
                                <g key="ibb" className="roll-button" onClick={() => onAction({ type: 'INTENTIONAL_WALK' })} cursor="pointer">
                                    <rect x={x} y={y} width={item.width} height={ROW1_H} rx="6" fill="#f59e0b" stroke="#fbbf24" strokeWidth="1.5"/>
                                    <text x={x + item.width / 2} y={y + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">INTENTIONAL WALK</text>
                                    <text x={x + item.width / 2} y={y + 58} textAnchor="middle" fontSize="15" fill="rgba(0,0,0,0.7)" fontFamily="Arial">Walk batter to 1st</text>
                                </g>
                            );
                            case 'pitch_bunt': return (
                                <g key="pitch_bunt" className="roll-button" onClick={() => onAction({ type: 'SKIP_SUB' })} cursor="pointer">
                                    <rect x={x} y={y} width={item.width} height={ROW1_H} rx="8" fill="#e94560" stroke="#ff6b8a" strokeWidth="2"/>
                                    <text x={x + item.width / 2} y={y + 32} textAnchor="middle" fontSize="24" fill="white" fontWeight="normal" fontFamily="Impact" letterSpacing="1">READY TO PITCH</text>
                                    <text x={x + item.width / 2} y={y + 58} textAnchor="middle" fontSize="15" fill="rgba(255,255,255,0.7)" fontFamily="Arial">Bunt option next</text>
                                </g>
                            );
                            case 'roll_pitch': return (
                                <g key="roll_pitch" className="roll-button" onClick={() => onAction({ type: 'ROLL_PITCH' })} cursor="pointer">
                                    <rect x={x} y={y} width={item.width} height={ROW1_H} rx="8" fill="#e94560" stroke="#ff6b8a" strokeWidth="2"/>
                                    <text x={x + item.width / 2} y={y + 32} textAnchor="middle" fontSize="24" fill="white" fontWeight="normal" fontFamily="Impact" letterSpacing="1">ROLL PITCH</text>
                                    <text x={x + item.width / 2} y={y + 58} textAnchor="middle" fontSize="12" fill="rgba(255,255,255,0.9)" fontFamily="monospace">{pitchMath}</text>
                                </g>
                            );
                            case '20': return (
                                <g key="20" className="roll-button" onClick={() => onAction({ type: 'ROLL_PITCH', useIcon20: true })} cursor="pointer">
                                    <rect x={x} y={y} width={item.width} height={ROW1_H} rx="8" fill="#60a5fa" stroke="#93c5fd" strokeWidth="2"/>
                                    <text x={x + item.width / 2} y={y + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">USE 20 ICON</text>
                                    <text x={x + item.width / 2} y={y + 58} textAnchor="middle" fontSize="12" fill="rgba(0,0,0,0.8)" fontFamily="monospace">{pitch20Math}</text>
                                </g>
                            );
                            default: return null;
                        }
                    });
                };

                const totalRows = row1Items.length > 0 ? 2 : 1;
                const rowGap = 6;
                const totalH = totalRows * ROW1_H + (totalRows - 1) * rowGap;
                const startY = BOT_TOP + (BOT_H - totalH) / 2;
                return (
                    <g>
                        {row1Items.length > 0 && renderRow(row1Items, startY)}
                        {renderRow(row2Items, row1Items.length > 0 ? startY + ROW1_H + rowGap : startY)}
                    </g>
                );
            })()}

            {/* IBB decision phase — ROLL PITCH directly when bunt isn't available */}
            {!state.isOver && isMyTurn && state.phase === 'ibb_decision' && (() => {
                const bases = state.bases;
                const canBunt = state.outs < 2 && (bases.first || bases.second) && !bases.third;
                const has20 = !state.icon20UsedThisInning && fieldingTeam.pitcher.icons?.includes('20');
                const rpUsed2 = !!fieldingTeam.iconUsage?.[fieldingTeam.pitcher.cardId]?.['RP'];
                const hasRP2 = state.inning > 6 && !rpUsed2 && fieldingTeam.pitcher.icons?.includes('RP');
                // Build button list and center it
                const items: { type: string; w: number }[] = [{ type: 'ibb', w: 200 }];
                // RP waits for the pitch phase while a bunt is possible (see defense_sub).
                if (hasRP2 && !canBunt) items.push({ type: 'rp', w: 190 });
                if (canBunt) items.push({ type: 'pitch_bunt', w: 190 });
                else {
                    items.push({ type: 'roll_pitch', w: 200 });
                    if (has20) items.push({ type: '20', w: 220 });
                }
                const ibgap = 10;
                const ibTotal = items.reduce((s, it) => s + it.w, 0) + (items.length - 1) * ibgap;
                let ibx = CX - ibTotal / 2;
                return (
                    <g>
                        {items.map((it, idx) => {
                            const x = ibx; ibx += it.w + ibgap;
                            if (it.type === 'ibb') return (
                                <g key={`ib-${idx}`} className="roll-button" onClick={() => onAction({ type: 'INTENTIONAL_WALK' })} cursor="pointer">
                                    <rect x={x} y={ROW1} width={it.w} height={ROW1_H} rx="6" fill="#f59e0b" stroke="#fbbf24" strokeWidth="1.5"/>
                                    <text x={x + it.w / 2} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">INTENTIONAL WALK</text>
                                    <text x={x + it.w / 2} y={ROW1 + 58} textAnchor="middle" fontSize="15" fill="rgba(0,0,0,0.7)" fontFamily="Arial">Walk batter to 1st</text>
                                </g>
                            );
                            if (it.type === 'pitch_bunt') return (
                                <g key={`ib-${idx}`} className="roll-button" onClick={() => onAction({ type: 'SKIP_IBB' })} cursor="pointer">
                                    <rect x={x} y={ROW1} width={it.w} height={ROW1_H} rx="8" fill="#e94560" stroke="#ff6b8a" strokeWidth="2"/>
                                    <text x={x + it.w / 2} y={ROW1 + 32} textAnchor="middle" fontSize="24" fill="white" fontWeight="normal" fontFamily="Impact">READY TO PITCH</text>
                                    <text x={x + it.w / 2} y={ROW1 + 58} textAnchor="middle" fontSize="15" fill="rgba(255,255,255,0.7)" fontFamily="Arial">Bunt option next</text>
                                </g>
                            );
                            if (it.type === 'rp') return (
                                <g key={`ib-${idx}`} className="roll-button" onClick={() => onAction({ type: 'USE_ICON', cardId: fieldingTeam.pitcher.cardId, icon: 'RP' })} cursor="pointer">
                                    <rect x={x} y={ROW1} width={it.w} height={ROW1_H} rx="6" fill="#60a5fa" stroke="#93c5fd" strokeWidth="1.5"/>
                                    <text x={x + it.w / 2} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">RP ICON (+3 CTRL)</text>
                                    <text x={x + it.w / 2} y={ROW1 + 58} textAnchor="middle" fontSize="15" fill="rgba(0,0,0,0.7)" fontFamily="Arial">Rest of inning</text>
                                </g>
                            );
                            if (it.type === 'roll_pitch') return (
                                <g key={`ib-${idx}`} className="roll-button" onClick={() => onAction({ type: 'ROLL_PITCH' })} cursor="pointer">
                                    <rect x={x} y={ROW1} width={it.w} height={ROW1_H} rx="8" fill="#e94560" stroke="#ff6b8a" strokeWidth="2"/>
                                    <text x={x + it.w / 2} y={ROW1 + 32} textAnchor="middle" fontSize="24" fill="white" fontWeight="normal" fontFamily="Impact">ROLL PITCH</text>
                                    <text x={x + it.w / 2} y={ROW1 + 58} textAnchor="middle" fontSize="12" fill="rgba(255,255,255,0.9)" fontFamily="monospace">{pitchMath}</text>
                                </g>
                            );
                            return (
                                <g key={`ib-${idx}`} className="roll-button" onClick={() => onAction({ type: 'ROLL_PITCH', useIcon20: true })} cursor="pointer">
                                    <rect x={x} y={ROW1} width={it.w} height={ROW1_H} rx="8" fill="#60a5fa" stroke="#93c5fd" strokeWidth="2"/>
                                    <text x={x + it.w / 2} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">USE 20 ICON</text>
                                    <text x={x + it.w / 2} y={ROW1 + 58} textAnchor="middle" fontSize="12" fill="rgba(0,0,0,0.8)" fontFamily="monospace">{pitch20Math}</text>
                                </g>
                            );
                        })}
                    </g>
                );
            })()}

            {/* Bunt decision phase: offense can sac bunt */}
            {!state.isOver && isMyTurn && state.phase === 'bunt_decision' && (
                <g>
                    <g className="roll-button" onClick={() => onAction({ type: 'SAC_BUNT' })} cursor="pointer">
                        <rect x={CX - 196} y={ROW1} width="190" height={ROW1_H} rx="6" fill="#8b5cf6" stroke="#a78bfa" strokeWidth="1.5"/>
                        <text x={CX - 101} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="white" fontWeight="normal" fontFamily="Impact">SAC BUNT</text>
                        <text x={CX - 101} y={ROW1 + 58} textAnchor="middle" fontSize="15" fill="rgba(255,255,255,0.75)" fontFamily="Arial">Batter out, runners advance</text>
                    </g>
                    <g className="roll-button" onClick={() => onAction({ type: 'SKIP_BUNT' })} cursor="pointer">
                        <rect x={CX + 6} y={ROW1} width="160" height={ROW1_H} rx="6" fill="#334155" stroke="#64748b" strokeWidth="1.5"/>
                        <text x={CX + 86} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#ccc" fontWeight="normal" fontFamily="Impact">NO BUNT</text>
                        <text x={CX + 86} y={ROW1 + 58} textAnchor="middle" fontSize="15" fill="rgba(255,255,255,0.75)" fontFamily="Arial">Proceed to pitch</text>
                    </g>
                </g>
            )}

            {/* Pitch phase — with optional 20/RP icons */}
            {!state.isOver && isMyTurn && state.phase === 'pitch' && (() => {
                const has20 = !state.icon20UsedThisInning && fieldingTeam.pitcher.icons?.includes('20');
                const pRpUsed = !!fieldingTeam.iconUsage?.[fieldingTeam.pitcher.cardId]?.['RP'];
                const hasRP = state.inning > 6 && !pRpUsed && fieldingTeam.pitcher.icons?.includes('RP');
                const items: { type: string; w: number }[] = [];
                items.push({ type: 'roll_pitch', w: 200 });
                if (has20) items.push({ type: '20', w: 210 });
                if (hasRP) items.push({ type: 'rp', w: 190 });
                const pgap = 10;
                const ptotalW = items.reduce((s, it) => s + it.w, 0) + (items.length - 1) * pgap;
                let px = CX - ptotalW / 2;
                return (
                    <g>
                        {items.map((it, idx) => {
                            const x = px; px += it.w + pgap;
                            if (it.type === 'roll_pitch') return (
                                <g key={`p-${idx}`} className="roll-button" onClick={() => onAction({ type: 'ROLL_PITCH' })} cursor="pointer">
                                    <rect x={x} y={ROW1} width={it.w} height={ROW1_H} rx="8" fill="#e94560" stroke="#ff6b8a" strokeWidth="2"/>
                                    <text x={x + it.w / 2} y={ROW1 + 32} textAnchor="middle" fontSize="24" fill="white" fontWeight="normal" fontFamily="Impact" letterSpacing="2">ROLL PITCH</text>
                                    <text x={x + it.w / 2} y={ROW1 + 58} textAnchor="middle" fontSize="12" fill="rgba(255,255,255,0.9)" fontFamily="monospace">{pitchMath}</text>
                                </g>
                            );
                            if (it.type === '20') return (
                                <g key={`p-${idx}`} className="roll-button" onClick={() => onAction({ type: 'ROLL_PITCH', useIcon20: true })} cursor="pointer">
                                    <rect x={x} y={ROW1} width={it.w} height={ROW1_H} rx="8" fill="#60a5fa" stroke="#93c5fd" strokeWidth="2"/>
                                    <text x={x + it.w / 2} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">USE 20 ICON</text>
                                    <text x={x + it.w / 2} y={ROW1 + 58} textAnchor="middle" fontSize="12" fill="rgba(0,0,0,0.8)" fontFamily="monospace">{pitch20Math}</text>
                                </g>
                            );
                            return (
                                <g key={`p-${idx}`} className="roll-button" onClick={() => onAction({ type: 'USE_ICON', cardId: fieldingTeam.pitcher.cardId, icon: 'RP' })} cursor="pointer">
                                    <rect x={x} y={ROW1} width={it.w} height={ROW1_H} rx="6" fill="#60a5fa" stroke="#93c5fd" strokeWidth="1.5"/>
                                    <text x={x + it.w / 2} y={ROW1 + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">RP ICON (+3 CTRL)</text>
                                    <text x={x + it.w / 2} y={ROW1 + 58} textAnchor="middle" fontSize="15" fill="rgba(0,0,0,0.7)" fontFamily="Arial">Rest of inning</text>
                                </g>
                            );
                        })}
                    </g>
                );
            })()}

            {/* Swing phase */}
            {!state.isOver && isMyTurn && state.phase === 'swing' && (
                <g className="roll-button" onClick={() => onAction({ type: 'ROLL_SWING' })} cursor="pointer">
                    <rect x={CX - 120} y={ROW1} width="240" height={ROW1_H} rx="8" fill="#4ade80" stroke="#6bff9a" strokeWidth="2"/>
                    <text x={CX} y={ROW1 + 32} textAnchor="middle" fontSize="24" fill="#002" fontWeight="normal" fontFamily="Impact,sans-serif" letterSpacing="2">ROLL SWING</text>
                    <text x={CX} y={ROW1 + 58} textAnchor="middle" fontSize="12" fill="rgba(0,0,0,0.8)" fontFamily="monospace">{swingMath}</text>
                </g>
            )}

            {/* Result icons phase: show icon buttons */}
            {!state.isOver && isMyTurn && state.phase === 'result_icons' && state.iconPrompt && (
                <g>
                    <text x={CX} y={LABEL_Y} textAnchor="middle" fontSize="14" fill="#d4a018" fontWeight="normal" fontFamily="Arial">
                        {state.lastOutcome ? `Result: ${outcomeNames[state.lastOutcome] || state.lastOutcome}` : 'Icon Decision'}
                    </text>
                    {(() => {
                        const icons = state.iconPrompt.availableIcons;
                        const btnW = 220;
                        const skipW = 160;
                        const gap = 12;
                        const totalW = icons.length * btnW + skipW + icons.length * gap;
                        let bx = CX - totalW / 2;
                        return (
                            <>
                                {icons.map((ic, i) => {
                                    const x = bx;
                                    bx += btnW + gap;
                                    return (
                                        <g key={`icon-${i}`} className="roll-button" onClick={() => onAction({ type: 'USE_ICON', cardId: ic.cardId, icon: ic.icon })} cursor="pointer">
                                            <rect x={x} y={ROW1} width={btnW} height={ROW1_H} rx="6" fill="#d4a018" stroke="#f0c840" strokeWidth="1.5"/>
                                            <text x={x + btnW / 2} y={ROW1 + 46} textAnchor="middle" fontSize="20" fill="#002" fontWeight="normal" fontFamily="Arial">{ic.description.split(':')[0]}</text>
                                        </g>
                                    );
                                })}
                                <g className="roll-button" onClick={() => onAction({ type: 'SKIP_ICONS' })} cursor="pointer">
                                    <rect x={bx} y={ROW1} width={skipW} height={ROW1_H} rx="6" fill="#334155" stroke="#64748b" strokeWidth="1.5"/>
                                    <text x={bx + skipW / 2} y={ROW1 + 46} textAnchor="middle" fontSize="20" fill="#ccc" fontWeight="normal" fontFamily="Arial">DECLINE</text>
                                </g>
                            </>
                        );
                    })()}
                </g>
            )}

            {/* Extra base offer phase: offense decides whether to send runners */}
            {!state.isOver && isMyTurn && state.phase === 'extra_base_offer' && state.extraBaseEligible && (
                <g>
                    <text x={CX} y={LABEL_Y} textAnchor="middle" fontSize="14" fill="#4ade80" fontWeight="normal" fontFamily="Arial">
                        Send runners for extra bases?
                    </text>
                    {(() => {
                        const runners = state.extraBaseEligible!;
                        const sendable = soloSendable(runners, state.bases);
                        const btnW = 230;
                        const sendAllW = 170;
                        const holdW = 170;
                        const gap = 10;
                        const hasSendAll = runners.length > 1;
                        const truncate = (name: string, max: number) => name.length > max ? name.slice(0, max - 1) + '\u2026' : name;
                        // Try single row first; if too wide, wrap: runners on row 1, sendAll/hold on row 2
                        const singleRowW = sendable.length * (btnW + gap) + (hasSendAll ? sendAllW + gap : 0) + holdW;
                        const MAX_W = MAX_ACTION_W;
                        const wrap = singleRowW > MAX_W;
                        const rowGap = 6;
                        const totalH = wrap ? 2 * ROW1_H + rowGap : ROW1_H;
                        const startY = BOT_TOP + (BOT_H - totalH) / 2;
                        const row1Y = startY;
                        const row2Y = wrap ? startY + ROW1_H + rowGap : startY;
                        // Row 1: runner buttons
                        const row1W = wrap
                            ? sendable.length * btnW + (sendable.length - 1) * gap
                            : singleRowW;
                        let bx = CX - row1W / 2;
                        const runnerBtns = sendable.map((runner, i) => {
                            const x = bx;
                            bx += btnW + gap;
                            const target = (runner as any).targetWithBonuses ?? runner.runnerSpeed;
                            const homeBonus = runner.toBase === 'home' ? 5 : 0;
                            // Derive 2-out bonus from server's target (which uses outsBeforeSwing correctly)
                            const twoOutBonus = target - runner.runnerSpeed - homeBonus;
                            const fb = runner.fromBase === 'second' ? '2nd' : runner.fromBase === 'third' ? '3rd' : '1st';
                            const tb = runner.toBase === 'home' ? 'H' : runner.toBase === 'third' ? '3rd' : '2nd';
                            const parts = [`${runner.runnerSpeed}`];
                            if (homeBonus) parts.push('+5h');
                            if (twoOutBonus > 0) parts.push(`+${twoOutBonus}(2o)`);
                            const bonusText = `${fb}\u2192${tb} Spd ${parts.join('')}=${target}`;
                            return (
                                <g key={`ebo-${i}`} className="roll-button" onClick={() => onAction({ type: 'SEND_RUNNERS', runnerIds: [runner.runnerId] })} cursor="pointer">
                                    <rect x={x} y={row1Y} width={btnW} height={ROW1_H} rx="6" fill="#4ade80" stroke="#6bff9a" strokeWidth="1.5"/>
                                    <text x={x + btnW / 2} y={row1Y + 32} textAnchor="middle" fontSize="20" fill="#002" fontWeight="normal" fontFamily="Impact">SEND: {truncate(runner.runnerName, 14)}</text>
                                    <text x={x + btnW / 2} y={row1Y + 56} textAnchor="middle" fontSize="12" fill="rgba(0,0,0,0.8)" fontFamily="monospace">{bonusText}</text>
                                </g>
                            );
                        });
                        // Row 2 (or end of row 1): send all + hold
                        const row2W = (hasSendAll ? sendAllW + gap : 0) + holdW;
                        let sx = wrap ? CX - row2W / 2 : bx;
                        const sendAllEl = hasSendAll ? (
                            <g className="roll-button" onClick={() => onAction({ type: 'SEND_RUNNERS', runnerIds: runners.map(r => r.runnerId) })} cursor="pointer">
                                <rect x={sx} y={row2Y} width={sendAllW} height={ROW1_H} rx="6" fill="#22c55e" stroke="#4ade80" strokeWidth="1.5"/>
                                <text x={sx + sendAllW / 2} y={row2Y + 32} textAnchor="middle" fontSize="22" fill="#002" fontWeight="normal" fontFamily="Impact">SEND ALL</text>
                                <text x={sx + sendAllW / 2} y={row2Y + 58} textAnchor="middle" fontSize="15" fill="rgba(0,0,0,0.75)" fontFamily="Arial">All runners advance</text>
                            </g>
                        ) : null;
                        if (hasSendAll) sx += sendAllW + gap;
                        const holdEl = (
                            <g className="roll-button" onClick={() => onAction({ type: 'HOLD_RUNNERS' })} cursor="pointer">
                                <rect x={sx} y={row2Y} width={holdW} height={ROW1_H} rx="6" fill="#334155" stroke="#64748b" strokeWidth="1.5"/>
                                <text x={sx + holdW / 2} y={row2Y + 32} textAnchor="middle" fontSize="22" fill="#ccc" fontWeight="normal" fontFamily="Impact">HOLD RUNNERS</text>
                                <text x={sx + holdW / 2} y={row2Y + 58} textAnchor="middle" fontSize="15" fill="rgba(204,204,204,0.75)" fontFamily="Arial">Stay at current bases</text>
                            </g>
                        );
                        return (<>{runnerBtns}{sendAllEl}{holdEl}</>);
                    })()}
                </g>
            )}

            {/* GB Decision phase: defense chooses how to handle ground ball */}
            {!state.isOver && isMyTurn && state.phase === 'gb_decision' && state.gbOptions && (() => {
                const batter = getCurrentBatter(state);
                const ifField = fieldingTeam.totalInfieldFielding || 0;
                const batSpd = batter.speed;
                // Hold uses average of batter speed + lead runner speed
                let leadRunnerSpd = 0;
                if (state.bases.third) { const r = battingTeam.lineup.find(p => p.cardId === state.bases.third); if (r) leadRunnerSpd = r.speed; }
                else if (state.bases.second) { const r = battingTeam.lineup.find(p => p.cardId === state.bases.second); if (r) leadRunnerSpd = r.speed; }
                else if (state.bases.first) { const r = battingTeam.lineup.find(p => p.cardId === state.bases.first); if (r) leadRunnerSpd = r.speed; }
                const avgSpd = leadRunnerSpd ? Math.round((batSpd + leadRunnerSpd) / 2) : batSpd;
                const rollVs = `d20+IF(${ifField}) vs Spd ${batSpd}`;
                const rollVsG = `d20+IF(${ifField}+10) vs Spd ${batSpd}`;
                const holdRollVs = `d20+IF(${ifField}) vs AvgSpd ${avgSpd}`;
                const holdRollVsG = `d20+IF(${ifField}+10) vs AvgSpd ${avgSpd}`;
                const buttons: { label: string; sub: string; choice: string; color: string; needsRoll: boolean; useHoldRoll?: boolean }[] = [];
                if (state.gbOptions.canDP) buttons.push({ label: 'DOUBLE PLAY', sub: rollVs, choice: 'dp', color: '#e94560', needsRoll: true });
                if (state.gbOptions.canForceHome) buttons.push({ label: 'FORCE HOME', sub: 'Out at home, batter to 1st', choice: 'force_home', color: '#8b5cf6', needsRoll: false });
                if (state.gbOptions.canHoldThird) buttons.push({ label: 'HOLD RUNNER', sub: holdRollVs, choice: 'hold', color: '#d4a018', needsRoll: true, useHoldRoll: true });
                if (state.gbOptions.canHoldRunners) buttons.push({ label: 'HOLD RUNNERS', sub: holdRollVs, choice: 'hold', color: '#d4a018', needsRoll: true, useHoldRoll: true });
                if (state.gbOptions.canAdvanceRunners) buttons.push({ label: 'LET ADVANCE', sub: 'Runners advance, out at 1st', choice: 'advance', color: '#334155', needsRoll: false });
                if (!state.gbOptions.canDP && !state.gbOptions.canHoldRunners && !state.gbOptions.canHoldThird && !state.gbOptions.canAdvanceRunners) {
                    buttons.push({ label: 'LET ADVANCE', sub: 'Runners advance', choice: 'advance', color: '#334155', needsRoll: false });
                }
                const gPlayers = state.gbOptions.gPlayers || [];
                const bw = 175, gap = 10;
                const totalW = buttons.length * bw + (buttons.length - 1) * gap;
                const startX = CX - totalW / 2;
                const rows = stackedRows(buttons.some(b => b.needsRoll) ? gPlayers.length : 0);
                return (
                    <g>
                        <text x={CX} y={rows.labelY} textAnchor="middle" fontSize="14" fill="#e94560" fontWeight="normal" fontFamily="Arial">
                            Ground Ball — IF: {ifField}  |  Batter Spd: {batSpd}{leadRunnerSpd ? `  |  Avg Spd: ${avgSpd}` : ''}
                        </text>
                        {buttons.map((btn, i) => (
                            <g key={`gb-${i}`}>
                                <g className="roll-button" onClick={() => onAction({ type: 'GB_DECISION', choice: btn.choice as any })} cursor="pointer">
                                    <rect x={startX + i * (bw + gap)} y={rows.mainY} width={bw} height={ROW1_H} rx="6" fill={btn.color} stroke="rgba(255,255,255,0.3)" strokeWidth="1.5"/>
                                    <text x={startX + i * (bw + gap) + bw / 2} y={rows.mainY + 32} textAnchor="middle" fontSize="22" fill="white" fontWeight="normal" fontFamily="Impact">{btn.label}</text>
                                    <text x={startX + i * (bw + gap) + bw / 2} y={rows.mainY + 58} textAnchor="middle" fontSize="12" fill="rgba(255,255,255,0.9)" fontFamily="monospace">{btn.sub}</text>
                                </g>
                                {btn.needsRoll && gPlayers.map((gp, gi) => (
                                    <GSubButton key={`gb-g-${i}-${gi}`}
                                        x={startX + i * (bw + gap)} y={rows.gY + gi * rows.gPitch} w={bw} h={rows.gH}
                                        title={`USE G: ${gp.name} (${gp.position})`}
                                        math={btn.useHoldRoll ? holdRollVsG : rollVsG}
                                        onClick={() => onAction({ type: 'GB_DECISION', choice: btn.choice as any, goldGloveCardId: gp.cardId })}/>
                                ))}
                            </g>
                        ))}
                    </g>
                );
            })()}

            {/* Steal SB phase: offense decides whether to use SB icon */}
            {!state.isOver && isMyTurn && state.phase === 'steal_sb' && state.pendingSteal && (() => {
                // Could be the lead runner OR a trailing runner — find whoever
                // is currently 'pending-sb'. Show their name + target base.
                const ps: any = state.pendingSteal;
                const targets: any[] = ps.targets || [];
                const t = targets.find(x => x.outcome === 'pending-sb') || targets[0] || ps;
                const arm = ps.catcherArm || 0;
                const bonus = t.throwBonus ?? ps.stealThirdBonus ?? 0;
                return (
                    <g>
                        <text x={CX} y={LABEL_Y} textAnchor="middle" fontSize="14" fill="#4ade80" fontWeight="normal" fontFamily="Arial">
                            {t.runnerName} {t.fromBase ? `(${t.fromBase} → ${t.toBase})` : ''} — Use SB icon for automatic safe?
                        </text>
                        <g className="roll-button" onClick={() => onAction({ type: 'STEAL_SB_DECISION', useSB: true })} cursor="pointer">
                            <rect x={CX - 206} y={ROW1} width="200" height={ROW1_H} rx="6" fill="#4ade80" stroke="#6bff9a" strokeWidth="1.5"/>
                            <text x={CX - 106} y={ROW1 + 32} textAnchor="middle" fontSize="20" fill="#002" fontWeight="normal" fontFamily="Impact">USE SB (AUTO SAFE)</text>
                            <text x={CX - 106} y={ROW1 + 58} textAnchor="middle" fontSize="14" fill="rgba(0,0,0,0.75)" fontFamily="Arial">Runner safe automatically</text>
                        </g>
                        <g className="roll-button" onClick={() => onAction({ type: 'STEAL_SB_DECISION', useSB: false })} cursor="pointer">
                            <rect x={CX + 6} y={ROW1} width="200" height={ROW1_H} rx="6" fill="#334155" stroke="#64748b" strokeWidth="1.5"/>
                            <text x={CX + 106} y={ROW1 + 32} textAnchor="middle" fontSize="20" fill="#ccc" fontWeight="normal" fontFamily="Impact">NORMAL STEAL</text>
                            <text x={CX + 106} y={ROW1 + 58} textAnchor="middle" fontSize="12" fill="rgba(204,204,204,0.85)" fontFamily="monospace">Spd {t.runnerSpeed} vs d20+Arm({arm}){bonus ? `+${bonus}` : ''}</text>
                        </g>
                    </g>
                );
            })()}

            {/* Trailing runner: STEAL or STAY decision */}
            {!state.isOver && isMyTurn && state.phase === 'steal_trailing_decision' && state.pendingSteal && (() => {
                const ps: any = state.pendingSteal;
                const targets: any[] = ps.targets || [];
                const t = targets.find(x => x.outcome === 'pending-go');
                if (!t) return null;
                return (
                    <g>
                        <text x={CX} y={LABEL_Y} textAnchor="middle" fontSize="14" fill="#4ade80" fontWeight="normal" fontFamily="Arial">
                            Trailing runner {t.runnerName} on {t.fromBase} — attempt to steal {t.toBase}?
                        </text>
                        <g className="roll-button" onClick={() => onAction({ type: 'STEAL_TRAILING_DECISION', attempt: true })} cursor="pointer">
                            <rect x={CX - 206} y={ROW1} width="200" height={ROW1_H} rx="6" fill="#4ade80" stroke="#6bff9a" strokeWidth="1.5"/>
                            <text x={CX - 106} y={ROW1 + 32} textAnchor="middle" fontSize="20" fill="#002" fontWeight="normal" fontFamily="Impact">ATTEMPT STEAL</text>
                            <text x={CX - 106} y={ROW1 + 58} textAnchor="middle" fontSize="12" fill="rgba(0,0,0,0.75)" fontFamily="Arial">{t.runnerName} → {t.toBase}</text>
                        </g>
                        <g className="roll-button" onClick={() => onAction({ type: 'STEAL_TRAILING_DECISION', attempt: false })} cursor="pointer">
                            <rect x={CX + 6} y={ROW1} width="200" height={ROW1_H} rx="6" fill="#334155" stroke="#64748b" strokeWidth="1.5"/>
                            <text x={CX + 106} y={ROW1 + 32} textAnchor="middle" fontSize="20" fill="#ccc" fontWeight="normal" fontFamily="Impact">STAY ON {String(t.fromBase).toUpperCase()}</text>
                            <text x={CX + 106} y={ROW1 + 58} textAnchor="middle" fontSize="12" fill="rgba(204,204,204,0.85)" fontFamily="Arial">{t.runnerName} holds</text>
                        </g>
                    </g>
                );
            })()}

            {/* Steal resolve phase: defense decides whether to use G */}
            {!state.isOver && isMyTurn && state.phase === 'steal_resolve' && state.pendingSteal && (() => {
                const ps: any = state.pendingSteal;
                const arm = ps.catcherArm || 0;
                // Multi-target: defense picks which runner to throw at. For
                // single-target steals there's just one. For the auto-advance-
                // first scenario (2nd steals 3rd, 1st on base) there are two —
                // catcher can throw at the lead stealer OR the trailing runner.
                // Only show throw buttons for runners who actually have
                // outcome 'steal' (an SB-iconed runner is auto-safe and not
                // throw-eligible). Fall back to legacy single-target shape
                // when targets[] is missing.
                const allTargets = (ps.targets && ps.targets.length > 0)
                    ? ps.targets
                    : [{ runnerId: ps.runnerId, runnerName: ps.runnerName, runnerSpeed: ps.runnerSpeed,
                         fromBase: ps.fromBase, toBase: ps.toBase, throwBonus: ps.stealThirdBonus || 0,
                         outcome: 'steal' }];
                const targets = allTargets.filter((t: any) => !t.outcome || t.outcome === 'steal');
                if (targets.length === 0) return null;
                const catchers = ps.catcherGPlayers || [];
                const hasG = catchers.length > 0;
                const isMulti = targets.length > 1;
                const btnW = 260;
                const gap = 10;
                const headerY = LABEL_Y;
                const headerText = isMulti
                    ? `Double steal! Catcher chooses throw target.`
                    : `${targets[0].runnerName} stealing ${targets[0].toBase} — defense throws.`;
                // First row: one button per throw target (no G).
                const totalW1 = targets.length * btnW + (targets.length - 1) * gap;
                let bx1 = CX - totalW1 / 2;
                // Under it (only if the catcher has G): the same throws with
                // +10 arm, as compact G rows like the ground-ball and
                // extra-base ones — a second full-height row does not fit
                // between the first and the bottom of the board.
                let bx2 = bx1;
                return (
                    <g>
                        <text x={CX} y={headerY} textAnchor="middle" fontSize="14" fill="#e94560" fontWeight="normal" fontFamily="Arial">
                            {headerText}
                        </text>
                        {/* Plain throw — one button per target */}
                        {targets.map((t: any, i: number) => {
                            const def = `d20+Arm(${arm})${t.throwBonus ? `+${t.throwBonus}(${t.toBase})` : ''} vs Spd ${t.runnerSpeed}`;
                            const x = bx1;
                            bx1 += btnW + gap;
                            return (
                                <g key={`thr-${i}`} className="roll-button" cursor="pointer"
                                   onClick={() => onAction({ type: 'STEAL_G_DECISION', targetRunnerId: t.runnerId })}>
                                    <rect x={x} y={ROW1} width={btnW} height={ROW1_H} rx="6" fill="#334155" stroke="#64748b" strokeWidth="1.5"/>
                                    <text x={x + btnW / 2} y={ROW1 + 30} textAnchor="middle" fontSize="18" fill="#fff" fontWeight="normal" fontFamily="Impact">
                                        THROW TO {String(t.toBase).toUpperCase()}
                                    </text>
                                    <text x={x + btnW / 2} y={ROW1 + 50} textAnchor="middle" fontSize="11" fill="rgba(255,255,255,0.85)" fontFamily="monospace">
                                        ({t.runnerName})
                                    </text>
                                    <text x={x + btnW / 2} y={ROW1 + 66} textAnchor="middle" fontSize="11" fill="rgba(255,255,255,0.7)" fontFamily="monospace">{def}</text>
                                </g>
                            );
                        })}
                        {/* Optional G row: the same throw targets with the catcher's G */}
                        {hasG && targets.map((t: any, i: number) => {
                            const def = `d20+Arm(${arm}+10)${t.throwBonus ? `+${t.throwBonus}(${t.toBase})` : ''} vs Spd ${t.runnerSpeed}`;
                            const x = bx2;
                            bx2 += btnW + gap;
                            return (
                                <GSubButton key={`gt-${i}`} x={x} y={ROW2} w={btnW} h={G_ROW_H}
                                    title={`USE G + THROW TO ${String(t.toBase).toUpperCase()} (${catchers[0].name})`}
                                    math={def}
                                    onClick={() => onAction({ type: 'STEAL_G_DECISION', targetRunnerId: t.runnerId, goldGloveCardId: catchers[0].cardId })}/>
                            );
                        })}
                    </g>
                );
            })()}

            {/* Extra base phase: defense chooses who to throw at (with optional G) */}
            {!state.isOver && isMyTurn && state.phase === 'extra_base' && state.extraBaseEligible && (() => {
                const ofField = fieldingTeam.totalOutfieldFielding || 0;
                const gPlayers = outfieldGPlayers(fieldingTeam);
                const runners = state.extraBaseEligible!;
                const truncate = (name: string, max: number) => name.length > max ? name.slice(0, max - 1) + '\u2026' : name;
                const btnW = 260;
                const gap = 12;
                const totalW = runners.length * btnW + (runners.length - 1) * gap;
                let bx = CX - totalW / 2;
                const rows = stackedRows(gPlayers.length);
                return (
                    <g>
                        <text x={CX} y={rows.labelY} textAnchor="middle" fontSize="14" fill="#e94560" fontWeight="normal" fontFamily="Arial">
                            Runners advancing — OF total: {ofField}  |  Choose who to throw at:
                        </text>
                        {runners.map((runner, i) => {
                            const x = bx;
                            bx += btnW + gap;
                            const target = (runner as any).targetWithBonuses ?? runner.runnerSpeed;
                            return (
                                <g key={`eb-${i}`}>
                                    <g className="roll-button" onClick={() => onAction({ type: 'EXTRA_BASE_THROW', runnerId: runner.runnerId })} cursor="pointer">
                                        <rect x={x} y={rows.mainY} width={btnW} height={ROW1_H} rx="6" fill="#e94560" stroke="#ff6b8a" strokeWidth="1.5"/>
                                        <text x={x + btnW / 2} y={rows.mainY + 32} textAnchor="middle" fontSize="20" fill="white" fontWeight="normal" fontFamily="Impact">THROW: {truncate(runner.runnerName, 16)}</text>
                                        <text x={x + btnW / 2} y={rows.mainY + 58} textAnchor="middle" fontSize="12" fill="rgba(255,255,255,0.9)" fontFamily="monospace">{runner.fromBase}{'\u2192'}{runner.toBase} | d20+OF({ofField}) vs {target}</text>
                                    </g>
                                    {gPlayers.map((gp, gi) => (
                                        <GSubButton key={`eb-g-${i}-${gi}`}
                                            x={x} y={rows.gY + gi * rows.gPitch} w={btnW} h={rows.gH}
                                            title={`USE G: ${gp.name} (${gp.position})`}
                                            math={`d20+OF(${ofField}+10) vs ${target}`}
                                            onClick={() => onAction({ type: 'EXTRA_BASE_THROW', runnerId: runner.runnerId, goldGloveCardId: gp.cardId })}/>
                                    ))}
                                </g>
                            );
                        })}
                    </g>
                );
            })()}

            {/* Waiting for opponent — phase-specific context */}
            {!state.isOver && !isMyTurn && state.phase !== 'sp_roll' && (() => {
                const waitMsg: Record<string, string> = {
                    pre_atbat: 'Batter choosing action...',
                    defense_sub: 'Pitcher choosing action...',
                    ibb_decision: 'Pitcher choosing action...',
                    pitch: 'Pitcher rolling...',
                    swing: 'Batter swinging...',
                    bunt_decision: 'Batter deciding bunt...',
                    gb_decision: 'Defense making fielding play...',
                    extra_base_offer: 'Offense deciding extra bases...',
                    extra_base: 'Defense choosing throw...',
                    steal_sb: 'Runner deciding steal...',
                    steal_trailing_decision: 'Trailing runner deciding steal...',
                    steal_resolve: 'Defense deciding throw...',
                    result_icons: 'Deciding on icon use...',
                    offense_re: 'Batter choosing action...',
                };
                const msg = waitMsg[state.phase] || 'Waiting for opponent...';
                return (
                    <g>
                        <rect x={CX - 160} y={ROW1} width="320" height={ROW1_H} rx="6" fill="rgba(0,0,0,0.6)"/>
                        <text x={CX} y={ROW1 + 46} textAnchor="middle" fontSize="16" fill="#999" fontStyle="italic" fontFamily="Arial">{msg}</text>
                    </g>
                );
            })()}

            {/* Game over — hold off until dice settle so the last roll is visible */}
            {state.isOver && !diceAnimating && (() => {
                const iWon = state.winnerId === (myRole === 'home' ? state.homeTeam.userId : state.awayTeam.userId);
                const color = iWon ? '#4ade80' : '#e94560';
                return (
                    <g>
                        <rect x={CX - 200} y={ROW1 - 10} width="400" height="86" rx="10" fill="rgba(0,0,0,0.9)" stroke={color} strokeWidth="2"/>
                        <text x={CX} y={ROW1 + 22} textAnchor="middle" fontSize="30" fill={color} fontWeight="normal" fontFamily="Impact,sans-serif" letterSpacing="3">
                            {iWon ? 'YOU WIN!' : 'YOU LOSE!'}
                        </text>
                        <text x={CX} y={ROW1 + 58} textAnchor="middle" fontSize="22" fill="white" fontWeight="normal" fontFamily="Impact,sans-serif" letterSpacing="2">
                            {state.score.away} {'\u2013'} {state.score.home}
                        </text>
                        {/* Ready-up toggle for the next series game. Clicking
                            toggles your flag; GamePage auto-advances once both
                            players are ready, so you can freely browse box
                            score / logs / dice rolls while waiting. */}
                        {onToggleReadyForNext && seriesStatus === 'in-progress' && (() => {
                            const fill = myReadyForNext ? '#4ade80' : '#d4a018';
                            const stroke = myReadyForNext ? '#86efac' : '#f0c840';
                            const label = myReadyForNext ? 'READY ✓' : 'READY UP';
                            const subLabel = myReadyForNext
                                ? 'Click to cancel'
                                : 'Toggle ready for next game';
                            const oppState = oppReadyForNext ? 'Opponent: READY ✓' : 'Opponent: not ready';
                            const oppColor = oppReadyForNext ? '#4ade80' : '#94a3b8';
                            return (
                                <>
                                    <g cursor="pointer" className="roll-button" onClick={onToggleReadyForNext}>
                                        <rect x={CX + 210} y={ROW1 - 10} width="180" height="86" rx="10" fill={fill} stroke={stroke} strokeWidth="2"/>
                                        <text x={CX + 300} y={ROW1 + 32} textAnchor="middle" fontSize="20" fill="#002" fontWeight="normal" fontFamily="Impact,sans-serif" letterSpacing="2">{label}</text>
                                        <text x={CX + 300} y={ROW1 + 58} textAnchor="middle" fontSize="11" fill="rgba(0,0,0,0.7)" fontFamily="Arial">{subLabel}</text>
                                    </g>
                                    {/* Opponent indicator below the Ready button */}
                                    <text x={CX + 300} y={ROW1 + 92} textAnchor="middle" fontSize="11" fill={oppColor} fontFamily="Arial" fontWeight="600" letterSpacing="1">{oppState}</text>
                                </>
                            );
                        })()}
                        {/* Fallback: legacy NEXT GAME button if no toggle handler is wired */}
                        {!onToggleReadyForNext && onNextSeriesGame && seriesStatus === 'in-progress' && (
                            <g cursor="pointer" className="roll-button" onClick={onNextSeriesGame}>
                                <rect x={CX + 210} y={ROW1 - 10} width="180" height="86" rx="10" fill="#d4a018" stroke="#f0c840" strokeWidth="2"/>
                                <text x={CX + 300} y={ROW1 + 32} textAnchor="middle" fontSize="20" fill="#002" fontWeight="normal" fontFamily="Impact,sans-serif" letterSpacing="2">NEXT GAME</text>
                                <text x={CX + 300} y={ROW1 + 58} textAnchor="middle" fontSize="13" fill="rgba(0,0,0,0.7)" fontFamily="Arial">Continue series</text>
                            </g>
                        )}
                        {seriesStatus === 'complete' && (
                            <g>
                                <rect x={CX + 210} y={ROW1 - 10} width="180" height="86" rx="10" fill="rgba(212,160,24,0.15)" stroke="#d4a018" strokeWidth="2"/>
                                <text x={CX + 300} y={ROW1 + 32} textAnchor="middle" fontSize="20" fill="#d4a018" fontWeight="normal" fontFamily="Impact,sans-serif" letterSpacing="2">SERIES OVER</text>
                                <text x={CX + 300} y={ROW1 + 58} textAnchor="middle" fontSize="13" fill="#fff" fontFamily="Arial">Best-of complete</text>
                            </g>
                        )}
                    </g>
                );
            })()}
        </g>
    );
}
