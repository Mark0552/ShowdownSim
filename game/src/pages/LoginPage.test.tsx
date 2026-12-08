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
import { signIn, signUp, verifyOtp, resendSignupOtp, resetPasswordForEmail, verifyRecoveryOtp, updatePassword } from '../lib/auth';

const type = (placeholder: string | RegExp, value: string) =>
    fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
/** Submit the form the given field belongs to (skips native validation, like a real submit of valid input). */
const submit = (placeholder: string | RegExp) =>
    fireEvent.submit(screen.getByPlaceholderText(placeholder).closest('form')!);

beforeEach(() => {
    localStorage.clear();
    for (const fn of [signIn, signUp, verifyOtp, resendSignupOtp, resetPasswordForEmail, verifyRecoveryOtp, updatePassword]) vi.mocked(fn).mockReset();
});

afterEach(() => cleanup());

async function reachNewPasswordScreen() {
    vi.mocked(resetPasswordForEmail).mockResolvedValue(undefined);
    const onLogin = vi.fn();
    render(<LoginPage onLogin={onLogin} />);
    fireEvent.click(screen.getByText('Forgot password?'));
    type('Email', 'a@b.co');
    submit('Email');
    await screen.findByText('New Password');
    return onLogin;
}

describe('LoginPage password reset', () => {

    it('retries only the password update after the code has been accepted', async () => {
        const onLogin = await reachNewPasswordScreen();
        vi.mocked(verifyRecoveryOtp).mockResolvedValue({} as any);
        vi.mocked(updatePassword)
            .mockRejectedValueOnce(new Error('New password should be different from the old password.'))
            .mockResolvedValue(undefined);

        type('6-digit verification code', '123456');
        type('New password (min 8 characters)', 'oldpassword');
        type('Confirm new password', 'oldpassword');
        submit('6-digit verification code');
        expect(await screen.findByText(/should be different from the old password/)).toBeTruthy();
        expect(onLogin).not.toHaveBeenCalled();

        type('New password (min 8 characters)', 'brandnewpass');
        type('Confirm new password', 'brandnewpass');
        submit('6-digit verification code');

        await waitFor(() => expect(onLogin).toHaveBeenCalledTimes(1));
        // The single-use code was verified once; the retry did not spend it again.
        expect(verifyRecoveryOtp).toHaveBeenCalledTimes(1);
        expect(updatePassword).toHaveBeenCalledTimes(2);
        expect(updatePassword).toHaveBeenLastCalledWith('brandnewpass');
    });

    it('verifies the code again when it was rejected the first time', async () => {
        const onLogin = await reachNewPasswordScreen();
        vi.mocked(verifyRecoveryOtp)
            .mockRejectedValueOnce(new Error('That code is wrong or has expired. Check it, or use "Resend code" for a new one.'))
            .mockResolvedValue({} as any);
        vi.mocked(updatePassword).mockResolvedValue(undefined);

        type('6-digit verification code', '111111');
        type('New password (min 8 characters)', 'brandnewpass');
        type('Confirm new password', 'brandnewpass');
        submit('6-digit verification code');
        expect(await screen.findByText(/wrong or has expired/)).toBeTruthy();

        type('6-digit verification code', '123456');
        submit('6-digit verification code');

        await waitFor(() => expect(onLogin).toHaveBeenCalledTimes(1));
        expect(verifyRecoveryOtp).toHaveBeenCalledTimes(2);
        expect(updatePassword).toHaveBeenCalledTimes(1);
    });

    it('sends a new reset code from the new-password screen', async () => {
        await reachNewPasswordScreen();

        fireEvent.click(screen.getByText('Resend code'));

        expect(await screen.findByText('New code sent. Check your email.')).toBeTruthy();
        expect(resetPasswordForEmail).toHaveBeenCalledTimes(2);
        expect(resetPasswordForEmail).toHaveBeenLastCalledWith('a@b.co');
    });

    it('stops offering a new code once the code has been accepted', async () => {
        await reachNewPasswordScreen();
        vi.mocked(verifyRecoveryOtp).mockResolvedValue({} as any);
        vi.mocked(updatePassword).mockRejectedValue(new Error('New password should be different from the old password.'));

        type('6-digit verification code', '123456');
        type('New password (min 8 characters)', 'oldpassword');
        type('Confirm new password', 'oldpassword');
        submit('6-digit verification code');
        await screen.findByText(/should be different from the old password/);

        expect(screen.queryByText('Resend code')).toBeNull();
        expect(screen.getByText('Back to sign in')).toBeTruthy();
    });
});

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
        type('Username (3-20 characters)', 'newplayer');
        type('Password (min 8 characters)', 'hunter222');
        type('Confirm password', 'hunter222');
        submit('Username (3-20 characters)');

        expect(await screen.findByText(/Account created\. Check your email/)).toBeTruthy();
    });

    it('confirms a reset code was requested when moving to the new-password screen', async () => {
        await reachNewPasswordScreen();

        // Once, in the view's own card, which names the address.
        expect(screen.getAllByText(/a 6-digit code is on its way/)).toHaveLength(1);
        expect(screen.getByText('a@b.co')).toBeTruthy();
    });

    it('drops the last confirmation when a new attempt fails', async () => {
        vi.mocked(signUp).mockResolvedValue({} as any);
        vi.mocked(verifyOtp).mockRejectedValue(new Error('That code is wrong or has expired. Check it, or use "Resend code" for a new one.'));
        render(<LoginPage onLogin={vi.fn()} />);
        fireEvent.click(screen.getByText('Create account'));
        type('Email', 'new@player.co');
        type('Username (3-20 characters)', 'newplayer');
        type('Password (min 8 characters)', 'hunter222');
        type('Confirm password', 'hunter222');
        submit('Username (3-20 characters)');
        await screen.findByText(/Account created/);

        type('6-digit verification code', '111111');
        submit('6-digit verification code');

        expect(await screen.findByRole('alert')).toBeTruthy();
        expect(screen.queryByText(/Account created/)).toBeNull();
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

describe('LoginPage handle fields on a phone keyboard', () => {
    const expectTypedAsIs = (input: HTMLElement) => {
        expect(input.getAttribute('autocapitalize')).toBe('none');
        expect(input.getAttribute('autocorrect')).toBe('off');
        expect(input.getAttribute('spellcheck')).toBe('false');
    };

    it('does not capitalise or autocorrect the sign-in identifier', () => {
        render(<LoginPage onLogin={vi.fn()} />);
        expectTypedAsIs(screen.getByPlaceholderText('Email or username'));
    });

    it('does not capitalise or autocorrect a new username', () => {
        render(<LoginPage onLogin={vi.fn()} />);
        fireEvent.click(screen.getByText('Create account'));
        expectTypedAsIs(screen.getByPlaceholderText('Username (3-20 characters)'));
    });
});

describe('LoginPage message announcements', () => {
    it('announces errors as alerts', async () => {
        vi.mocked(signIn).mockRejectedValue(new Error('Invalid login. Check your email/username and password.'));
        render(<LoginPage onLogin={vi.fn()} />);
        type('Email or username', 'someone');
        type('Password', 'wrong');
        submit('Password');

        expect((await screen.findByRole('alert')).textContent).toMatch(/Invalid login/);
    });

    it('announces confirmations as status messages', async () => {
        vi.mocked(resetPasswordForEmail).mockResolvedValue(undefined);
        await reachNewPasswordScreen();

        fireEvent.click(screen.getByText('Resend code'));

        expect((await screen.findByRole('status')).textContent).toBe('New code sent. Check your email.');
    });
});

describe('LoginPage validation', () => {
    // A real button press, which (unlike fireEvent.submit) runs the browser's own form validation.
    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

    it('reports a half-typed code in the page, not in a browser bubble', async () => {
        localStorage.setItem('showdown_pending_verify_email', 'a@b.co');
        render(<LoginPage onLogin={vi.fn()} />);
        type('6-digit verification code', '123');

        press('Verify & Sign In');

        expect((await screen.findByRole('alert')).textContent).toBe('Enter the code from your email.');
    });

    it('reports empty sign-in fields in the page', async () => {
        render(<LoginPage onLogin={vi.fn()} />);

        press('Sign In');

        expect((await screen.findByRole('alert')).textContent).toBe('Enter your email/username and password.');
        expect(signIn).not.toHaveBeenCalled();
    });
});

describe('LoginPage marks the inputs an error is about', () => {
    const invalidInputs = () =>
        Array.from(document.querySelectorAll('input[aria-invalid="true"]')).map(i => i.getAttribute('placeholder'));

    function fillSignUp(confirm = 'hunter222') {
        render(<LoginPage onLogin={vi.fn()} />);
        fireEvent.click(screen.getByText('Create account'));
        type('Email', 'new@player.co');
        type('Username (3-20 characters)', 'newplayer');
        type('Password (min 8 characters)', 'hunter222');
        type('Confirm password', confirm);
    }

    it('marks the confirmation when the passwords differ', async () => {
        fillSignUp('hunter223');
        submit('Username (3-20 characters)');

        await screen.findByText('Passwords do not match.');
        expect(invalidInputs()).toEqual(['Confirm password']);
    });

    it('marks the username the server says is taken', async () => {
        vi.mocked(signUp).mockRejectedValue(Object.assign(new Error('That username is already taken. Try another.'), { field: 'username' }));
        fillSignUp();
        submit('Username (3-20 characters)');

        await screen.findByText(/already taken/);
        expect(invalidInputs()).toEqual(['Username (3-20 characters)']);
    });

    it('marks only the empty sign-in field', async () => {
        render(<LoginPage onLogin={vi.fn()} />);
        type('Email or username', 'someone');
        submit('Password');

        await screen.findByRole('alert');
        expect(invalidInputs()).toEqual(['Password']);
    });

    it('marks nothing for a generic sign-in failure, clearing the earlier marks', async () => {
        vi.mocked(signIn).mockRejectedValue(new Error('Invalid login. Check your email/username and password.'));
        render(<LoginPage onLogin={vi.fn()} />);
        submit('Password');
        await screen.findByRole('alert');
        expect(invalidInputs()).toHaveLength(2);

        type('Email or username', 'someone');
        type('Password', 'wrong');
        submit('Password');
        await screen.findByText(/Invalid login/);
        expect(invalidInputs()).toEqual([]);
    });
});

describe('LoginPage field names', () => {
    it('names every input for assistive tech, not only by placeholder', () => {
        render(<LoginPage onLogin={vi.fn()} />);
        fireEvent.click(screen.getByText('Create account'));

        const named = ['Email', 'Username', 'Password', 'Confirm password'].map(name => screen.getByLabelText(name));
        expect(named).toEqual(Array.from(document.querySelectorAll('input')));
    });
});

describe('LoginPage progress labels', () => {
    it('says what the submit is doing while it runs', async () => {
        let finish!: () => void;
        vi.mocked(signIn).mockReturnValue(new Promise<any>(resolve => { finish = () => resolve({}); }));
        render(<LoginPage onLogin={vi.fn()} />);
        type('Email or username', 'mark');
        type('Password', 'hunter222');
        submit('Password');

        expect((await screen.findByText('Signing in...')).closest('button')!.disabled).toBe(true);
        finish();
        expect(await screen.findByRole('button', { name: 'Sign In' })).toBeTruthy();
    });

    it('labels a resend on the link, not on the submit button', async () => {
        vi.mocked(resendSignupOtp).mockReturnValue(new Promise<void>(() => {}));
        localStorage.setItem('showdown_pending_verify_email', 'a@b.co');
        render(<LoginPage onLogin={vi.fn()} />);

        fireEvent.click(screen.getByText('Resend code'));

        expect(await screen.findByText('Sending...')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Verify & Sign In' })).toBeTruthy();
    });
});
