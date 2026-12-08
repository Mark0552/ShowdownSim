import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../lib/auth', () => ({ signOut: vi.fn() }));

import MainMenu from './MainMenu';
import { signOut } from '../lib/auth';

afterEach(() => cleanup());

describe('MainMenu sign out', () => {
    it('leaves the menu once the session is ended', async () => {
        vi.mocked(signOut).mockResolvedValue(undefined);
        const onLogout = vi.fn();
        render(<MainMenu username="mark" onNavigate={vi.fn()} onLogout={onLogout} />);

        fireEvent.click(screen.getByText('Sign Out'));

        await waitFor(() => expect(onLogout).toHaveBeenCalledTimes(1));
    });

    it('stays on the menu and says why when signing out fails', async () => {
        vi.mocked(signOut).mockRejectedValue(new Error('Failed to fetch'));
        const onLogout = vi.fn();
        render(<MainMenu username="mark" onNavigate={vi.fn()} onLogout={onLogout} />);

        fireEvent.click(screen.getByText('Sign Out'));

        expect(await screen.findByText(/Could not sign out/)).toBeTruthy();
        expect(onLogout).not.toHaveBeenCalled();
    });
});

describe('MainMenu icons', () => {
    it('keeps the decorative icons out of the button names', () => {
        render(<MainMenu username="mark" onNavigate={vi.fn()} onLogout={vi.fn()} />);

        // The name starts at the title: no "scales" symbol read out first.
        expect(screen.getByRole('button', { name: /^Play Game/ })).toBeTruthy();
    });

    it('asks for text, not emoji, presentation of the emoji-capable icons', () => {
        render(<MainMenu username="mark" onNavigate={vi.fn()} onLogout={vi.fn()} />);
        const icons = Array.from(document.querySelectorAll('.menu-btn-icon')).map(i => i.textContent!);

        for (const glyph of ['\u2696', '\u2699', '\u2663']) {
            expect(icons).toContain(`${glyph}\uFE0E`);
        }
    });
});
