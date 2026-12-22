'use client';

import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, Loader2, User } from 'lucide-react';
import { authService } from '@/services/api/auth.service';
import { apiErrorText } from '@/lib/api-error';
import { USERNAME_HINT, usernameProblem } from '@/lib/credential-rules';
import { InlineError } from '@/components/ui/InlineError';
import { GoogleSignup, LoginResult } from '@/types/auth';
import { authBackButton, authIconClass, authInputClass, authPrimaryButton } from './auth-styles';

interface GoogleUsernameStepProps {
  signup: GoogleSignup;
  // A session (or, in theory, a 2FA challenge) for the new account
  onResult: (result: LoginResult) => void;
  onRestart: (message: string | null) => void;
}

// First sign-in with Google for an email that has no account: pick the username, then the
// account is created without a password (one can be set later in Cài đặt → Bảo mật).
export const GoogleUsernameStep: React.FC<GoogleUsernameStepProps> = ({ signup, onResult, onRestart }) => {
  const [username, setUsername] = useState(signup.suggestedUsername);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = username.trim();
    const problem = usernameProblem(value);
    if (problem) {
      setError(problem);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      onResult(await authService.registerWithGoogle(signup.signupToken, value));
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      const msg = apiErrorText(err, 'Không tạo được tài khoản. Vui lòng thử lại.');
      // The sign-up expired, or the Google account / email got an account meanwhile
      if (status === 401) {
        onRestart(msg);
        return;
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <p className="text-xs text-fg-muted">
        Tạo tài khoản Veltra mới cho <b className="text-fg">{signup.email}</b>. Chọn tên đăng nhập (có thể dùng để tìm
        bạn bè).
      </p>
      <InlineError message={error} onDismiss={() => setError(null)} />
      <div>
        <label htmlFor="google-username" className="block text-xs font-semibold text-fg mb-1.5">
          Tên đăng nhập
        </label>
        <div className="relative">
          <User className={authIconClass} aria-hidden="true" />
          <input
            id="google-username"
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className={authInputClass}
            placeholder="username"
            required
            disabled={loading}
            autoFocus
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby="google-username-hint"
          />
        </div>
        <p id="google-username-hint" className="mt-1.5 text-xs text-fg-muted">
          {USERNAME_HINT}
        </p>
      </div>
      <button type="submit" disabled={loading} className={authPrimaryButton}>
        {loading ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}
        <span>Tạo tài khoản</span>
        {!loading && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
      </button>
      <button type="button" onClick={() => onRestart(null)} disabled={loading} className={authBackButton}>
        <ArrowLeft className="w-4 h-4" aria-hidden="true" />
        Quay lại
      </button>
    </form>
  );
};
