'use client';

import React, { useState } from 'react';
import { Radio, Mail, Lock, User, ArrowRight, ShieldCheck, Loader2, CheckCircle2 } from 'lucide-react';
import { authService } from '@/services/api/auth.service';
import { GoogleSignup, LoginResult, TwoFactorChallenge } from '@/types/auth';
import { TurnstileWidget, isCaptchaEnabled } from '@/components/auth/TurnstileWidget';
import { GoogleSignInButton, isGoogleEnabled } from '@/components/auth/GoogleSignInButton';
import { TwoFactorLoginStep } from '@/components/auth/TwoFactorLoginStep';
import { GoogleUsernameStep } from '@/components/auth/GoogleUsernameStep';
import { InlineError } from '@/components/ui/InlineError';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { apiErrorText } from '@/lib/api-error';
import { PASSWORD_HINT, USERNAME_HINT, passwordProblem, usernameProblem } from '@/lib/credential-rules';

interface AuthViewProps {
  initialMode?: 'login' | 'register';
  onLoginSuccess: () => void;
}

const passwordIcon = (
  <Lock className="w-4 h-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
);
// No right padding: PasswordInput adds it for its button
const passwordClass =
  'w-full min-h-11 pl-9 py-2.5 bg-surface-2 border border-line rounded-xl text-sm text-fg placeholder:text-fg-muted focus:outline-hidden focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-60';

export const AuthView: React.FC<AuthViewProps> = ({ initialMode = 'login', onLoginSuccess }) => {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [username, setUsername] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  // 2FA step: the challenge from POST /auth/login or /auth/google (code mailed, 10 minutes)
  const [challenge, setChallenge] = useState<TwoFactorChallenge | null>(null);
  // First Google sign-in for a new email: pick a username
  const [googleSignup, setGoogleSignup] = useState<GoogleSignup | null>(null);
  // Turnstile: single-use token; bumping captchaReset gets a new one after each submit
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const step = challenge ? 'code' : googleSignup ? 'google-username' : 'form';

  // Register only, shown in red below the fields once something is typed
  const passwordError = mode === 'register' && password ? passwordProblem(password) : null;
  const confirmError =
    mode === 'register' && confirmPassword && confirmPassword !== password ? 'Mật khẩu nhập lại không khớp' : null;

  const backToForm = (message: string | null = null) => {
    setChallenge(null);
    setGoogleSignup(null);
    setPassword('');
    setErrorMsg(message);
    setSuccessMsg(null);
  };

  // A session, a 2FA challenge or (Google) "pick a username"
  const handleLoginResult = (result: LoginResult) => {
    if (result.twoFactorRequired) {
      setGoogleSignup(null);
      setChallenge(result);
      return;
    }
    if (result.googleSignupRequired) {
      setGoogleSignup(result);
      return;
    }
    onLoginSuccess();
  };

  const handleGoogleCredential = async (credential: string) => {
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      handleLoginResult(await authService.loginWithGoogle(credential));
    } catch (err: unknown) {
      setErrorMsg(apiErrorText(err, 'Đăng nhập Google thất bại. Vui lòng thử lại.'));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    // Checked before sending: the widget usually solves itself within a second or two
    const needsCaptcha = isCaptchaEnabled() && !captchaToken;
    const captcha = captchaToken ?? undefined;
    let sent = false;
    setLoading(true);

    try {
      if (mode === 'login') {
        if (!username.trim() || !password.trim()) {
          setErrorMsg('Vui lòng nhập tên đăng nhập và mật khẩu');
          return;
        }
        if (needsCaptcha) {
          setErrorMsg('Vui lòng xác nhận bạn không phải người máy');
          return;
        }
        sent = true;
        handleLoginResult(
          await authService.login({ username: username.trim(), password, captchaToken: captcha })
        );
      } else {
        if (!username.trim() || !email.trim() || !password.trim()) {
          setErrorMsg('Vui lòng điền đầy đủ thông tin');
          return;
        }
        const problem = usernameProblem(username.trim());
        if (problem) {
          setErrorMsg(problem);
          return;
        }
        // Already in red below the fields (both are required, so something is typed)
        if (passwordError || confirmError) return;
        if (needsCaptcha) {
          setErrorMsg('Vui lòng xác nhận bạn không phải người máy');
          return;
        }
        sent = true;
        const result = await authService.register({
          username: username.trim(),
          email: email.trim(),
          password,
          captchaToken: captcha,
        });
        // After register, user needs to login; the link in the mail verifies the email
        setSuccessMsg(
          result.emailVerificationSent
            ? `Đăng ký thành công! Đã gửi email xác thực tới ${email.trim()}. Vui lòng đăng nhập.`
            : 'Đăng ký thành công! Vui lòng đăng nhập. Chưa gửi được email xác thực, bạn có thể gửi lại sau khi đăng nhập.'
        );
        setMode('login');
        setPassword('');
        setConfirmPassword('');
      }
    } catch (err: unknown) {
      setErrorMsg(apiErrorText(err, 'Đã xảy ra lỗi. Vui lòng thử lại.'));
    } finally {
      setLoading(false);
      // The token was used up by the server (whatever the answer)
      if (sent && isCaptchaEnabled()) setCaptchaReset((n) => n + 1);
    }
  };

  const switchMode = (next: 'login' | 'register') => {
    setMode(next);
    setErrorMsg(null);
    setSuccessMsg(null);
    setConfirmPassword('');
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-app text-fg">
      <div className="min-h-full flex items-center justify-center px-4 py-8">
      <div className="w-full max-w-md bg-surface border border-line rounded-3xl p-5 sm:p-8 shadow-sm">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center mb-6 sm:mb-8">
          <div className="w-12 h-12 rounded-2xl bg-primary flex items-center justify-center mb-3">
            <Radio className="w-6 h-6 text-on-primary stroke-[2.5]" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-black tracking-tight text-fg">VELTRA</h1>
          <p className="text-sm text-fg-muted mt-1">
            {step === 'code'
              ? 'Xác thực 2 bước'
              : step === 'google-username'
                ? 'Tạo tài khoản bằng Google'
                : mode === 'login'
                ? 'Chào mừng trở lại. Đăng nhập để tiếp tục.'
                : 'Tạo tài khoản để bắt đầu trò chuyện.'}
          </p>
        </div>

        {/* Tab Switch */}
        {step === 'form' && (
        <div className="grid grid-cols-2 p-1 bg-surface-2 rounded-xl mb-6 text-sm font-semibold" role="tablist" aria-label="Đăng nhập hoặc đăng ký">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            onClick={() => switchMode('login')}
            className={`min-h-9 rounded-lg transition-colors ${
              mode === 'login' ? 'bg-surface text-accent shadow-xs' : 'text-fg-muted hover:text-fg'
            }`}
          >
            Đăng nhập
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            onClick={() => switchMode('register')}
            className={`min-h-9 rounded-lg transition-colors ${
              mode === 'register' ? 'bg-surface text-accent shadow-xs' : 'text-fg-muted hover:text-fg'
            }`}
          >
            Đăng ký
          </button>
        </div>
        )}

        {/* Messages */}
        <InlineError message={errorMsg} onDismiss={() => setErrorMsg(null)} className="mb-4" />
        {successMsg && (
          <div
            role="status"
            className="mb-4 flex items-start gap-2 px-3 py-2 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <p className="flex-1 leading-4">{successMsg}</p>
          </div>
        )}

        {/* 2FA step: code mailed to the account */}
        {challenge && (
          <TwoFactorLoginStep
            key={challenge.challengeToken}
            challenge={challenge}
            onSuccess={onLoginSuccess}
            onRestart={backToForm}
          />
        )}

        {/* First Google sign-in: pick a username */}
        {googleSignup && !challenge && (
          <GoogleUsernameStep signup={googleSignup} onResult={handleLoginResult} onRestart={backToForm} />
        )}

        {/* Form */}
        {step === 'form' && (
        <>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="auth-username" className="block text-xs font-semibold text-fg mb-1.5">
              Tên đăng nhập
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
              <input
                id="auth-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full min-h-11 pl-9 pr-3 py-2.5 bg-surface-2 border border-line rounded-xl text-sm text-fg placeholder:text-fg-muted focus:outline-hidden focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
                placeholder="username"
                required
                disabled={loading}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                aria-describedby={mode === 'register' ? 'auth-username-hint' : undefined}
              />
            </div>
            {mode === 'register' && (
              <p id="auth-username-hint" className="mt-1.5 text-xs text-fg-muted">{USERNAME_HINT}</p>
            )}
          </div>

          {mode === 'register' && (
            <div>
              <label htmlFor="auth-email" className="block text-xs font-semibold text-fg mb-1.5">
                Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                <input
                  id="auth-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full min-h-11 pl-9 pr-3 py-2.5 bg-surface-2 border border-line rounded-xl text-sm text-fg placeholder:text-fg-muted focus:outline-hidden focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
                  placeholder="name@email.com"
                  required
                  disabled={loading}
                  autoComplete="email"
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor="auth-password" className="block text-xs font-semibold text-fg mb-1.5">
              Mật khẩu
            </label>
            <PasswordInput
              key={mode}
              id="auth-password"
              icon={passwordIcon}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={passwordClass}
              placeholder="••••••••"
              required
              disabled={loading}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              error={passwordError}
              hint={mode === 'register' ? PASSWORD_HINT : undefined}
            />
          </div>

          {mode === 'register' && (
            <div>
              <label htmlFor="auth-confirm-password" className="block text-xs font-semibold text-fg mb-1.5">
                Xác nhận mật khẩu
              </label>
              <PasswordInput
                id="auth-confirm-password"
                icon={passwordIcon}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className={passwordClass}
                placeholder="••••••••"
                required
                disabled={loading}
                autoComplete="new-password"
                error={confirmError}
              />
            </div>
          )}

          {/* One widget per form: its token is only valid for that action */}
          <TurnstileWidget
            key={mode}
            action={mode}
            onToken={setCaptchaToken}
            resetKey={captchaReset}
          />

          <button
            type="submit"
            disabled={loading}
            className="w-full flex items-center justify-center gap-2 min-h-11 rounded-xl bg-primary hover:bg-primary-hover disabled:opacity-60 disabled:cursor-not-allowed text-on-primary text-sm font-semibold transition-colors mt-2"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Đang xử lý...</span>
              </>
            ) : (
              <>
                <span>{mode === 'login' ? 'Đăng nhập' : 'Đăng ký'}</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </>
            )}
          </button>
        </form>

        {isGoogleEnabled() && (
          <div className="mt-5 space-y-4">
            <div className="flex items-center gap-3 text-xs text-fg-muted" aria-hidden="true">
              <span className="flex-1 h-px bg-line" />
              hoặc
              <span className="flex-1 h-px bg-line" />
            </div>
            <GoogleSignInButton
              onCredential={(credential) => void handleGoogleCredential(credential)}
              text={mode === 'login' ? 'signin_with' : 'signup_with'}
              disabled={loading}
            />
          </div>
        )}
        </>
        )}

        {/* Footer */}
        <div className="mt-6 flex items-center justify-center gap-1.5 text-xs text-fg-muted text-center">
          <ShieldCheck className="w-4 h-4 shrink-0 text-accent" aria-hidden="true" />
          <span>Hỗ trợ xác thực 2 bước qua email để bảo vệ tài khoản</span>
        </div>
      </div>
      </div>
    </div>
  );
};
