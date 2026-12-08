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
