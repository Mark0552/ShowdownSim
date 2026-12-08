import { classifyLogEntry, type LogKind } from './GameLogOverlay';

const KIND_COLOR: Partial<Record<LogKind, string>> = {
    inning: '#d4a018',
    icon: '#4ade80',
    homer: '#e94560',
    score: '#e94560',
    out: '#ff6060',
};

const FOOTER_BTN: React.CSSProperties = {
    background: 'rgba(10, 20, 40, 0.85)', border: '1px solid #d4a018', borderRadius: 3,
    padding: '1px 6px', cursor: 'pointer', fontSize: 9, color: '#d4a018',
    fontFamily: 'Arial', fontWeight: 600, letterSpacing: 1,
};

interface Props {
    /** SVG coordinates for the foreignObject wrapper. */
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    /** Frozen log slice — entries that have already settled (i.e. dice not animating). */
    displayedGameLog: string[];
    onShowDiceRolls: () => void;
    onShowFullLog: () => void;
}

/**
 * Running game-log footer with the last ~12 entries (color-coded) plus
 * DICE ROLLS / EXPAND buttons. Desktop only: wrapped in a <foreignObject>
 * for placement inside the game-board SVG. The mobile layout has no inline
 * log; its menu sheet opens the full log instead.
 */
export default function GameLogFooter({
    x, y, width, height,
    displayedGameLog,
    onShowDiceRolls, onShowFullLog,
}: Props) {
    return (
        <foreignObject x={x} y={y} width={width} height={height}>
            {/* A column: the buttons sit in their own row above the log, so
                they never cover its top entry. */}
            <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4, flex: '0 0 auto', padding: '2px 2px 0' }}>
                    <button onClick={onShowDiceRolls} title="Show dice rolls and per-player averages" style={FOOTER_BTN}>DICE ROLLS</button>
                    <button onClick={onShowFullLog} title="Expand log" style={FOOTER_BTN}>EXPAND</button>
                </div>
                <div ref={(el) => { if (el) el.scrollTop = el.scrollHeight; }} style={{
                    flex: '1 1 auto', minHeight: 0, width: '100%', overflowY: 'auto', overflowX: 'hidden',
                    padding: '2px 6px 4px', boxSizing: 'border-box',
                    display: 'flex', flexDirection: 'column', justifyContent: 'flex-end',
                    scrollbarWidth: 'thin', scrollbarColor: '#d4a01840 transparent',
                }}>
                    {displayedGameLog.slice(-12).map((entry: string, i: number) => {
                        const kind = classifyLogEntry(entry);
                        const isInning = kind === 'inning';
                        const color = KIND_COLOR[kind] ?? '#8aade0';
                        return (
                            <div key={`gl-${i}`} style={{
                                fontSize: isInning ? '12px' : '11px',
                                color, fontFamily: 'Arial, sans-serif',
                                padding: '1px 0', lineHeight: '1.3',
                                borderTop: isInning ? '1px solid #d4a01840' : 'none',
                                marginTop: isInning ? '3px' : '0',
                            }}>
                                {entry}
                            </div>
                        );
                    })}
                </div>
            </div>
        </foreignObject>
    );
}
