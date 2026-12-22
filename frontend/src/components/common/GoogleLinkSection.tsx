import React, { useState } from 'react';
import { Link2, Link2Off, Loader2 } from 'lucide-react';
import { authService } from '@/services/api/auth.service';
import { apiErrorText } from '@/lib/api-error';
import { InlineError } from '@/components/ui/InlineError';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { GoogleSignInButton, isGoogleEnabled } from '@/components/auth/GoogleSignInButton';
import { settingsInputClass, settingsPrimaryButton, settingsSecondaryButton } from './TwoFactorSection';

interface GoogleLinkSectionProps {
  googleLinked: boolean;
  hasPassword: boolean;
  // Re-reads the profile (googleLinked); user:updated does it in the other tabs
  onChanged: () => void;
}

const passwordClass = settingsInputClass.replace('px-3', 'pl-3');

/**
 * "Đăng nhập bằng Google" for an existing account: linked here after the password confirms it
 * (an email that already has an account is never linked automatically at sign-in).
 * Unlinking needs a password to sign in with afterwards.
 */
export const GoogleLinkSection: React.FC<GoogleLinkSectionProps> = ({ googleLinked, hasPassword, onChanged }) => {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Nothing to show: Google sign-in is not configured and nothing is linked
  if (!googleLinked && !isGoogleEnabled()) return null;

  const close = () => {
    setOpen(false);
    setPassword('');
    setError(null);
  };

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setError(null);
    setSubmitting(true);
    try {
      await action();
      close();
      onChanged();
    } catch (err: unknown) {
      setError(apiErrorText(err, fallback));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCredential = (credential: string) => {
    if (!password) {
      setError('Nhập mật khẩu hiện tại trước');
      return;
    }
    void run(() => authService.linkGoogle(credential, password), 'Không liên kết được Google');
  };

  const handleUnlink = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError('Nhập mật khẩu hiện tại');
      return;
    }
    void run(() => authService.unlinkGoogle(password), 'Không hủy được liên kết Google');
  };

  return (
    <div className="space-y-3 py-5">
      <div className="flex items-start gap-3">
        {googleLinked ? (
          <Link2 className="w-5 h-5 text-online shrink-0 mt-0.5" aria-hidden="true" />
        ) : (
          <Link2Off className="w-5 h-5 text-fg-muted shrink-0 mt-0.5" aria-hidden="true" />
        )}
        <div>
          <h4 className="text-xs font-semibold text-fg">Đăng nhập bằng Google</h4>
          <p className="text-[11px] text-fg-muted">
            {googleLinked
              ? hasPassword
                ? 'Đã liên kết. Có thể đăng nhập bằng Google hoặc mật khẩu.'
                : 'Đã liên kết. Tài khoản chỉ đăng nhập bằng Google: đặt mật khẩu bên dưới trước khi hủy liên kết.'
              : 'Chưa liên kết. Liên kết để đăng nhập bằng tài khoản Google (xác thực 2 bước vẫn áp dụng).'}
          </p>
        </div>
      </div>

      {!open && (googleLinked ? hasPassword : true) && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={googleLinked ? `${settingsSecondaryButton} text-danger` : settingsPrimaryButton}
        >
          {googleLinked ? 'Hủy liên kết' : 'Liên kết Google'}
        </button>
      )}

      {open && !googleLinked && (
        <div className="space-y-3">
          <p className="text-[11px] text-fg-muted">Nhập mật khẩu, rồi chọn tài khoản Google.</p>
          <PasswordInput
            autoComplete="current-password"
            placeholder="Mật khẩu hiện tại"
            aria-label="Mật khẩu hiện tại"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={passwordClass}
            disabled={submitting}
          />
          <div className="max-w-xs">
            <GoogleSignInButton
              onCredential={handleCredential}
              text="continue_with"
              disabled={submitting || !password}
            />
          </div>
          {submitting && <Loader2 className="w-4 h-4 animate-spin text-primary" aria-label="Đang liên kết" />}
          <InlineError message={error} onDismiss={() => setError(null)} />
          <button type="button" onClick={close} disabled={submitting} className={settingsSecondaryButton}>
            Huỷ
          </button>
        </div>
      )}

      {open && googleLinked && (
        <form onSubmit={handleUnlink} className="space-y-3">
          <PasswordInput
            autoComplete="current-password"
            placeholder="Mật khẩu hiện tại"
            aria-label="Mật khẩu hiện tại"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={passwordClass}
            disabled={submitting}
          />
          <InlineError message={error} onDismiss={() => setError(null)} />
          <div className="flex gap-2">
            <button type="submit" disabled={submitting} className={`${settingsSecondaryButton} text-danger`}>
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Hủy liên kết
            </button>
            <button type="button" onClick={close} disabled={submitting} className={settingsSecondaryButton}>
              Huỷ
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
