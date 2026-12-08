import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import DefenseSetupModal from './DefenseSetupModal';
import { makeState } from './panelTestFixtures';

const HERE = dirname(fileURLToPath(import.meta.url));

/** z-index of the first rule whose selector is exactly `selector`. */
function zIndexOf(cssFile: string, selector: string): number {
    const css = readFileSync(join(HERE, cssFile), 'utf8');
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rule = css.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm'));
    const z = rule?.[1].match(/z-index:\s*(\d+)/);
    if (!z) throw new Error(`no z-index for ${selector} in ${cssFile}`);
    return Number(z[1]);
}

describe('DefenseSetupModal layering', () => {
    const handlers = {
        onAction: vi.fn(),
        onToggleBoxScore: vi.fn(),
        onToggleLog: vi.fn(),
        onToggleDiceRolls: vi.fn(),
    };

    it('stacks the arranging side below the info panels its toolbar opens', () => {
        // Top of the inning: home is in the field.
        render(<DefenseSetupModal state={makeState({ phase: 'defense_setup' })} myRole="home" isMyTurn {...handlers} />);
        expect(screen.getByRole('dialog', { name: 'ARRANGE DEFENSE' }).className).toContain('mf-overlay-low');
        expect(screen.getByText('BOX SCORE')).toBeTruthy();
    });

    it('keeps both variants below .overlay-panel in the stylesheets', () => {
        const panel = zIndexOf('GameBoard.css', '.overlay-panel');
        expect(zIndexOf('ModalFrame.css', '.mf-overlay-low')).toBeLessThan(panel);
        expect(zIndexOf('DefenseSetupModal.css', '.dsm-overlay')).toBeLessThan(panel);
        // Ordinary modals still cover the info panels.
        expect(zIndexOf('ModalFrame.css', '.mf-overlay')).toBeGreaterThan(panel);
    });
});
