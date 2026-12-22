'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import type { CallDevice, CallDevices } from '@/lib/call-devices';

interface CallDevicePanelProps {
  devices: CallDevices;
  micId: string | null;
  cameraId: string | null;
  speakerId: string | null;
  // Video calls with a camera track only
  showCamera: boolean;
  // Each rejects with an Error whose message is shown in the panel
  onMic: (deviceId: string) => Promise<void>;
  onCamera: (deviceId: string) => Promise<void>;
  onSpeaker: (deviceId: string) => Promise<void>;
  onClose: () => void;
}

type Field = 'mic' | 'camera' | 'speaker';

/**
 * "Thiết bị" in the call screen: microphone, camera (video calls) and speaker (only where the
 * browser can choose one). A pick is applied at once; while it opens the selects wait, and a
 * failure keeps the device in use and shows why. Closes on Escape or a click outside.
 */
export const CallDevicePanel: React.FC<CallDevicePanelProps> = ({
  devices,
  micId,
  cameraId,
  speakerId,
  showCamera,
  onMic,
  onCamera,
  onSpeaker,
  onClose,
}) => {
  const [busy, setBusy] = useState<Field | null>(null);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      // The ⚙ button toggles the panel itself
      const target = e.target as Element;
      if (!boxRef.current?.contains(target) && !target.closest?.('[data-device-toggle]')) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const apply = async (field: Field, deviceId: string, run: (id: string) => Promise<void>) => {
    setBusy(field);
    setError(null);
    try {
      await run(deviceId);
    } catch (err: unknown) {
      setError(err instanceof Error && err.message ? err.message : 'Không đổi được thiết bị');
    } finally {
      setBusy(null);
    }
  };

  const select = (
    field: Field,
    label: string,
    list: CallDevice[],
    value: string | null,
    run: (id: string) => Promise<void>
  ) => (
    <label className="block">
      <span className="flex items-center gap-1.5 text-[11px] font-semibold text-white/70">
        {label}
        {busy === field && <Loader2 className="w-3 h-3 animate-spin" aria-label="Đang đổi" />}
      </span>
      <select
        value={value && list.some((d) => d.deviceId === value) ? value : ''}
        disabled={busy !== null || list.length === 0}
        onChange={(e) => e.target.value && void apply(field, e.target.value, run)}
        className="mt-1 w-full rounded-lg bg-white/10 px-2 py-2 text-sm text-white outline-none focus-visible:ring-2 focus-visible:ring-white/60 disabled:opacity-50 [&>option]:text-black"
      >
        {(!value || !list.some((d) => d.deviceId === value)) && (
          <option value="">{list.length === 0 ? `Không có ${label.toLowerCase()}` : 'Mặc định'}</option>
        )}
        {list.map((d) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-label="Thiết bị"
      className="absolute bottom-full left-1/2 -translate-x-1/2 mb-4 w-[min(20rem,calc(100vw-2rem))] rounded-2xl bg-[#1b1d36]/95 p-4 text-left text-white shadow-xl ring-1 ring-white/15 space-y-3"
    >
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold">Thiết bị</h3>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-lg text-white/70 hover:text-white hover:bg-white/10"
          aria-label="Đóng thiết bị"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      {select('mic', 'Micro', devices.mics, micId, onMic)}
      {showCamera && select('camera', 'Camera', devices.cameras, cameraId, onCamera)}
      {devices.speakers.length > 0 && select('speaker', 'Loa', devices.speakers, speakerId, onSpeaker)}
      {error && (
        <p role="alert" className="text-xs text-amber-300">
          {error}
        </p>
      )}
    </div>
  );
};
