import React, { useState } from 'react';
import { Loader2, ShieldCheck, ShieldOff } from 'lucide-react';
import { authService } from '@/services/api/auth.service';
import { TwoFactorStatus } from '@/types/auth';
import { formatDate } from '@/lib/utils';
import { apiErrorText } from '@/lib/api-error';
import { useSettingsCode } from '@/hooks/use-settings-code';
import { InlineError } from '@/components/ui/InlineError';
import { PasswordInput } from '@/components/ui/PasswordInput';

interface TwoFactorSectionProps {
  status: TwoFactorStatus | null;
  loadFailed: boolean;
  // An account made with Google may have no password: the mailed code alone confirms it
  hasPassword: boolean;
  // Reloads GET /auth/2fa after a change
  onChanged: () => void;
}

export const settingsInputClass =
  'w-full px-3 py-2 rounded-xl bg-surface border border-line text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/20';
export const settingsPrimaryButton =
  'flex items-center justify-center gap-2 min-h-10 px-4 rounded-xl bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-xs font-semibold';
export const settingsSecondaryButton =
  'flex items-center justify-center gap-1.5 min-h-10 px-3 rounded-xl border border-line text-xs font-semibold text-fg hover:bg-surface-2 disabled:opacity-50';
const passwordClass = settingsInputClass.replace('px-3', 'pl-3');

/**
 * Two-step verification by email: when signing in, a 6-digit code is mailed to the account's
 * address. Turning it on or off needs a code mailed now (plus the password, if there is one).
 */
export const TwoFactorSection: React.FC<TwoFactorSectionProps> = ({ status, loadFailed, hasPassword, onChanged }) => {
  const [action, setAction] = useState<'enable' | 'disable' | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const enableCode = useSettingsCode('enable');
  const disableCode = useSettingsCode('disable');
  const mailed = action === 'disable' ? disableCode : enableCode;

  const open = (next: 'enable' | 'disable' | null) => {
    setAction(next);
    setPassword('');
    setCode('');
    setError(null);
    enableCode.reset();
    disableCode.reset();
  };

  const handleSend = async () => {
    setError(null);
    if (hasPassword && !password) {
      setError('Nhập mật khẩu hiện tại');
      return;
    }
    if (await mailed.send(hasPassword ? password : undefined)) setCode('');
  };

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mailed.sent) {
      void handleSend();
      return;
    }
    const value = code.replace(/\s/g, '');
    if (!/^\d{6}$/.test(value)) {
      setError('Nhập mã 6 số trong email');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      if (action === 'enable') await authService.enableTwoFactor(value);
      else await authService.disableTwoFactor(value);
      open(null);
      onChanged();
    } catch (err: unknown) {
      setError(apiErrorText(err, action === 'enable' ? 'Không thể bật xác thực 2 bước' : 'Không thể tắt xác thực 2 bước'));
      setCode('');
    } finally {
      setSubmitting(false);
    }
  };

  const busy = submitting || mailed.sending;
  return (
    <div className="space-y-3 py-5">
      <div className="flex items-start gap-3">
        {status?.enabled ? (
          <ShieldCheck className="w-5 h-5 text-online shrink-0 mt-0.5" aria-hidden="true" />
        ) : (
          <ShieldOff className="w-5 h-5 text-fg-muted shrink-0 mt-0.5" aria-hidden="true" />
        )}
        <div>
          <h4 className="text-xs font-semibold text-fg">Xác thực 2 bước qua email</h4>
          <p className="text-[11px] text-fg-muted">
            {status === null
              ? loadFailed
                ? 'Không tải được trạng thái, thử mở lại mục này.'
                : 'Đang tải…'
              : status.enabled
                ? `Đang bật${status.enabledAt ? ` từ ${formatDate(status.enabledAt)}` : ''} · mã đăng nhập gửi tới ${status.email}`
                : `Khi đăng nhập, cần thêm mã 6 số gửi tới ${status.email}.`}
          </p>
        </div>
      </div>

      {status && action === null && (
        <div className="flex flex-wrap gap-2">
          {status.enabled ? (
            <button type="button" onClick={() => open('disable')} className={`${settingsSecondaryButton} text-danger`}>
              Tắt xác thực 2 bước
            </button>
          ) : (
            <button type="button" onClick={() => open('enable')} className={settingsPrimaryButton}>
              Bật xác thực 2 bước
            </button>
          )}
        </div>
      )}

      {action && (
        <form onSubmit={handleConfirm} className="space-y-3">
          <p className="text-[11px] text-fg-muted">
            {hasPassword ? 'Nhập mật khẩu rồi bấm “Gửi mã”. ' : 'Bấm “Gửi mã”. '}
            Một mã 6 số sẽ được gửi tới {status?.email ?? 'email của bạn'} (hiệu lực 10 phút).
          </p>
          {hasPassword && (
            <PasswordInput
              autoComplete="current-password"
              placeholder="Mật khẩu hiện tại"
              aria-label="Mật khẩu hiện tại"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={passwordClass}
              disabled={busy}
            />
          )}
          {mailed.sent && (
            <>
              <p role="status" className="text-[11px] text-emerald-700 dark:text-emerald-300">
                {mailed.sent.message}
              </p>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                spellCheck={false}
                maxLength={10}
                placeholder="Mã 6 số trong email"
                aria-label="Mã xác thực"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className={settingsInputClass}
                disabled={submitting}
                autoFocus
              />
            </>
          )}
          <InlineError
            message={error ?? mailed.error}
            onDismiss={() => {
              setError(null);
              mailed.setError(null);
            }}
          />
          <div className="flex flex-wrap gap-2">
            {mailed.sent && (
              <button type="submit" disabled={busy} className={settingsPrimaryButton}>
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {action === 'enable' ? 'Bật' : 'Tắt'}
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={busy || mailed.secondsLeft > 0}
              className={mailed.sent ? settingsSecondaryButton : settingsPrimaryButton}
            >
              {mailed.sending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {mailed.sent
                ? mailed.secondsLeft > 0
                  ? `Gửi lại mã (${mailed.secondsLeft} giây)`
                  : 'Gửi lại mã'
                : 'Gửi mã'}
            </button>
            <button type="button" onClick={() => open(null)} disabled={busy} className={settingsSecondaryButton}>
              Huỷ
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
