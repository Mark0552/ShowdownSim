import { describe, it, expect, vi, beforeEach } from 'vitest';

const auth = vi.hoisted(() => ({
    signUp: vi.fn(),
}));

vi.mock('./supabase', () => ({ supabase: { auth } }));

import { signUp, describeSignUpError } from './auth';

beforeEach(() => {
    auth.signUp.mockReset();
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
});
