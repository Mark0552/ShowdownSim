import { describe, it, expect, vi, beforeEach } from 'vitest';

const auth = vi.hoisted(() => ({
    signUp: vi.fn(),
    getSession: vi.fn(),
    getUser: vi.fn(),
    verifyOtp: vi.fn(),
    signInWithPassword: vi.fn(),
}));
const rpc = vi.hoisted(() => vi.fn());

vi.mock('./supabase', () => ({ supabase: { auth, rpc } }));

import { signUp, signIn, describeSignUpError, getUser, verifyOtp, verifyRecoveryOtp, describeOtpError } from './auth';

beforeEach(() => {
    auth.signUp.mockReset();
    auth.getSession.mockReset();
    auth.getUser.mockReset();
    auth.verifyOtp.mockReset();
    auth.signInWithPassword.mockReset();
    rpc.mockReset();
});

describe('getUser', () => {
    const user = { id: 'u1', user_metadata: { username: 'mark' } };

    it('reads the user from the stored session without asking the auth server', async () => {
        auth.getSession.mockResolvedValue({ data: { session: { user } }, error: null });

        await expect(getUser()).resolves.toBe(user);
        expect(auth.getUser).not.toHaveBeenCalled();
    });

    it('is null when signed out, immediately after having been signed in', async () => {
        auth.getSession.mockResolvedValueOnce({ data: { session: { user } }, error: null });
        await getUser();
        auth.getSession.mockResolvedValue({ data: { session: null }, error: null });

        await expect(getUser()).resolves.toBeNull();
    });

    it('rejects, rather than reporting signed-out, when the session cannot be loaded', async () => {
        auth.getSession.mockResolvedValue({ data: { session: null }, error: new Error('Failed to fetch') });

        await expect(getUser()).rejects.toThrow('Failed to fetch');
    });
});

describe('signUp', () => {
    it('reports an already-registered email, which Supabase answers with an identity-less user and no error', async () => {
        auth.signUp.mockResolvedValue({
            data: { user: { id: 'placeholder', identities: [] }, session: null },
            error: null,
        });

        await expect(signUp('taken@player.co', 'newname', 'hunter222'))
            .rejects.toThrow('An account with that email already exists. Try signing in.');
    });

    it('accepts a fresh signup', async () => {
        const data = { user: { id: 'u1', identities: [{ id: 'i1' }] }, session: null };
        auth.signUp.mockResolvedValue({ data, error: null });

        await expect(signUp(' New@Player.co ', ' newname ', 'hunter222')).resolves.toBe(data);
        expect(auth.signUp).toHaveBeenCalledWith({
            email: 'new@player.co',
            password: 'hunter222',
            options: { data: { username: 'newname' } },
        });
    });

    it('reports a taken username, which the auth server words as a generic database error', async () => {
        auth.signUp.mockResolvedValue({
            data: { user: null, session: null },
            error: new Error('Database error saving new user'),
        });

        await expect(signUp('new@player.co', 'taken', 'hunter222'))
            .rejects.toThrow('That username is already taken. Try another.');
    });
});

describe('describeSignUpError', () => {
    it('recognises the raw Postgres wording for a duplicate username', () => {
        const raw = 'duplicate key value violates unique constraint "profiles_username_lower_idx"';
        expect(describeSignUpError({ message: raw }).message).toBe('That username is already taken. Try another.');
    });

    it('recognises an explicit already-registered error', () => {
        expect(describeSignUpError({ message: 'User already registered' }).message)
            .toBe('An account with that email already exists. Try signing in.');
    });

    it('passes other errors through unchanged', () => {
        const original = new Error('Password should be at least 6 characters');
        expect(describeSignUpError(original)).toBe(original);
    });

    it('names the input a taken username or email is about', () => {
        expect(describeSignUpError({ message: 'Database error saving new user' })).toHaveProperty('field', 'username');
        expect(describeSignUpError({ message: 'User already registered' })).toHaveProperty('field', 'email');
    });
});

describe('code verification errors', () => {
    const BAD_CODE = 'That code is wrong or has expired. Check it, or use "Resend code" for a new one.';
    // What the auth server answers for a mistyped code and for an expired one alike.
    const rejected = { data: { user: null, session: null }, error: new Error('Token has expired or is invalid') };

    it('does not call a mistyped sign-up code expired', async () => {
        auth.verifyOtp.mockResolvedValue(rejected);

        await expect(verifyOtp('a@b.co', '111111')).rejects.toThrow(BAD_CODE);
    });

    it('words a rejected reset code the same way', async () => {
        auth.verifyOtp.mockResolvedValue(rejected);

        await expect(verifyRecoveryOtp('a@b.co', '111111')).rejects.toThrow(BAD_CODE);
        expect(auth.verifyOtp).toHaveBeenCalledWith({ email: 'a@b.co', token: '111111', type: 'recovery' });
    });

    it('passes other errors through unchanged', () => {
        const original = new Error('Failed to fetch');
        expect(describeOtpError(original)).toBe(original);
    });

    it('names the code input as the one at fault', () => {
        expect(describeOtpError({ message: 'Token has expired or is invalid' })).toHaveProperty('field', 'code');
    });
});

describe('signIn', () => {
    const INCORRECT = 'Incorrect email/username or password.';

    it('answers an unknown username exactly like a wrong password', async () => {
        rpc.mockResolvedValue({ data: null, error: null });
        await expect(signIn('nobody', 'hunter222')).rejects.toThrow(INCORRECT);

        rpc.mockResolvedValue({ data: 'mark@player.co', error: null });
        auth.signInWithPassword.mockResolvedValue({ data: {}, error: new Error('Invalid login credentials') });
        await expect(signIn('mark', 'wrong-pass')).rejects.toThrow(INCORRECT);
    });
});
