import React, { useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { authService } from '@/services/api/auth.service';
import { useCopyFeedback } from '@/hooks/use-copy-feedback';
import { useSettingsCode } from '@/hooks/use-settings-code';
import { InlineError } from '@/components/ui/InlineError';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { apiErrorText } from '@/lib/api-error';
import { PASSWORD_HINT, passwordProblem } from '@/lib/credential-rules';

interface ChangePasswordFormProps {
  // Called after the password changed (the button shows "Đã đổi" for 2 s)
  onSuccess: () => void;
  // 2FA on: the server also needs a code mailed for 'password'
  twoFactorEnabled: boolean;
  // false (account made with Google): "Đặt mật khẩu", no current password, always a mailed code
  hasPassword: boolean;
}

const inputClass =
  'w-full px-3 py-2 rounded-xl bg-surface border border-line text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/20';

// No right padding: PasswordInput adds it for its button
const passwordClass = inputClass.replace('px-3', 'pl-3');
const secondaryButton =
  'flex items-center justify-center gap-1.5 min-h-10 px-3 rounded-xl border border-line text-xs font-semibold text-fg hover:bg-surface-2 disabled:opacity-50';

// Same rules as the server (ChangePasswordDto): lib/credential-rules, different from the current one
export const ChangePasswordForm: React.FC<ChangePasswordFormProps> = ({ onSuccess, twoFactorEnabled, hasPassword }) => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const done = useCopyFeedback();
  const [submitting, setSubmitting] = useState(false);
  const mailed = useSettingsCode('password');
  const needsCode = twoFactorEnabled || !hasPassword;

  // Shown in red below the fields once something is typed
  const passwordError = newPassword ? passwordProblem(newPassword) : null;
  const confirmError =
    confirmPassword && confirmPassword !== newPassword ? 'Mật khẩu nhập lại không khớp' : null;

  const validate = (): string | null => {
    if (hasPassword && !currentPassword) return 'Nhập mật khẩu hiện tại';
    if (!newPassword) return 'Nhập mật khẩu mới';
    if (!confirmPassword) return 'Nhập lại mật khẩu mới';
    if (hasPassword && newPassword === currentPassword) return 'Mật khẩu mới phải khác mật khẩu hiện tại';
    if (needsCode && !mailed.sent) return 'Bấm “Gửi mã” để nhận mã xác thực qua email';
    if (needsCode && !code.trim()) return 'Nhập mã xác thực trong email';
    return null;
  };

  const handleSendCode = async () => {
    setError(null);
    if (hasPassword && !currentPassword) {
      setError('Nhập mật khẩu hiện tại để nhận mã');
      return;
    }
    if (await mailed.send(hasPassword ? currentPassword : undefined)) setCode('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    if (passwordError || confirmError) return;
    setSubmitting(true);
    try {
      await authService.changePassword(
        hasPassword ? currentPassword : undefined,
        newPassword,
        needsCode ? code.replace(/\s/g, '') : undefined
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setCode('');
      mailed.reset();
      done.flash();
      onSuccess();
    } catch (err: unknown) {
      setError(apiErrorText(err, hasPassword ? 'Không thể đổi mật khẩu' : 'Không thể đặt mật khẩu'));
    } finally {
      setSubmitting(false);
    }
  };

  const busy = submitting || mailed.sending;
  return (
    <form onSubmit={handleSubmit} className="space-y-3 pt-5">
      <div>
        <h4 className="text-xs font-semibold text-fg">{hasPassword ? 'Đổi mật khẩu' : 'Đặt mật khẩu'}</h4>
        <p className="text-[11px] text-fg-muted">
          {hasPassword
            ? 'Sau khi đổi, mọi thiết bị khác sẽ bị đăng xuất; thiết bị này vẫn giữ đăng nhập.'
            : 'Tài khoản đang chỉ đăng nhập bằng Google. Đặt mật khẩu để đăng nhập bằng tên đăng nhập; mọi thiết bị khác sẽ bị đăng xuất.'}
        </p>
      </div>

      {hasPassword && (
        <PasswordInput
          autoComplete="current-password"
          placeholder="Mật khẩu hiện tại"
          aria-label="Mật khẩu hiện tại"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          className={passwordClass}
        />
      )}
      <PasswordInput
        autoComplete="new-password"
        placeholder="Mật khẩu mới"
        aria-label="Mật khẩu mới"
        value={newPassword}
        onChange={(e) => setNewPassword(e.target.value)}
        className={passwordClass}
        error={passwordError}
        hint={PASSWORD_HINT}
      />
      <PasswordInput
        autoComplete="new-password"
        placeholder="Nhập lại mật khẩu mới"
        aria-label="Nhập lại mật khẩu mới"
        value={confirmPassword}
        onChange={(e) => setConfirmPassword(e.target.value)}
        className={passwordClass}
        error={confirmError}
      />
      {needsCode && (
        <div className="space-y-2">
          <div className="flex gap-2">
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
              className={inputClass}
            />
            <button
              type="button"
              onClick={() => void handleSendCode()}
              disabled={busy || mailed.secondsLeft > 0}
              className={`${secondaryButton} shrink-0`}
            >
              {mailed.sending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {mailed.secondsLeft > 0 ? `${mailed.secondsLeft} giây` : mailed.sent ? 'Gửi lại mã' : 'Gửi mã'}
            </button>
          </div>
          {mailed.sent && (
            <p role="status" className="text-[11px] text-emerald-700 dark:text-emerald-300">
              {mailed.sent.message}
            </p>
          )}
        </div>
      )}

      <InlineError
        message={error ?? mailed.error}
        onDismiss={() => {
          setError(null);
          mailed.setError(null);
        }}
      />

      <button
        type="submit"
        disabled={busy}
        className="flex items-center justify-center gap-2 min-h-10 px-4 rounded-xl bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-xs font-semibold"
      >
        {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
        {!submitting && done.isFlashed() && <Check className="w-3.5 h-3.5" />}
        {done.isFlashed() ? (hasPassword ? 'Đã đổi' : 'Đã đặt') : hasPassword ? 'Đổi mật khẩu' : 'Đặt mật khẩu'}
      </button>
    </form>
  );
};
