import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../lib/auth', () => ({
    signIn: vi.fn(),
    signUp: vi.fn(),
    verifyOtp: vi.fn(),
    resendSignupOtp: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    verifyRecoveryOtp: vi.fn(),
    updatePassword: vi.fn(),
}));

import LoginPage from './LoginPage';
import { signIn, signUp, resetPasswordForEmail } from '../lib/auth';

const type = (placeholder: string | RegExp, value: string) =>
    fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
/** Submit the form the given field belongs to (skips native validation, like a real submit of valid input). */
const submit = (placeholder: string | RegExp) =>
    fireEvent.submit(screen.getByPlaceholderText(placeholder).closest('form')!);

beforeEach(() => {
    localStorage.clear();
    for (const fn of [signIn, signUp, resetPasswordForEmail]) vi.mocked(fn).mockReset();
});

afterEach(() => cleanup());

describe('LoginPage messages that accompany a view change', () => {
    it('explains why an unconfirmed sign-in landed on the code screen', async () => {
        vi.mocked(signIn).mockRejectedValue(Object.assign(new Error('EMAIL_NOT_CONFIRMED'), { email: 'a@b.co' }));
        render(<LoginPage onLogin={vi.fn()} />);
        type('Email or username', 'someone');
        type('Password', 'hunter22');
        submit('Password');

        expect(await screen.findByText('Verify Your Email')).toBeTruthy();
        expect(screen.getByText(/Your email is not confirmed yet/)).toBeTruthy();
    });

    it('confirms the account was created when moving to the code screen', async () => {
        vi.mocked(signUp).mockResolvedValue({} as any);
        render(<LoginPage onLogin={vi.fn()} />);
        fireEvent.click(screen.getByText('Create account'));
        type('Email', 'new@player.co');
        type('Username', 'newplayer');
        type('Password (min 8 characters)', 'hunter222');
        type('Confirm password', 'hunter222');
        submit('Username');

        expect(await screen.findByText(/Account created\. Check your email/)).toBeTruthy();
    });

    it('confirms a reset code was requested when moving to the new-password screen', async () => {
        vi.mocked(resetPasswordForEmail).mockResolvedValue(undefined);
        render(<LoginPage onLogin={vi.fn()} />);
        fireEvent.click(screen.getByText('Forgot password?'));
        type('Email', 'a@b.co');
        submit('Email');

        expect(await screen.findByText(/a 6-digit reset code is on its way/)).toBeTruthy();
    });

    it('still clears an old error when the user navigates to another view', async () => {
        vi.mocked(signIn).mockRejectedValue(new Error('Invalid login. Check your email/username and password.'));
        render(<LoginPage onLogin={vi.fn()} />);
        type('Email or username', 'someone');
        type('Password', 'wrong');
        submit('Password');
        expect(await screen.findByText(/Invalid login/)).toBeTruthy();

        fireEvent.click(screen.getByText('Forgot password?'));
        fireEvent.click(screen.getByText('Back to sign in'));

        await waitFor(() => expect(screen.queryByText(/Invalid login/)).toBeNull());
    });
});
