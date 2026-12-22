'use client';

import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, MailX, Radio } from 'lucide-react';
import { authService } from '@/services/api/auth.service';
import { apiErrorText } from '@/lib/api-error';

type State =
  | { kind: 'verifying' }
  | { kind: 'done'; email: string }
  | { kind: 'failed'; message: string };

// The token is in the fragment (#token=…): never sent to a server by the browser
export function readVerifyToken(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  return token && /^[0-9a-f]{64}$/.test(token) ? token : null;
}

/**
 * The link from the verification mail. Works signed in or not (another browser, another device).
 * The token is used once: read from the fragment, removed from the address bar, then posted.
 */
export const VerifyEmailView: React.FC = () => {
  const [state, setState] = useState<State>({ kind: 'verifying' });
  // React may run the effect twice in development: the token must be posted only once
  const request = useRef<Promise<State> | null>(null);

  useEffect(() => {
    if (!request.current) {
      const token = readVerifyToken(window.location.hash);
      // Not left in the history / address bar (a shared screenshot, a synced tab)
      window.history.replaceState(null, '', window.location.pathname);
      request.current = token
        ? authService.verifyEmail(token).then(
            (res): State => ({ kind: 'done', email: res.email }),
            (err: unknown): State => ({
              kind: 'failed',
              message: apiErrorText(err, 'Không xác thực được email. Vui lòng thử lại.'),
            })
          )
        : Promise.resolve<State>({
            kind: 'failed',
            message: 'Liên kết xác thực không hợp lệ hoặc đã hết hạn',
          });
    }
    let cancelled = false;
    void request.current.then((next) => {
      if (!cancelled) setState(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="fixed inset-0 overflow-y-auto bg-app text-fg">
      <div className="min-h-full flex items-center justify-center px-4 py-8">
        <div className="w-full max-w-md bg-surface border border-line rounded-3xl p-6 sm:p-8 shadow-sm text-center">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-primary flex items-center justify-center mb-3">
            <Radio className="w-6 h-6 text-on-primary stroke-[2.5]" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-black tracking-tight mb-4">Xác thực email</h1>

          {state.kind === 'verifying' && (
            <div role="status" className="flex flex-col items-center gap-2 text-sm text-fg-muted">
              <Loader2 className="w-6 h-6 animate-spin text-primary" aria-hidden="true" />
              Đang xác thực…
            </div>
          )}
          {state.kind === 'done' && (
            <div role="status" className="flex flex-col items-center gap-2 text-sm">
              <CheckCircle2 className="w-8 h-8 text-online" aria-hidden="true" />
              <p>
                Đã xác thực <b>{state.email}</b>.
              </p>
            </div>
          )}
          {state.kind === 'failed' && (
            <div role="alert" className="flex flex-col items-center gap-2 text-sm">
              <MailX className="w-8 h-8 text-danger" aria-hidden="true" />
              <p>{state.message}</p>
              <p className="text-xs text-fg-muted">
                Đăng nhập rồi bấm “Gửi lại email” trên thông báo nhắc xác thực để nhận liên kết mới.
              </p>
            </div>
          )}

          {state.kind !== 'verifying' && (
            <a
              href="/chat"
              className="mt-6 inline-flex items-center justify-center min-h-11 px-6 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold"
            >
              Mở Veltra
            </a>
          )}
        </div>
      </div>
    </div>
  );
};
