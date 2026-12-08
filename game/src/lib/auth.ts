import { supabase } from './supabase';
import type { User } from '@supabase/supabase-js';

/**
 * Auth surface for real-email + username login with OTP-code email
 * confirmation.
 *
 * Sign-up: collect (email, username, password) → supabase.auth.signUp().
 *   Supabase sends a 6-digit code to the email (template uses {{ .Token }}
 *   in the dashboard, not {{ .ConfirmationURL }}). The signup transaction
 *   also fires the on_auth_user_created trigger, which inserts a
 *   public.profiles row with the username — UNIQUE constraint there
 *   enforces global username uniqueness atomically.
 *
 * Sign-in: collect (identifier, password) where identifier is an email
 *   OR a username.
 *     - Identifier contains "@" → treat as email, pass directly.
 *     - Otherwise → call email_for_username RPC to resolve to an email,
 *       then sign in. RPC returns NULL if username not found; we surface
 *       the same generic error as a wrong password in that case to avoid
 *       leaking which usernames exist.
 *
 * OTP verification: signup and password-recovery share the verifyOtp API
 *   with different `type:` values.
 *
 * Password reset: resetPasswordForEmail → 6-digit code → verifyOtp(type:
 *   'recovery') returns a session → updateUser({ password }).
 */

export async function signUp(email: string, username: string, password: string) {
    const { data, error } = await supabase.auth.signUp({
        email: email.trim().toLowerCase(),
        password,
        options: {
            data: { username: username.trim() },
        },
    });
    if (error) throw describeSignUpError(error);
    // With email confirmation on, Supabase does not report an address that
    // already has an account as an error (that would let anyone probe for
    // registered emails through the API). It answers with a placeholder
    // user that has no identities, and sends no code — so without this
    // check the caller would wait on the OTP screen for an email that is
    // never coming.
    if (data.user?.identities && data.user.identities.length === 0) {
        throw fieldError(EMAIL_TAKEN_MESSAGE, 'email');
    }
    // data.session is null here — user must confirm email before they're
    // signed in. The caller transitions to the OTP-entry view.
    return data;
}

const USERNAME_TAKEN_MESSAGE = 'That username is already taken. Try another.';
const EMAIL_TAKEN_MESSAGE = 'An account with that email already exists. Try signing in.';

/** An error about one input, named in `field` so the login page can outline it. */
function fieldError(message: string, field: 'email' | 'username' | 'code'): Error & { field: string } {
    return Object.assign(new Error(message), { field });
}

/** Turn a signUp failure into something the player can act on. */
export function describeSignUpError(error: { message: string }): Error {
    const message = error.message.toLowerCase();
    // A taken username fails the profiles insert inside the
    // on_auth_user_created trigger, which rolls the signup back. The auth
    // server does not pass the Postgres error on: it reports a generic
    // "Database error saving new user". That insert's unique index is the
    // only thing in the trigger that can fail, so the generic message is
    // the username. The other two patterns cover the raw Postgres wording.
    if (message.includes('database error saving new user')
        || message.includes('profiles_username_lower_idx')
        || (message.includes('duplicate') && message.includes('username'))) {
        return fieldError(USERNAME_TAKEN_MESSAGE, 'username');
    }
    if (message.includes('already registered')) {
        return fieldError(EMAIL_TAKEN_MESSAGE, 'email');
    }
    return error instanceof Error ? error : new Error(error.message);
}

/** One message for an unknown username and a wrong password, so the
 *  answer never tells which usernames exist. */
const INVALID_LOGIN_MESSAGE = 'Incorrect email/username or password.';

export async function signIn(identifier: string, password: string) {
    const trimmed = identifier.trim();
    let email = trimmed;

    if (!trimmed.includes('@')) {
        // Username path: resolve via RPC.
        const { data: rpcEmail, error: rpcError } = await supabase.rpc('email_for_username', {
            p_username: trimmed,
        });
        if (rpcError) {
            // RPC failure is unusual — propagate the underlying error.
            throw new Error(`Login failed: ${rpcError.message}`);
        }
        if (!rpcEmail) {
            // No user with that username — surface the same error as
            // wrong-password so we don't leak which usernames exist.
            throw new Error(INVALID_LOGIN_MESSAGE);
        }
        email = rpcEmail;
    }

    const { data, error } = await supabase.auth.signInWithPassword({
        email: email.toLowerCase(),
        password,
    });
    if (error) {
        if (error.message.toLowerCase().includes('email not confirmed')) {
            // Special-cased so the caller can route the user back to OTP
            // entry. Wrap in a known error code via the message prefix.
            const e = new Error('EMAIL_NOT_CONFIRMED');
            (e as any).email = email;
            throw e;
        }
        if (error.message.toLowerCase().includes('invalid login')) {
            throw new Error(INVALID_LOGIN_MESSAGE);
        }
        throw error;
    }
    return data;
}

export async function signOut() {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
}

/**
 * Verify a 6-digit signup OTP code. On success, the user is authenticated
 * and a session is set on the supabase client automatically.
 */
export async function verifyOtp(email: string, code: string) {
    const { data, error } = await supabase.auth.verifyOtp({
        email: email.trim().toLowerCase(),
        token: code.trim(),
        type: 'signup',
    });
    if (error) throw describeOtpError(error);
    return data;
}

const BAD_CODE_MESSAGE = 'That code is wrong or has expired. Check it, or use "Resend code" for a new one.';

/**
 * Turn a rejected code into something the player can act on. The auth
 * server answers a mistyped code and an expired one with the same error
 * ("Token has expired or is invalid"), so one message covers both.
 */
export function describeOtpError(error: { message: string }): Error {
    const message = error.message.toLowerCase();
    if (message.includes('expired') || message.includes('invalid')) {
        return fieldError(BAD_CODE_MESSAGE, 'code');
    }
    return error instanceof Error ? error : new Error(error.message);
}

export async function resendSignupOtp(email: string) {
    const { error } = await supabase.auth.resend({
        type: 'signup',
        email: email.trim().toLowerCase(),
    });
    if (error) throw error;
}

/**
 * Send a 6-digit password-reset code to the given email. Same OTP template
 * ({{ .Token }}) is used by Supabase for the "recovery" type.
 */
export async function resetPasswordForEmail(email: string) {
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase());
    if (error) throw error;
}

/**
 * Verify a recovery OTP. On success, the user is in a "password change"
 * session — the caller must immediately call updatePassword() to finish
 * the reset. Without that follow-up, the session is still authenticated
 * but the user has not actually changed their password.
 */
export async function verifyRecoveryOtp(email: string, code: string) {
    const { data, error } = await supabase.auth.verifyOtp({
        email: email.trim().toLowerCase(),
        token: code.trim(),
        type: 'recovery',
    });
    if (error) throw describeOtpError(error);
    return data;
}

export async function updatePassword(newPassword: string) {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw error;
}

/**
 * The signed-in user, or null when signed out.
 *
 * Read from the locally stored session rather than supabase.auth.getUser():
 * that call asks the auth server every time, and this function runs at the
 * top of nearly every lib call — an extra round trip per query, and on a
 * flaky connection at startup a valid stored session looked like "signed
 * out". getSession() only touches the network when the access token needs
 * refreshing, and reflects sign-in / sign-out immediately.
 *
 * The user is used for filters and display names. What a user may read or
 * write is decided server-side by row-level security from the access token,
 * so relying on the stored copy here grants nothing.
 *
 * Rejects when a stored session could not be refreshed (e.g. offline with
 * an expired token), which is different from being signed out.
 */
export async function getUser(): Promise<User | null> {
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    return data.session?.user ?? null;
}

/** Display name for a user. Always a username — never the email.
 *  App signup always sets user_metadata.username so the fallback is just
 *  defense in depth for edge-case accounts (admin-invited users, etc.)
 *  that lack metadata. We deliberately do NOT fall back to user.email
 *  because the email isn't supposed to surface in any opponent-visible
 *  display (lobby, game board, stats, series card). For accounts missing
 *  the metadata, we surface a stable placeholder derived from the user
 *  id instead. */
export function getUsername(user: User): string {
    return user.user_metadata?.username || `Player-${user.id.slice(0, 8)}`;
}
