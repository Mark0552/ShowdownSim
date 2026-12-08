import { describe, expect, it } from 'vitest';
import { canBackupEnter } from './fielding';

describe('canBackupEnter', () => {
    it('lets home backups in from the bottom of the 6th', () => {
        expect(canBackupEnter(5, 'bottom', true)).toBe(false);
        expect(canBackupEnter(6, 'top', true)).toBe(false);
        expect(canBackupEnter(6, 'bottom', true)).toBe(true);
        expect(canBackupEnter(7, 'top', true)).toBe(true);
    });

    it('lets away backups in from the top of the 7th', () => {
        expect(canBackupEnter(6, 'top', false)).toBe(false);
        expect(canBackupEnter(6, 'bottom', false)).toBe(false);
        expect(canBackupEnter(7, 'top', false)).toBe(true);
        expect(canBackupEnter(12, 'bottom', false)).toBe(true);
    });
});
