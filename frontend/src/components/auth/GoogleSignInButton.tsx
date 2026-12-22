'use client';

import React, { useEffect, useRef, useState } from 'react';
import { getGoogleClientId } from '@/config/env';
import { loadExternalScript } from '@/lib/external-script';

export const GOOGLE_SCRIPT = 'https://accounts.google.com/gsi/client';

interface GoogleIdApi {
  initialize: (options: Record<string, unknown>) => void;
  renderButton: (el: HTMLElement, options: Record<string, unknown>) => void;
}
declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleIdApi } };
  }
}

export const isGoogleEnabled = () => !!getGoogleClientId();

interface GoogleSignInButtonProps {
  // The ID token from Google, verified by the server
  onCredential: (credential: string) => void;
  text?: 'signin_with' | 'signup_with' | 'continue_with';
  disabled?: boolean;
}

/**
 * Google's own button (Google Identity Services, popup). Renders nothing without
 * NEXT_PUBLIC_GOOGLE_CLIENT_ID. Google draws it in an iframe, so its look follows Google's rules.
 */
export const GoogleSignInButton: React.FC<GoogleSignInButtonProps> = ({
  onCredential,
  text = 'continue_with',
  disabled = false,
}) => {
  const clientId = getGoogleClientId();
  const container = useRef<HTMLDivElement>(null);
  const onCredentialRef = useRef(onCredential);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    onCredentialRef.current = onCredential;
  }, [onCredential]);

  useEffect(() => {
    if (!clientId) return;
    let cancelled = false;
    loadExternalScript(GOOGLE_SCRIPT)
      .then(() => {
        const id = window.google?.accounts?.id;
        if (cancelled || !container.current || !id) return;
        // The last initialize wins: every mounted button sends to its own latest handler
        id.initialize({
          client_id: clientId,
          ux_mode: 'popup',
          callback: (response: { credential?: string }) => {
            if (response?.credential) onCredentialRef.current(response.credential);
          },
        });
        const width = Math.min(400, Math.max(200, container.current.offsetWidth || 320));
        id.renderButton(container.current, {
          type: 'standard',
          theme: document.documentElement.classList.contains('dark') ? 'filled_black' : 'outline',
          size: 'large',
          shape: 'pill',
          text,
          locale: 'vi',
          width,
        });
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [clientId, text]);

  if (!clientId) return null;
  return (
    <div className="flex flex-col items-center gap-1">
      <div
        ref={container}
        className={`w-full flex justify-center min-h-11 ${disabled ? 'pointer-events-none opacity-60' : ''}`}
        aria-disabled={disabled || undefined}
        data-testid="google-button"
      />
      {loadFailed && (
        <p role="alert" className="text-xs text-danger">
          Không tải được nút Google. Kiểm tra kết nối rồi tải lại trang.
        </p>
      )}
    </div>
  );
};
