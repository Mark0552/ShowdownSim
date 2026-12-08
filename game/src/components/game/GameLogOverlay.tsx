import { useLayoutEffect, useRef } from 'react';
import './GameBoard.css';

interface GameLogOverlayProps {
    gameLog: string[];
    onClose: () => void;
    /** The live log of a game in progress: open on the latest play and keep
     *  up with new ones while the view is at the bottom. Without it (a
     *  finished game read back from the stats page) the log opens at the
     *  first line, like any other document. */
    follow?: boolean;
}

/**
 * What a game-log line is about. The full log, the footer and the toasts
 * all colour lines from this one classification, so they cannot disagree
 * about what a line is.
 */
export type LogKind =
    | 'inning'  // half-inning divider ("--- Top of 3 ---")
    | 'icon'    // an icon was used
    | 'homer'   // home run
    | 'score'   // a run scored
    | 'out'     // an out was recorded
    | 'hit'     // single / double / triple
    | 'play'    // a result with no run or out of its own: steal, safe call, runner advance, walk-off
    | 'sub'     // pinch hitter / pinch runner / pitching change / defensive sub
    | 'other';

// Every pattern matches whole words only. Log lines carry player names and
// free text, so a bare substring test colours "Runners held" and "Runelvys
// Hernandez" as runs, and "Double Play" as a double.
const OUT_RE = /\b(strikeout|ground ball|fly ball|popup|popped up|double play|dp|caught stealing|thrown out|batter out|force out)\b/i;

/**
 * Classify one log line. The order is the precedence when a line fits
 * more than one kind: a run that scores on an out is a score, and an out
 * is checked before a hit so "Double Play" is never read as a double.
 */
export function classifyLogEntry(entry: string): LogKind {
    if (entry.startsWith('---')) return 'inning';
    if (/\bicon\b/i.test(entry)) return 'icon';
    // "2-run homer!", not a player called Homer.
    if (/\bhome run\b|-run homer\b/i.test(entry)) return 'homer';
    if (/\bscores\b/i.test(entry)) return 'score';
    if (OUT_RE.test(entry)) return 'out';
    if (/\b(single|double|triple)\b/i.test(entry)) return 'hit';
    if (/\b(steals|safe|advances|walk-off)\b/i.test(entry)) return 'play';
    if (/\bpinch-(hits|runs)\b|\breplaces\b/i.test(entry)) return 'sub';
    return 'other';
}

const KIND_CLASS: Partial<Record<LogKind, string>> = {
    inning: 'log-entry-inning',
    homer: 'log-entry-hr',
    hit: 'log-entry-hit',
    score: 'log-entry-hit',
    out: 'log-entry-out',
};

/** How close to the bottom (px) still counts as "following the latest play". */
const FOLLOW_THRESHOLD = 40;

/** Game log overlay — scrolling play-by-play */
export default function GameLogOverlay({ gameLog, onClose, follow = false }: GameLogOverlayProps) {
    const bodyRef = useRef<HTMLDivElement>(null);
    // True while the view sits at the newest entry. Starts true so the live
    // log opens on the latest play; reading back through the game turns it
    // off so arriving plays do not yank the view away.
    const followingRef = useRef(true);

    useLayoutEffect(() => {
        const el = bodyRef.current;
        if (el && follow && followingRef.current) el.scrollTop = el.scrollHeight;
    }, [gameLog.length, follow]);

    const handleScroll = () => {
        const el = bodyRef.current;
        if (el) followingRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_THRESHOLD;
    };

    return (
        <div className="overlay-panel">
            <div className="overlay-panel-header">
                <span className="overlay-panel-title">GAME LOG</span>
                <button className="overlay-close" onClick={onClose}>CLOSE</button>
            </div>
            <div className="overlay-panel-body" ref={bodyRef} onScroll={handleScroll}>
                <div className="game-log-entries">
                    {gameLog.map((entry, i) => (
                        <div key={i} className={KIND_CLASS[classifyLogEntry(entry)] ?? 'log-entry'}>{entry}</div>
                    ))}
                </div>
            </div>
        </div>
    );
}
