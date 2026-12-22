import { useCallback, useState } from 'react';
import { authService } from '@/services/api/auth.service';
import { apiErrorText } from '@/lib/api-error';
import { CodeSent, SettingsCodePurpose } from '@/types/auth';
import { useCountdown } from './use-countdown';

/**
 * A code mailed for a settings change (2FA on / off, password). send() asks the server (the
 * current password, when the account has one, every time); `sent` = where it went.
 * The server keeps one code per purpose: a new send replaces the previous code.
 */
export function useSettingsCode(purpose: SettingsCodePurpose) {
  const [sent, setSent] = useState<CodeSent | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const countdown = useCountdown();
  const { start } = countdown;

  const send = useCallback(
    async (currentPassword?: string): Promise<boolean> => {
      setSending(true);
      setError(null);
      try {
        const result = await authService.sendSettingsCode(purpose, currentPassword);
        setSent(result);
        start(result.resendAfter);
        return true;
      } catch (err: unknown) {
        setError(apiErrorText(err, 'Không gửi được mã. Vui lòng thử lại.'));
        return false;
      } finally {
        setSending(false);
      }
    },
    [purpose, start]
  );

  const reset = useCallback(() => {
    setSent(null);
    setError(null);
  }, []);

  return { sent, sending, error, setError, send, reset, secondsLeft: countdown.secondsLeft };
}
