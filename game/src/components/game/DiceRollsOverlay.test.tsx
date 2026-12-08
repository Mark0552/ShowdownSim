import { describe, expect, it } from 'vitest';
import { parseRolls } from './DiceRollsOverlay';

describe('parseRolls', () => {
    // Lines exactly as the server engine writes them.
    const log = [
        'Starting pitcher roll: d20(17) = SP1',
        '--- Top of 1 ---',
        'Derek Jeter vs Pedro Martinez',
        "Pitch: 12 + 5 = 17 vs OB 10 -> Pedro Martinez's chart",
        'Swing: 7 -> Ground Ball',
        'Double Play! d20(14) + IF(3) = 17 > Speed 12',
        '--- Bottom of 1 ---',
        'Johnny Damon lays down a sacrifice bunt (roll: 6)',
        'Sacrifice successful — runners advance.',
        "Pitch: 3 + 4 = 7 vs OB 11 -> Manny Ramirez's chart",
        'Swing: 19 -> Single',
        'Johnny Damon scores! Spd 20 vs d20(4)+OF(2)=6',
        'Manny Ramirez steals second! Spd 10 vs d20(2)+Arm(4)=6',
    ];

    it('credits bunt rolls to the batting side', () => {
        const bunts = parseRolls(log).filter(r => r.type === 'Bunt');
        expect(bunts).toEqual([{ roll: 6, type: 'Bunt', side: 'home' }]);
    });

    it('attributes every roll to the side that made it', () => {
        expect(parseRolls(log)).toEqual([
            { roll: 12, type: 'Pitch', side: 'home' },
            { roll: 7, type: 'Swing', side: 'away' },
            { roll: 14, type: 'Fielding', side: 'home' },
            { roll: 6, type: 'Bunt', side: 'home' },
            { roll: 3, type: 'Pitch', side: 'away' },
            { roll: 19, type: 'Swing', side: 'home' },
            { roll: 4, type: 'Fielding', side: 'away' },
            { roll: 2, type: 'Fielding', side: 'away' },
        ]);
    });

    it('leaves out the shared starting-pitcher roll', () => {
        expect(parseRolls(['Starting pitcher roll: d20(17) = SP1'])).toEqual([]);
    });
});
