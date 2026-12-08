import { useState, useEffect, useRef } from 'react';
import { classifyLogEntry } from './GameLogOverlay';

type Side = 'home' | 'away';
/** Good or bad news for the player watching, or neither. */
export type ToastTone = 'good' | 'bad' | 'neutral';

interface Toast {
    id: number;
    message: string;
    tone: ToastTone;
}

interface GameToastProps {
    gameLog: string[];
    diceAnimating: boolean;
    /** The viewer's side: toasts are tinted from their point of view. */
    myRole: Side;
}

let toastId = 0;
const TOAST_DURATION = 3000;
const MAX_VISIBLE = 5;

/** Icons the fielding team plays, and icons the batting team plays. */
const DEFENSE_ICONS = new Set(['K', 'G', '20', 'RP', 'CY']);
const OFFENSE_ICONS = new Set(['V', 'HR', 'SB', 'S']);

/** The icon a log line reports using ("K icon used!", "V (Veteran) icon used!", "... (SB icon)"), if any. */
function iconInEntry(entry: string): string | null {
    const m = /\((SB) icon\)/.exec(entry)
        || /^(K|G|20|RP|CY|V|HR|SB|S)\b(?: \([^)]*\))?(?: icon\b| from\b)/.exec(entry);
    return m ? m[1] : null;
}

/**
 * Whom a log line is good news for: the batting side (1), the fielding
 * side (-1), or nobody in particular (0). The bare swing line stays
 * neutral; the line that follows it (homer, run scored, out) carries the
 * result.
 */
export function battingImpact(entry: string): 1 | -1 | 0 {
    if (entry.startsWith('Swing:')) return 0;
    const icon = iconInEntry(entry);
    if (icon) return OFFENSE_ICONS.has(icon) ? 1 : DEFENSE_ICONS.has(icon) ? -1 : 0;
    switch (classifyLogEntry(entry)) {
        case 'homer':
        case 'score':
        case 'hit':
        case 'play':
            return 1;
        case 'out':
            return -1;
        default:
            return 0;
    }
}

/** The half-inning a log line was written in, from the "--- Top of 3 ---" markers before it. */
export function halfAt(gameLog: string[], index: number): 'top' | 'bottom' {
    for (let i = index; i >= 0; i--) {
        const m = /^--- (Top|Bottom) of \d+/.exec(gameLog[i] ?? '');
        if (m) return m[1] === 'Top' ? 'top' : 'bottom';
    }
    return 'top';
}

/** Green for good news for the viewer, red for bad, gold for neither. */
export function toastTone(entry: string, half: 'top' | 'bottom', myRole: Side): ToastTone {
    const impact = battingImpact(entry);
    if (impact === 0) return 'neutral';
    const iAmBatting = (half === 'top') === (myRole === 'away');
    return (impact === 1) === iAmBatting ? 'good' : 'bad';
}

function shouldToast(entry: string): boolean {
    // Skip only pure-math pitch lines — everything else (including Swing + outcome) shows
    if (/^Pitch: \d/.test(entry)) return false;
    return true;
}

export default function GameToast({ gameLog, diceAnimating, myRole }: GameToastProps) {
    const [toasts, setToasts] = useState<Toast[]>([]);
    const prevLogLenRef = useRef(gameLog?.length || 0);
    const pendingQueueRef = useRef<Toast[]>([]);
    // Dedupe: track messages shown in the last 5 seconds so identical entries
    // (e.g., a defensive play that emits the same line twice via different
    // server paths) don't toast multiple times.
    const recentMessagesRef = useRef<Map<string, number>>(new Map());
    const DEDUPE_WINDOW_MS = 5000;

    // Collect new log entries; flush when dice not animating
    useEffect(() => {
        const logLen = gameLog?.length || 0;
        if (logLen > prevLogLenRef.current) {
            const newEntries = gameLog.slice(prevLogLenRef.current);
            const now = Date.now();
            // Prune expired dedupe entries
            for (const [msg, ts] of recentMessagesRef.current) {
                if (now - ts > DEDUPE_WINDOW_MS) recentMessagesRef.current.delete(msg);
            }
            // The half each line belongs to: a third out and the next
            // half's marker arrive in the same batch.
            let half = halfAt(gameLog, prevLogLenRef.current - 1);
            for (const entry of newEntries) {
                const marker = /^--- (Top|Bottom) of \d+/.exec(entry);
                if (marker) half = marker[1] === 'Top' ? 'top' : 'bottom';
                if (!shouldToast(entry)) continue;
                const msg = entry.replace(/^---\s*/, '').replace(/\s*---$/, '');
                // Skip if same message already pending
                if (pendingQueueRef.current.some(t => t.message === msg)) continue;
                // Skip if same message was shown within dedupe window
                if (recentMessagesRef.current.has(msg)) continue;
                recentMessagesRef.current.set(msg, now);
                pendingQueueRef.current.push({
                    id: ++toastId,
                    message: msg,
                    tone: toastTone(entry, half, myRole),
                });
            }
            prevLogLenRef.current = logLen;
        } else if (logLen < prevLogLenRef.current) {
            prevLogLenRef.current = logLen;
        }
    }, [gameLog, myRole]);

    // Flush pending toasts once dice animation finishes (staggered so they're readable)
    useEffect(() => {
        if (diceAnimating) return;
        if (pendingQueueRef.current.length === 0) return;

        const pending = pendingQueueRef.current;
        pendingQueueRef.current = [];

        pending.forEach((toast, i) => {
            setTimeout(() => {
                setToasts(prev => [...prev, toast].slice(-MAX_VISIBLE));
                setTimeout(() => {
                    setToasts(prev => prev.filter(t => t.id !== toast.id));
                }, TOAST_DURATION);
            }, i * 400);
        });
    }, [diceAnimating, gameLog]);

    if (toasts.length === 0) return null;

    const toneColors: Record<ToastTone, string> = {
        good: '#4ade80',
        bad: '#e94560',
        neutral: '#d4a018',
    };

    // Placement and size live in GameBoard.css (.game-toasts): below the
    // scoreboard rather than over it, and phone-sized on a phone.
    return (
        <div className="game-toasts">
            {toasts.map(toast => (
                <div key={toast.id} className="game-toast"
                    style={{
                        '--toast-color': toneColors[toast.tone],
                        // Inline, as it always was: screenshot tooling finds
                        // a toast on screen by this style.
                        animation: 'toastSlideDown 0.3s ease-out',
                    } as React.CSSProperties}>
                    {toast.message}
                </div>
            ))}
        </div>
    );
}
