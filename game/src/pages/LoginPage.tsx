import { useState } from 'react';
import {
    signIn, signUp, verifyOtp, resendSignupOtp,
    resetPasswordForEmail, verifyRecoveryOtp, updatePassword,
} from '../lib/auth';
import './LoginPage.css';

interface Props {
    onLogin: () => void;
}

type View = 'signin' | 'signup' | 'verify-otp' | 'forgot' | 'reset-verify';

/** An input an error can be about. */
type Field = 'identifier' | 'email' | 'username' | 'password' | 'confirm' | 'code';

/** Persisted across page reload so a user who closes the browser mid-OTP
 *  can come back and finish. Cleared on successful verification. */
const PENDING_VERIFY_KEY = 'showdown_pending_verify_email';

export default function LoginPage({ onLogin }: Props) {
    // Resume into OTP entry if a signup is mid-flow from a previous visit.
    const initialView: View = (() => {
        if (typeof window === 'undefined') return 'signin';
        return localStorage.getItem(PENDING_VERIFY_KEY) ? 'verify-otp' : 'signin';
    })();
    const [view, setView] = useState<View>(initialView);

    // Shared fields. Reset on view changes via switchView() so leftover
    // state from a previous flow doesn't leak.
    const [identifier, setIdentifier] = useState('');   // signin only — email or username
    const [email, setEmail] = useState(() => localStorage.getItem(PENDING_VERIFY_KEY) || '');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [otpCode, setOtpCode] = useState('');

    const [error, setError] = useState('');
    // The inputs the error is about, outlined so the player can find them.
    const [errorFields, setErrorFields] = useState<Field[]>([]);
    const [info, setInfo] = useState('');
    // What is in flight: the form's own submit, or a "Resend code". Each
    // shows its own progress label; either disables both.
    const [busy, setBusy] = useState<'submit' | 'resend' | null>(null);
    const loading = busy !== null;
    // The recovery code is single-use. Once it has been accepted it is spent
    // and we hold a session, so if the password update that follows is
    // rejected, a retry must repeat only the update — verifying the same
    // code again would fail as expired.
    const [recoveryVerified, setRecoveryVerified] = useState(false);

    /** Show an error and mark the inputs it is about. */
    const fail = (message: string, ...fields: Field[]) => {
        setError(message);
        setErrorFields(fields);
    };
    /** A rejection from the auth helpers, which name the input when there is one. */
    const failWith = (err: any, fallback: string) =>
        fail(err?.message || fallback, ...(err?.field ? [err.field as Field] : []));
    /** Forget what the last attempt said. */
    const clearFeedback = () => {
        setError('');
        setErrorFields([]);
        setInfo('');
    };
    const invalid = (field: Field) => errorFields.includes(field) || undefined;

    const switchView = (next: View) => {
        // Feedback belongs to the view being left. It is cleared here, on
        // navigation the user asked for, and not in an effect on `view`:
        // the submit handlers move the user forward together with a message
        // explaining why, and an effect would wipe that message as it lands.
        clearFeedback();
        setRecoveryVerified(false);
        // Don't blow away `email` when transitioning into verify-otp from
        // signup or forgot — those flows depend on it. Same for username
        // when going from signup → verify-otp (we don't reset username
        // either since the user might want to back out and try again).
        if (next === 'signin' || next === 'signup' || next === 'forgot') {
            setOtpCode('');
            setConfirmPassword('');
            if (next !== 'signup') setUsername('');
            if (next === 'signin') setEmail('');
            setPassword('');
        }
        setView(next);
    };

    const handleSignIn = async (e: React.FormEvent) => {
        e.preventDefault();
        // A new attempt replaces whatever the last one said.
        clearFeedback();
        if (!identifier.trim() || !password) {
            fail('Enter your email/username and password.',
                ...(identifier.trim() ? [] : ['identifier' as const]),
                ...(password ? [] : ['password' as const]));
            return;
        }
        setBusy('submit');
        try {
            await signIn(identifier, password);
            onLogin();
        } catch (err: any) {
            if (err.message === 'EMAIL_NOT_CONFIRMED') {
                // Route user back to OTP entry. signIn attached the email
                // to err so we can prefill it.
                setEmail(err.email || identifier);
                localStorage.setItem(PENDING_VERIFY_KEY, err.email || identifier);
                setInfo('Your email is not confirmed yet. Enter the 6-digit code we sent you.');
                setView('verify-otp');
                return;
            }
            failWith(err, 'Sign in failed.');
        } finally {
            setBusy(null);
        }
    };

    const handleSignUp = async (e: React.FormEvent) => {
        e.preventDefault();
        // A new attempt replaces whatever the last one said.
        clearFeedback();
        if (!email.trim() || !username.trim() || !password) {
            fail('Fill in all fields.',
                ...(email.trim() ? [] : ['email' as const]),
                ...(username.trim() ? [] : ['username' as const]),
                ...(password ? [] : ['password' as const]));
            return;
        }
        // Loose email shape check — Supabase will fully validate server-side.
        if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
            fail('Enter a valid email address.', 'email');
            return;
        }
        if (!/^[a-zA-Z0-9._-]{3,20}$/.test(username.trim())) {
            fail('Username must be 3-20 characters. Letters, numbers, periods, hyphens, and underscores only.', 'username');
            return;
        }
        if (password.length < 8) {
            fail('Password must be at least 8 characters.', 'password');
            return;
        }
        if (password !== confirmPassword) {
            fail('Passwords do not match.', 'confirm');
            return;
        }
        setBusy('submit');
        try {
            await signUp(email, username, password);
            localStorage.setItem(PENDING_VERIFY_KEY, email.trim().toLowerCase());
            setEmail(email.trim().toLowerCase());
            setInfo("Account created. Check your email for a 6-digit code.");
            setView('verify-otp');
        } catch (err: any) {
            failWith(err, 'Sign up failed.');
        } finally {
            setBusy(null);
        }
    };

    const handleVerifyOtp = async (e: React.FormEvent) => {
        e.preventDefault();
        // A new attempt replaces whatever the last one said.
        clearFeedback();
        if (!/^\d{6,10}$/.test(otpCode.trim())) {
            fail('Enter the code from your email.', 'code');
            return;
        }
        setBusy('submit');
        try {
            await verifyOtp(email, otpCode);
            localStorage.removeItem(PENDING_VERIFY_KEY);
            onLogin();
        } catch (err: any) {
            failWith(err, 'Verification failed.');
        } finally {
            setBusy(null);
        }
    };

    /** "Resend code" on either code screen: the sign-up code or the reset code. */
    const handleResend = async (send: (email: string) => Promise<void>) => {
        clearFeedback();
        setBusy('resend');
        try {
            await send(email);
            setInfo('New code sent. Check your email.');
        } catch (err: any) {
            failWith(err, 'Could not resend code.');
        } finally {
            setBusy(null);
        }
    };

    const handleForgot = async (e: React.FormEvent) => {
        e.preventDefault();
        // A new attempt replaces whatever the last one said.
        clearFeedback();
        if (!email.trim() || !/^\S+@\S+\.\S+$/.test(email.trim())) {
            fail('Enter the email address for your account.', 'email');
            return;
        }
        setBusy('submit');
        try {
            await resetPasswordForEmail(email);
            setRecoveryVerified(false);
            // The new-password view's own card says a code is on its way.
            setView('reset-verify');
        } catch (err: any) {
            failWith(err, 'Could not send reset code.');
        } finally {
            setBusy(null);
        }
    };

    const handleResetVerify = async (e: React.FormEvent) => {
        e.preventDefault();
        // A new attempt replaces whatever the last one said.
        clearFeedback();
        if (!recoveryVerified && !/^\d{6,10}$/.test(otpCode.trim())) {
            fail('Enter the code from your email.', 'code');
            return;
        }
        if (password.length < 8) {
            fail('New password must be at least 8 characters.', 'password');
            return;
        }
        if (password !== confirmPassword) {
            fail('Passwords do not match.', 'confirm');
            return;
        }
        setBusy('submit');
        try {
            if (!recoveryVerified) {
                await verifyRecoveryOtp(email, otpCode);
                setRecoveryVerified(true);
            }
            // Recovery OTP verification leaves us in an authed session; we
            // must follow up with the password update or the reset is a
            // no-op.
            await updatePassword(password);
            onLogin();
        } catch (err: any) {
            failWith(err, 'Reset failed.');
        } finally {
            setBusy(null);
        }
    };

    // ---------------------------------------------------------------- views
    // The forms are noValidate: every check is made by the handlers above
    // and shown in the page, rather than half of them in browser bubbles.

    const titleMap: Record<View, string> = {
        signin: 'Sign In',
        signup: 'Create Account',
        'verify-otp': 'Verify Your Email',
        forgot: 'Reset Password',
        'reset-verify': 'New Password',
    };

    return (
        <div className="login-page">
            <div className="login-card">
                <h1 className="brand-wordmark">MLB Showdown</h1>
                <p className="login-subtitle">{titleMap[view]}</p>

                {view === 'signin' && (
                    <form onSubmit={handleSignIn} noValidate>
                        <input
                            type="text"
                            placeholder="Email or username"
                            aria-label="Email or username"
                            aria-invalid={invalid('identifier')}
                            value={identifier}
                            onChange={e => setIdentifier(e.target.value)}
                            required
                            autoComplete="username"
                            // Handles are typed as-is: no iOS capital first letter or autocorrect.
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                        />
                        <input
                            type="password"
                            placeholder="Password"
                            aria-label="Password"
                            aria-invalid={invalid('password')}
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            required
                            autoComplete="current-password"
                        />
                        {error && <div className="login-error" role="alert">{error}</div>}
                        {info && <div className="login-info" role="status">{info}</div>}
                        <button className="login-btn" type="submit" disabled={loading}>
                            {busy === 'submit' ? 'Signing in...' : 'Sign In'}
                        </button>
                        <div className="login-links">
                            <button type="button" className="login-link" onClick={() => switchView('forgot')}>
                                Forgot password?
                            </button>
                            <button type="button" className="login-link" onClick={() => switchView('signup')}>
                                Create account
                            </button>
                        </div>
                    </form>
                )}

                {view === 'signup' && (
                    <form onSubmit={handleSignUp} noValidate>
                        <input
                            type="email"
                            placeholder="Email"
                            aria-label="Email"
                            aria-invalid={invalid('email')}
                            value={email}
                            onChange={e => setEmail(e.target.value)}
                            required
                            autoComplete="email"
                        />
                        <input
                            type="text"
                            placeholder="Username (3-20 characters)"
                            aria-label="Username"
                            aria-invalid={invalid('username')}
                            value={username}
                            onChange={e => setUsername(e.target.value)}
                            required
                            autoComplete="username"
                            // Stored as typed and shown to opponents: no iOS capital first letter or autocorrect.
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                        />
                        <input
                            type="password"
                            placeholder="Password (min 8 characters)"
                            aria-label="Password"
                            aria-invalid={invalid('password')}
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            required
                            minLength={8}
                            autoComplete="new-password"
                        />
                        <input
                            type="password"
                            placeholder="Confirm password"
                            aria-label="Confirm password"
                            aria-invalid={invalid('confirm')}
                            value={confirmPassword}
                            onChange={e => setConfirmPassword(e.target.value)}
                            required
                            minLength={8}
                            autoComplete="new-password"
                        />
                        {error && <div className="login-error" role="alert">{error}</div>}
                        <button className="login-btn" type="submit" disabled={loading}>
                            {busy === 'submit' ? 'Creating account...' : 'Create Account'}
                        </button>
                        <button type="button" className="login-toggle login-toggle-split" onClick={() => switchView('signin')}>
                            Already have an account? <span className="login-link-strong">Sign in</span>
                        </button>
                    </form>
                )}

                {view === 'verify-otp' && (
                    <form onSubmit={handleVerifyOtp} noValidate>
                        <div className="login-success-card">
                            <div className="login-success-icon" aria-hidden="true">&#9993;&#xFE0E;</div>
                            <p>We sent a verification code to</p>
                            <p className="login-success-email">{email}</p>
                            <p>Enter it below to confirm your email and finish signing up.</p>
                        </div>
                        <input
                            type="text"
                            inputMode="numeric"
                            pattern="\d{6,10}"
                            className="login-code-input"
                            placeholder="6-digit verification code"
                            aria-label="Verification code"
                            aria-invalid={invalid('code')}
                            value={otpCode}
                            onChange={e => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 10))}
                            required
                            autoComplete="one-time-code"
                            maxLength={10}
                        />
                        {error && <div className="login-error" role="alert">{error}</div>}
                        {info && <div className="login-info" role="status">{info}</div>}
                        <button className="login-btn" type="submit" disabled={loading}>
                            {busy === 'submit' ? 'Verifying...' : 'Verify & Sign In'}
                        </button>
                        <div className="login-links">
                            <button type="button" className="login-link" onClick={() => handleResend(resendSignupOtp)} disabled={loading}>
                                {busy === 'resend' ? 'Sending...' : 'Resend code'}
                            </button>
                            <button type="button" className="login-link" onClick={() => {
                                localStorage.removeItem(PENDING_VERIFY_KEY);
                                switchView('signin');
                            }}>
                                Back to sign in
                            </button>
                        </div>
                    </form>
                )}

                {view === 'forgot' && (
                    <form onSubmit={handleForgot} noValidate>
                        <p style={{ color: 'var(--text-dim)', fontSize: 13, margin: '0 0 12px' }}>
                            Enter the email address for your account. We'll send you a 6-digit reset code.
                        </p>
                        <input
                            type="email"
                            placeholder="Email"
                            aria-label="Email"
                            aria-invalid={invalid('email')}
                            value={email}
                            onChange={e => setEmail(e.target.value)}
                            required
                            autoComplete="email"
                        />
                        {error && <div className="login-error" role="alert">{error}</div>}
                        <button className="login-btn" type="submit" disabled={loading}>
                            {busy === 'submit' ? 'Sending...' : 'Send Reset Code'}
                        </button>
                        <button type="button" className="login-toggle" onClick={() => switchView('signin')}>
                            Back to sign in
                        </button>
                    </form>
                )}

                {view === 'reset-verify' && (
                    <form onSubmit={handleResetVerify} noValidate>
                        <div className="login-success-card">
                            <div className="login-success-icon" aria-hidden="true">&#9993;&#xFE0E;</div>
                            <p>If <span className="login-success-email">{email}</span> is registered, a 6-digit code is on its way.</p>
                            <p>Enter the code and pick a new password.</p>
                        </div>
                        <input
                            type="text"
                            inputMode="numeric"
                            pattern="\d{6,10}"
                            className="login-code-input"
                            placeholder="6-digit verification code"
                            aria-label="Verification code"
                            aria-invalid={invalid('code')}
                            value={otpCode}
                            onChange={e => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 10))}
                            required
                            autoComplete="one-time-code"
                            maxLength={10}
                            // Already accepted and spent; only the password is left to fix.
                            disabled={recoveryVerified}
                        />
                        <input
                            type="password"
                            placeholder="New password (min 8 characters)"
                            aria-label="New password"
                            aria-invalid={invalid('password')}
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            required
                            minLength={8}
                            autoComplete="new-password"
                        />
                        <input
                            type="password"
                            placeholder="Confirm new password"
                            aria-label="Confirm new password"
                            aria-invalid={invalid('confirm')}
                            value={confirmPassword}
                            onChange={e => setConfirmPassword(e.target.value)}
                            required
                            minLength={8}
                            autoComplete="new-password"
                        />
                        {error && <div className="login-error" role="alert">{error}</div>}
                        {info && <div className="login-info" role="status">{info}</div>}
                        <button className="login-btn" type="submit" disabled={loading}>
                            {busy === 'submit' ? 'Saving password...' : 'Set New Password & Sign In'}
                        </button>
                        <div className="login-links">
                            {/* Once the code has been accepted it is spent and
                                only the password is left, so no new code. */}
                            {!recoveryVerified && (
                                <button type="button" className="login-link" onClick={() => handleResend(resetPasswordForEmail)} disabled={loading}>
                                    {busy === 'resend' ? 'Sending...' : 'Resend code'}
                                </button>
                            )}
                            <button type="button" className="login-link" onClick={() => switchView('signin')}>
                                Back to sign in
                            </button>
                        </div>
                    </form>
                )}
            </div>
        </div>
    );
}
