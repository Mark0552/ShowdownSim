import type { PlayerSlot, TeamState } from '../../engine/gameEngine';
import ModalFrame from './ModalFrame';
import './GameBoard.css';

/** The numbers that matter when picking or scouting a sub, in the same
 *  "A | B" style as the substitution modal's rows. */
function statLine(p: PlayerSlot): string {
    if (p.type === 'pitcher') {
        // Starters are listed under STARTING ROTATION, which says it already.
        const role = p.role !== 'Starter' ? p.role : undefined;
        return [`Ctrl ${p.control ?? 0}`, `IP ${p.ip ?? 0}`, role].filter(Boolean).join(' | ');
    }
    const positions = (p.positions || []).map(x => `${x.position}+${x.fielding}`).join(' ') || 'DH';
    return `OB ${p.onBase} | Spd ${p.speed} | ${positions}`;
}

interface BullpenPanelProps {
    team: TeamState;
    side: 'home' | 'away';
    /** The viewer's side. When given, the title says whose panel this is
     *  (MY / OPP) instead of HOME / AWAY, which the phone shows nowhere. */
    myRole?: 'home' | 'away';
    onClose: () => void;
    onHover: (player: PlayerSlot, e: React.MouseEvent) => void;
    onLeave: () => void;
}

/** Bullpen / bench / starting-rotation panel. Wrapped in <ModalFrame> for
 *  visual consistency with SubstitutionModal and DefenseSetupModal — same
 *  gold-bordered panel, sticky header, scrollable body, × close on mobile.
 *
 *  Note: this used to be a `position: absolute` side-panel anchored to the
 *  team's strip on desktop. Converting to a centered modal removes the
 *  "anchored near the BENCH/PEN button" subtlety, but the modal-with-
 *  backdrop pattern is clearer and matches the rest of the in-game popups. */
export default function BullpenPanel({ team, side, myRole, onClose, onHover, onLeave }: BullpenPanelProps) {
    const label = myRole ? (side === myRole ? 'MY' : 'OPP') : side === 'away' ? 'AWAY' : 'HOME';
    const activePitcherId = team.pitcher.cardId;

    // Available bullpen: relievers/closers not currently pitching and not starters
    const availableBullpen = (team.bullpen || []).filter(p => p.role !== 'Starter' && p.cardId !== activePitcherId);

    // Available bench: hitters from bench
    const availableBench = (team.bench || []);

    // Players who have left the game. The server drops them from lineup /
    // bullpen / bench / pitcher and keeps their card only in archivedPlayers.
    const archived = team.archivedPlayers || {};
    const usedPlayerIds = team.usedPlayers || [];
    const usedWithInfo = usedPlayerIds.map(id => ({ id, player: archived[id] ?? null }));

    // Starting rotation: all starters (including active pitcher if they're a starter),
    // sorted SP1 → SP4 by their assignedPosition (Starter-1, Starter-2, etc.)
    const inactiveStarters = (team.bullpen || []).filter(p => p.role === 'Starter');
    const activeIsStarter = team.pitcher.role === 'Starter';
    // Include used starters (subbed out this game) in the rotation, not in "not available"
    const usedStarters = usedWithInfo
        .map(u => u.player)
        .filter((p): p is PlayerSlot => !!p && p.type === 'pitcher' && p.role === 'Starter');
    const usedStarterIds = new Set(usedStarters.map(p => p.cardId));
    const allStarters = [
        ...(activeIsStarter ? [team.pitcher] : []),
        ...inactiveStarters,
        ...usedStarters,
    ];
    const getSpNum = (p: PlayerSlot) => {
        const match = p.assignedPosition?.match(/Starter-(\d+)/);
        return match ? parseInt(match[1]) : 99;
    };
    const startingRotation = [...allStarters].sort((a, b) => getSpNum(a) - getSpNum(b));

    const usedBench = usedWithInfo.filter(u => u.player?.type === 'hitter');
    // Relievers, plus anyone with no archived card (states saved before
    // archivedPlayers existed), who cannot be classified.
    const usedBullpen = usedWithInfo.filter(u => u.player?.type !== 'hitter' && !usedStarterIds.has(u.id));

    const renderUsedRow = (u: { id: string; player: PlayerSlot | null }, key: string) => {
        const player = u.player;
        // Card ids are "Name|Yr|Ed|#|Team": fall back to the name part when
        // the card itself is not available.
        const name = player?.name || u.id.split('|')[0];
        return (
            <div key={key} className="bp-card" style={{ opacity: 0.4 }}
                onMouseEnter={player ? (e) => onHover(player, e) : undefined}
                onMouseLeave={player ? onLeave : undefined}>
                {player?.imagePath && <img src={player.imagePath} alt="" />}
                <div className="bp-card-info">
                    <span className="bp-card-name" style={{ color: '#666' }}>{name}</span>
                </div>
            </div>
        );
    };

    return (
        <ModalFrame
            title={`${label} BULLPEN & BENCH`}
            onClose={onClose}
            panelClassName="bp-panel"
            bodyClassName="mf-body-default bp-body"
        >
            <div className="bp-cards">
            {/* Available Bullpen */}
            {availableBullpen.length > 0 && (
                <>
                    <div className="bp-section-label">AVAILABLE BULLPEN ({availableBullpen.length})</div>
                    {availableBullpen.map((p, i) => (
                        <div key={`bp-${i}`} className="bp-card" onMouseEnter={(e) => onHover(p, e)} onMouseLeave={onLeave}>
                            <img src={p.imagePath} alt="" />
                            <div className="bp-card-info">
                                <span className="bp-card-name">{p.name}</span>
                                <span className="bp-card-stats">{statLine(p)}</span>
                                {p.icons && p.icons.length > 0 && (
                                    <span className="bp-card-icons">{p.icons.join(' ')}</span>
                                )}
                            </div>
                        </div>
                    ))}
                </>
            )}

            {/* Available Bench */}
            {availableBench.length > 0 && (
                <>
                    <div className="bp-section-label">AVAILABLE BENCH ({availableBench.length})</div>
                    {availableBench.map((p, i) => (
                        <div key={`bn-${i}`} className="bp-card" onMouseEnter={(e) => onHover(p, e)} onMouseLeave={onLeave}>
                            <img src={p.imagePath} alt="" />
                            <div className="bp-card-info">
                                <span className="bp-card-name">{p.name}</span>
                                <span className="bp-card-stats">{statLine(p)}</span>
                                {p.icons && p.icons.length > 0 && (
                                    <span className="bp-card-icons">{p.icons.join(' ')}</span>
                                )}
                            </div>
                        </div>
                    ))}
                </>
            )}

            {/* Starting Rotation */}
            {startingRotation.length > 0 && (
                <>
                    <div className="bp-section-label" style={{ color: '#4a7a9a' }}>STARTING ROTATION ({startingRotation.length})</div>
                    {startingRotation.map((p, i) => {
                        const isActive = p.cardId === activePitcherId;
                        const isUsed = usedStarterIds.has(p.cardId);
                        const spNum = getSpNum(p);
                        return (
                            <div key={`sp-${i}`} className="bp-card" style={{
                                opacity: isActive ? 1 : isUsed ? 0.45 : 0.6,
                                border: isActive ? '1px solid #4ade80' : isUsed ? '1px solid #e94560' : 'none',
                                borderRadius: (isActive || isUsed) ? '4px' : undefined,
                                background: isActive ? 'rgba(74, 222, 128, 0.08)' : isUsed ? 'rgba(233, 69, 96, 0.08)' : undefined,
                            }} onMouseEnter={(e) => onHover(p, e)} onMouseLeave={onLeave}>
                                <img src={p.imagePath} alt="" />
                                <div className="bp-card-info">
                                    <span className="bp-card-name" style={{ color: isActive ? '#4ade80' : isUsed ? '#e94560' : '#4a7a9a' }}>
                                        SP{spNum} — {p.name}{isActive ? ' ★' : isUsed ? ' (used)' : ''}
                                    </span>
                                    <span className="bp-card-stats">{statLine(p)}</span>
                                </div>
                            </div>
                        );
                    })}
                </>
            )}

            {/* Not Available Bullpen */}
            {usedBullpen.length > 0 && (
                <>
                    <div className="bp-section-label" style={{ color: '#4a3030' }}>NOT AVAILABLE BULLPEN ({usedBullpen.length})</div>
                    {usedBullpen.map((u, i) => renderUsedRow(u, `ubp-${i}`))}
                </>
            )}

            {/* Not Available Bench */}
            {usedBench.length > 0 && (
                <>
                    <div className="bp-section-label" style={{ color: '#4a3030' }}>NOT AVAILABLE BENCH ({usedBench.length})</div>
                    {usedBench.map((u, i) => renderUsedRow(u, `ubn-${i}`))}
                </>
            )}

            {availableBullpen.length === 0 && availableBench.length === 0 && startingRotation.length === 0 && usedPlayerIds.length === 0 && (
                <div className="bp-empty">No bullpen or bench players available</div>
            )}
            </div>
        </ModalFrame>
    );
}
