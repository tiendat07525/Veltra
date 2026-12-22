'use client';

import React, { useState } from 'react';
import { Loader2, MailWarning, X } from 'lucide-react';
import { authService } from '@/services/api/auth.service';
import { apiErrorText } from '@/lib/api-error';
import { useCountdown } from '@/hooks/use-countdown';
import { CurrentUserProfile } from '@/types/user';

/**
 * Reminder for an account whose email is not verified yet. Nothing is blocked; "Để sau" hides it
 * until the next page load. It disappears by itself once the link is opened (user:updated →
 * the profile is read again, also in other tabs).
 */
export const EmailVerifyBanner: React.FC<{ currentUser: CurrentUserProfile | null }> = ({ currentUser }) => {
  const [hidden, setHidden] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const resend = useCountdown();

  // false only: an older server without the field shows nothing
  if (!currentUser || currentUser.emailVerified !== false || hidden) return null;

  const handleResend = async () => {
    setSending(true);
    setNotice(null);
    try {
      const sent = await authService.resendVerificationEmail();
      setNotice({ text: `${sent.message}. Mở liên kết trong email (hiệu lực 24 giờ).`, error: false });
      resend.start(sent.resendAfter);
    } catch (err: unknown) {
      setNotice({ text: apiErrorText(err, 'Không gửi được email. Vui lòng thử lại.'), error: true });
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Nhắc xác thực email"
      className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 bg-amber-500/10 border-b border-line text-xs text-fg"
    >
      <MailWarning className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <p className="flex-1 min-w-[12rem]">
        {notice ? (
          <span role={notice.error ? 'alert' : 'status'} className={notice.error ? 'text-danger' : undefined}>
            {notice.text}
          </span>
        ) : (
          <>
            Email <b>{currentUser.email}</b> chưa được xác thực. Xác thực để nhận mã đăng nhập và lấy lại tài khoản
            khi cần.
          </>
        )}
      </p>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => void handleResend()}
          disabled={sending || resend.secondsLeft > 0}
          className="flex items-center gap-1.5 min-h-8 px-3 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-60 text-on-primary font-semibold"
        >
          {sending && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
          {resend.secondsLeft > 0 ? `Gửi lại (${resend.secondsLeft} giây)` : 'Gửi lại email'}
        </button>
        <button
          type="button"
          onClick={() => setHidden(true)}
          className="flex items-center justify-center w-8 h-8 rounded-lg text-fg-muted hover:text-fg hover:bg-surface-2"
          aria-label="Để sau"
          title="Để sau"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
