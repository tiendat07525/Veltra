'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Pin, X } from 'lucide-react';
import { PinnedMessage } from '@/types/conversation';
import { InlineError } from '@/components/ui/InlineError';

interface PinBarProps {
  // Oldest pin first (server order)
  pins: PinnedMessage[];
  nameOf: (userId: string) => string;
  onJump: (pin: PinnedMessage) => void;
  // Rejects with an Error shown under the bar
  onUnpin: (messageId: string) => Promise<void>;
}

/**
 * Under the chat header while the conversation has pinned messages: the newest pin (click = jump to
 * it), "N tin đã ghim" opens the whole list (jump / "Bỏ ghim" each). Text only, never HTML.
 */
export const PinBar: React.FC<PinBarProps> = ({ pins, nameOf, onJump, onUnpin }) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  // The list closes on a click outside it or Escape
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (pins.length === 0) return null;
  const newest = pins[pins.length - 1];

  const unpin = async (messageId: string) => {
    setBusy(messageId);
    setError(null);
    try {
      await onUnpin(messageId);
    } catch (err: unknown) {
      setError(err instanceof Error && err.message ? err.message : 'Không thể bỏ ghim');
    } finally {
      setBusy(null);
    }
  };

  const jump = (pin: PinnedMessage) => {
    setOpen(false);
    onJump(pin);
  };

  return (
    <div ref={boxRef} className="relative shrink-0 border-b border-line bg-surface">
      <div className="flex items-center gap-2 px-3 sm:px-4 py-1.5">
        <Pin className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
        <button
          type="button"
          onClick={() => jump(newest)}
          className="min-w-0 flex-1 text-left rounded-lg px-1 py-0.5 hover:bg-surface-2 transition-colors"
          aria-label={`Tin đã ghim của ${nameOf(newest.senderId)}: ${newest.preview}`}
        >
          <span className="block text-[11px] font-semibold text-accent">Tin nhắn đã ghim</span>
          <span className="block text-xs text-fg truncate">
            {nameOf(newest.senderId)}: {newest.preview}
          </span>
        </button>
        {pins.length > 1 && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="shrink-0 flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-fg-muted hover:text-fg hover:bg-surface-2 transition-colors"
          >
            {pins.length} tin đã ghim
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          onClick={() => void unpin(newest.messageId)}
          disabled={busy !== null}
          className="shrink-0 p-1.5 rounded-lg text-fg-muted hover:text-danger hover:bg-danger-soft transition-colors disabled:opacity-50"
          title="Bỏ ghim"
          aria-label="Bỏ ghim tin nhắn này"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <InlineError message={error} onDismiss={() => setError(null)} className="mx-3 mb-1.5" />

      {open && (
        <ul
          aria-label="Tin nhắn đã ghim"
          className="absolute inset-x-2 top-full mt-1 z-30 max-h-72 overflow-y-auto rounded-xl border border-line bg-surface shadow-lg py-1"
        >
          {[...pins].reverse().map((pin) => (
            <li key={pin.messageId} className="flex items-center gap-2 px-2">
              <button
                type="button"
                onClick={() => jump(pin)}
                className="min-w-0 flex-1 text-left rounded-lg px-2 py-1.5 hover:bg-surface-2 transition-colors"
              >
                <span className="block text-[11px] font-semibold text-fg-muted truncate">{nameOf(pin.senderId)}</span>
                <span className="block text-xs text-fg truncate">{pin.preview}</span>
              </button>
              <button
                type="button"
                onClick={() => void unpin(pin.messageId)}
                disabled={busy !== null}
                className="shrink-0 px-2 py-1 rounded-lg text-[11px] font-semibold text-fg-muted hover:text-danger hover:bg-danger-soft transition-colors disabled:opacity-50"
              >
                Bỏ ghim
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
