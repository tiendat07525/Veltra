'use client';

import React, { useEffect, useRef, useState } from 'react';
import { getTurnstileSiteKey } from '@/config/env';
import { loadExternalScript } from '@/lib/external-script';

export const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export const isCaptchaEnabled = () => !!getTurnstileSiteKey();

interface TurnstileWidgetProps {
  // Checked by the server: a token made for one form is refused on the other
  action: 'login' | 'register';
  // A new token, or null when it expired / failed (single use: reset after each submit)
  onToken: (token: string | null) => void;
  // Changing it resets the widget (a token is used up by every submit)
  resetKey: number;
}

/**
 * Cloudflare Turnstile ("Xác nhận bạn không phải người máy"). Renders nothing without
 * NEXT_PUBLIC_TURNSTILE_SITE_KEY. Usually solves itself without a click.
 */
export const TurnstileWidget: React.FC<TurnstileWidgetProps> = ({ action, onToken, resetKey }) => {
  const siteKey = getTurnstileSiteKey();
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    loadExternalScript(TURNSTILE_SCRIPT)
      .then(() => {
        if (cancelled || !container.current || !window.turnstile) return;
        widgetId.current = window.turnstile.render(container.current, {
          sitekey: siteKey,
          action,
          theme: 'auto',
          language: 'vi',
          callback: (token: string) => onTokenRef.current(token),
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => onTokenRef.current(null),
        });
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [siteKey, action]);

  useEffect(() => {
    if (resetKey === 0 || !widgetId.current || !window.turnstile) return;
    onTokenRef.current(null);
    window.turnstile.reset(widgetId.current);
  }, [resetKey]);

  if (!siteKey) return null;
  return (
    <div className="flex flex-col items-center gap-1">
      <div ref={container} className="min-h-[65px]" data-testid="turnstile" />
      {loadFailed && (
        <p role="alert" className="text-xs text-danger">
          Không tải được xác nhận chống người máy. Kiểm tra kết nối rồi tải lại trang.
        </p>
      )}
    </div>
  );
};
