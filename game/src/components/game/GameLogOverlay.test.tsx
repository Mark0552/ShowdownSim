import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import GameLogOverlay, { classifyLogEntry, type LogKind } from './GameLogOverlay';
import GameLogFooter from './GameLogFooter';
import { battingImpact, halfAt, toastTone } from './GameToast';

// Lines exactly as the server engine writes them.
const SERVER_LINES: [string, LogKind][] = [
    ['--- Top of 3 ---', 'inning'],
    ['--- Bottom of 10 ---', 'inning'],

    ['K icon used! Result changed to Strikeout', 'icon'],
    ['HR icon used! Result upgraded to Home Run!', 'icon'],
    ['S (Silver Slugger) icon! Single upgraded to Double', 'icon'],
    ['20 icon: +3 control for this pitch', 'icon'],
    ['Ichiro Suzuki steals third! (SB icon)', 'icon'],

    ['Swing: 20 -> HOME RUN', 'homer'],
    ['2-run homer!', 'homer'],
    ['Solo home run!', 'homer'],

    ['Runner scores from 3rd on groundout', 'score'],
    ['Derek Jeter scores! Spd 20 vs d20(3)+OF(2)=5', 'score'],
    ["Jorge Posada thrown out at 3rd, but Derek Jeter's run still scores!", 'score'],

    ['Swing: 3 -> Strikeout', 'out'],
    ['Swing: 7 -> Ground Ball', 'out'],
    ['Swing: 9 -> Fly Ball', 'out'],
    ['Swing: 2 -> Popup', 'out'],
    ['Ground Ball — defense decides...', 'out'],
    ['Double Play! d20(12) + IF(3) = 15 > Speed 12', 'out'],
    ['DP avoided — batter safe. d20(2) + IF(3) = 5 <= Speed 12', 'out'],
    ['Batter out at 1st. d20(15) + IF(3) = 18 > Avg Spd 14. Runners held.', 'out'],
    ['Force out at home! Run prevented. Batter reaches 1st (FC).', 'out'],
    ['Derek Jeter caught stealing! Spd 15 vs d20(14)+Arm(4)=18', 'out'],
    ['Derek Jeter thrown out! Target 20 vs d20(18)+OF(4)=22', 'out'],
    ['Bunt popped up — runners hold.', 'out'],

    ['Swing: 12 -> Single', 'hit'],
    ['Swing: 13 -> Single+', 'hit'],
    ['Swing: 16 -> Double', 'hit'],
    ['Swing: 18 -> Triple', 'hit'],

    ['Derek Jeter steals second! Spd 15 vs d20(3)+Arm(4)=7', 'play'],
    ['Batter safe at 1st! d20(2) + IF(3) = 5 <= Avg Spd 14. Runners held.', 'play'],
    ['Runner on 2nd advances to 3rd', 'play'],
    ['Walk-off! Home team wins!', 'play'],

    ['Ruben Sierra pinch-hits for Tony Clark', 'sub'],
    ['Homer Bush pinch-runs for Jason Giambi at first', 'sub'],
    ['Mariano Rivera replaces Mike Mussina on the mound', 'sub'],

    ['Swing: 15 -> Walk', 'other'],
    ['Pitch: 12 + 4 = 16 vs OB 10 -> Runelvys Hernandez\'s chart', 'other'],
    ['Derek Jeter vs Runelvys Hernandez', 'other'],
    ['Sacrifice successful — runners advance.', 'other'],
    ['Runner on 3rd held — 3rd out', 'other'],
    ['Pinch runner not on bench', 'other'],
    ["Starter can't be removed before inning 5 (unless 10+ runs scored)", 'other'],
    ['Derek Jeter attempts to steal second!', 'other'],
    ['Game Over! Home team wins 5-3', 'other'],
];

describe('classifyLogEntry', () => {
    it.each(SERVER_LINES)('%s -> %s', (line, kind) => {
        expect(classifyLogEntry(line)).toBe(kind);
    });
});

describe('full game log', () => {
    const classOf = (line: string) => {
        const { container } = render(<GameLogOverlay gameLog={[line]} onClose={vi.fn()} />);
        return container.querySelector('.game-log-entries > div')?.className;
    };

    it('does not colour a double play as a hit', () => {
        expect(classOf('Double Play! d20(12) + IF(3) = 15 > Speed 12')).toBe('log-entry-out');
        expect(classOf('Swing: 16 -> Double')).toBe('log-entry-hit');
    });

    it('colours home runs, runs and innings', () => {
        expect(classOf('Swing: 20 -> HOME RUN')).toBe('log-entry-hr');
        expect(classOf('Solo home run!')).toBe('log-entry-hr');
        expect(classOf('Runner scores from third')).toBe('log-entry-hit');
        expect(classOf('--- Top of 3 ---')).toBe('log-entry-inning');
        expect(classOf('Derek Jeter vs Runelvys Hernandez')).toBe('log-entry');
    });
});

describe('full game log scrolling', () => {
    // jsdom does no layout, so give the scroll container a size by hand.
    const CONTENT = 1000;
    const VIEWPORT = 200;
    let contentHeight = CONTENT;
    let restore: () => void;

    beforeEach(() => {
        contentHeight = CONTENT;
        const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
        const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight');
        Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get: () => contentHeight });
        Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => VIEWPORT });
        restore = () => {
            if (scrollHeight) Object.defineProperty(Element.prototype, 'scrollHeight', scrollHeight);
            if (clientHeight) Object.defineProperty(Element.prototype, 'clientHeight', clientHeight);
        };
    });
    afterEach(() => restore());

    const lines = (n: number) => Array.from({ length: n }, (_, i) => `Derek Jeter vs Pitcher ${i}`);
    const body = (container: HTMLElement) => container.querySelector('.overlay-panel-body') as HTMLElement;

    it('opens a finished game\'s log (the stats page) at the first line, and leaves it there', () => {
        const { container, rerender } = render(<GameLogOverlay gameLog={lines(80)} onClose={vi.fn()} />);
        expect(body(container).scrollTop).toBe(0);
        contentHeight = 1100;
        rerender(<GameLogOverlay gameLog={lines(88)} onClose={vi.fn()} />);
        expect(body(container).scrollTop).toBe(0);
    });

    it('opens the live log at the latest entry', () => {
        const { container } = render(<GameLogOverlay follow gameLog={lines(80)} onClose={vi.fn()} />);
        expect(body(container).scrollTop).toBe(CONTENT);
    });

    it('follows new entries while the view is at the bottom', () => {
        const { container, rerender } = render(<GameLogOverlay follow gameLog={lines(80)} onClose={vi.fn()} />);
        fireEvent.scroll(body(container));

        contentHeight = 1100;
        rerender(<GameLogOverlay follow gameLog={lines(88)} onClose={vi.fn()} />);
        expect(body(container).scrollTop).toBe(1100);
    });

    it('stays put when the user has scrolled back through the game', () => {
        const { container, rerender } = render(<GameLogOverlay follow gameLog={lines(80)} onClose={vi.fn()} />);
        body(container).scrollTop = 300;
        fireEvent.scroll(body(container));

        contentHeight = 1100;
        rerender(<GameLogOverlay follow gameLog={lines(88)} onClose={vi.fn()} />);
        expect(body(container).scrollTop).toBe(300);

        // Scrolling back down to the end resumes following.
        body(container).scrollTop = 1100 - VIEWPORT;
        fireEvent.scroll(body(container));
        contentHeight = 1200;
        rerender(<GameLogOverlay follow gameLog={lines(96)} onClose={vi.fn()} />);
        expect(body(container).scrollTop).toBe(1200);
    });
});

describe('game log footer', () => {
    const DEFAULT = 'rgb(138, 173, 224)';
    const SCORE = 'rgb(233, 69, 96)';
    const OUT = 'rgb(255, 96, 96)';

    const colorOf = (line: string) => {
        const { getByText, unmount } = render(
            <svg><GameLogFooter displayedGameLog={[line]} onShowDiceRolls={vi.fn()} onShowFullLog={vi.fn()} /></svg>,
        );
        const color = getByText(line).style.color;
        unmount();
        return color;
    };

    it('does not colour "Runner" / "Runelvys" lines as runs', () => {
        expect(colorOf('Runner on 2nd advances to 3rd')).toBe(DEFAULT);
        expect(colorOf('Homer Bush pinch-runs for Jason Giambi at first')).toBe(DEFAULT);
        expect(colorOf('Derek Jeter vs Runelvys Hernandez')).toBe(DEFAULT);
        expect(colorOf('Batter safe at 1st! d20(2) + IF(3) = 5 <= Avg Spd 14. Runners held.')).toBe(DEFAULT);
    });

    it('colours outs as outs even when the line mentions runners', () => {
        expect(colorOf('Batter out at 1st. d20(15) + IF(3) = 18 > Avg Spd 14. Runners held.')).toBe(OUT);
        expect(colorOf('Force out at home! Run prevented. Batter reaches 1st (FC).')).toBe(OUT);
    });

    it('still colours real scoring plays', () => {
        expect(colorOf('Runner scores from 3rd on groundout')).toBe(SCORE);
        expect(colorOf('Swing: 20 -> HOME RUN')).toBe(SCORE);
        expect(colorOf('2-run homer!')).toBe(SCORE);
    });
});

describe('toast colour', () => {
    it('knows whom a line is good news for: the batting side or the fielding side', () => {
        expect(battingImpact('Runner scores from third')).toBe(1);
        expect(battingImpact('Solo home run!')).toBe(1);
        expect(battingImpact('Derek Jeter steals second! Spd 15 vs d20(3)+Arm(4)=7')).toBe(1);
        expect(battingImpact('Double Play! d20(12) + IF(3) = 15 > Speed 12')).toBe(-1);
        expect(battingImpact('Ground Ball — defense decides...')).toBe(-1);
        // Icons belong to whoever holds the card.
        expect(battingImpact('K icon used! Result changed to Strikeout')).toBe(-1);
        expect(battingImpact('20 icon: +3 control for this pitch')).toBe(-1);
        expect(battingImpact('RP icon: +3 control for this inning')).toBe(-1);
        expect(battingImpact('CY icon: Johan Santana threw a 1-2-3 inning! +1 effective IP')).toBe(-1);
        expect(battingImpact('G (Gold Glove) from Derek Jeter: +10 to infield fielding!')).toBe(-1);
        expect(battingImpact('HR icon used! Result upgraded to Home Run!')).toBe(1);
        expect(battingImpact('V (Veteran) icon used! Rerolling...')).toBe(1);
        expect(battingImpact('S (Silver Slugger) icon! Single upgraded to Double')).toBe(1);
        expect(battingImpact('Juan Pierre steals second! (SB icon)')).toBe(1);
    });

    it('keeps swing, matchup, substitution and inning lines neutral', () => {
        expect(battingImpact('Swing: 3 -> Strikeout')).toBe(0);
        expect(battingImpact('Swing: 20 -> HOME RUN')).toBe(0);
        expect(battingImpact('Derek Jeter vs Runelvys Hernandez')).toBe(0);
        expect(battingImpact('Mariano Rivera replaces Mike Mussina on the mound')).toBe(0);
        expect(battingImpact('--- Top of 3 ---')).toBe(0);
    });

    it('tints from the viewer\'s side: my home run green, theirs red, my K icon green', () => {
        // Top of an inning: the away side bats.
        expect(toastTone('Solo home run!', 'top', 'away')).toBe('good');
        expect(toastTone('Solo home run!', 'top', 'home')).toBe('bad');
        expect(toastTone('K icon used! Result changed to Strikeout', 'top', 'home')).toBe('good');
        expect(toastTone('K icon used! Result changed to Strikeout', 'bottom', 'home')).toBe('bad');
        expect(toastTone('Derek Jeter vs Runelvys Hernandez', 'bottom', 'home')).toBe('neutral');
    });

    it('reads the half-inning of a line from the markers before it', () => {
        const log = ['--- Top of 1 ---', 'a', '--- Bottom of 1 ---', 'b'];
        expect(halfAt(log, 1)).toBe('top');
        expect(halfAt(log, 3)).toBe('bottom');
        expect(halfAt([], -1)).toBe('top');
    });
});
