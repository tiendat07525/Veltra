'use client';

import React, { useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, Loader2, MailCheck, RotateCw, ShieldCheck } from 'lucide-react';
import { authService } from '@/services/api/auth.service';
import { apiErrorText } from '@/lib/api-error';
import { useCountdown } from '@/hooks/use-countdown';
import { InlineError } from '@/components/ui/InlineError';
import { TwoFactorChallenge } from '@/types/auth';
import { authBackButton, authIconClass, authInputClass, authPrimaryButton } from './auth-styles';

const WRONG_CODE = 'Mã xác thực không đúng';

interface TwoFactorLoginStepProps {
  challenge: TwoFactorChallenge;
  onSuccess: () => void;
  // Back to the first step; message = why (expired, too many wrong codes)
  onRestart: (message: string | null) => void;
}

/**
 * Second sign-in step: the 6-digit code mailed to the account (10 minutes, 5 wrong tries).
 * "Gửi lại mã" after the server's wait; the newest code replaces the previous one.
 */
export const TwoFactorLoginStep: React.FC<TwoFactorLoginStepProps> = ({ challenge, onSuccess, onRestart }) => {
  const [code, setCode] = useState('');
  const [email, setEmail] = useState(challenge.email);
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const resend = useCountdown();
  const { start } = resend;

  useEffect(() => {
    start(challenge.resendAfter);
  }, [challenge, start]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = code.replace(/\s/g, '');
    if (!/^\d{6}$/.test(value)) {
      setError('Nhập mã 6 số trong email');
      return;
    }
    setLoading(true);
    setError(null);
    setInfo(null);
    try {
      await authService.loginTwoFactor(challenge.challengeToken, value);
      onSuccess();
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      const msg = apiErrorText(err, 'Đã xảy ra lỗi. Vui lòng thử lại.');
      if (status === 401 && msg !== WRONG_CODE) {
        // Challenge expired or too many wrong codes: start again from the first step
        onRestart(msg);
        return;
      }
      setError(msg);
      if (status !== 429) setCode('');
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setResending(true);
    setError(null);
    setInfo(null);
    try {
      const sent = await authService.resendLoginCode(challenge.challengeToken);
      setEmail(sent.email);
      setInfo(sent.message);
      setCode('');
      start(sent.resendAfter);
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      const msg = apiErrorText(err, 'Không gửi lại được mã. Vui lòng thử lại.');
      if (status === 401) {
        onRestart(msg);
        return;
      }
      setError(msg);
    } finally {
      setResending(false);
    }
  };

  const busy = loading || resending;
  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-surface-2 text-xs text-fg">
        <MailCheck className="w-4 h-4 shrink-0 text-accent" aria-hidden="true" />
        <p className="flex-1 leading-4">
          Mã 6 số đã được gửi tới <b>{email}</b>. Mã có hiệu lực 10 phút. Nếu không thấy, hãy xem thư mục Spam.
        </p>
      </div>

      <InlineError message={error} onDismiss={() => setError(null)} />
      {info && (
        <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">
          {info}
        </p>
      )}

      <div>
        <label htmlFor="two-factor-code" className="block text-xs font-semibold text-fg mb-1.5">
          Mã xác thực
        </label>
        <div className="relative">
          <KeyRound className={authIconClass} aria-hidden="true" />
          <input
            id="two-factor-code"
            type="text"
            inputMode="numeric"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className={`${authInputClass} tracking-widest`}
            placeholder="123456"
            maxLength={10}
            disabled={loading}
            autoFocus
            autoComplete="one-time-code"
            spellCheck={false}
          />
        </div>
      </div>

      <button type="submit" disabled={busy} className={authPrimaryButton}>
        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        ) : (
          <ShieldCheck className="w-4 h-4" aria-hidden="true" />
        )}
        <span>Xác nhận</span>
      </button>
      <button
        type="button"
        onClick={() => void handleResend()}
        disabled={busy || resend.secondsLeft > 0}
        className={`${authBackButton} disabled:opacity-60 disabled:cursor-not-allowed`}
      >
        {resending ? (
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        ) : (
          <RotateCw className="w-4 h-4" aria-hidden="true" />
        )}
        {resend.secondsLeft > 0 ? `Gửi lại mã (${resend.secondsLeft} giây)` : 'Gửi lại mã'}
      </button>
      <button type="button" onClick={() => onRestart(null)} disabled={busy} className={authBackButton}>
        <ArrowLeft className="w-4 h-4" aria-hidden="true" />
        Quay lại
      </button>
    </form>
  );
};
