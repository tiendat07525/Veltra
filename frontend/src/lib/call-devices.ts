// Microphones, cameras and speakers for a call (message_logic.md §9). Device ids are per browser
// and per site, so nothing here is stored: every call starts with the default devices.

export interface CallDevice {
  deviceId: string;
  label: string;
}

export interface CallDevices {
  mics: CallDevice[];
  cameras: CallDevice[];
  // Empty when the browser cannot choose where sound plays (no setSinkId: Safari, iOS)
  speakers: CallDevice[];
}

export const NO_DEVICES: CallDevices = { mics: [], cameras: [], speakers: [] };

export type CameraFacing = 'user' | 'environment';

const KIND_LABEL: Record<'audioinput' | 'videoinput' | 'audiooutput', string> = {
  audioinput: 'Micro',
  videoinput: 'Camera',
  audiooutput: 'Loa',
};

// Whether sound can be sent to a chosen output (HTMLMediaElement.setSinkId)
export function canPickSpeaker(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
}

/**
 * The devices the browser lists. Labels are only known once the site may use the microphone
 * (always the case during a call); a device without one is named "Micro 2" etc. The `default` /
 * `communications` entries of Chrome repeat a real device and are left out.
 */
export async function listCallDevices(): Promise<CallDevices> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return NO_DEVICES;
  let all: MediaDeviceInfo[];
  try {
    all = await navigator.mediaDevices.enumerateDevices();
  } catch {
    return NO_DEVICES;
  }
  const pick = (kind: keyof typeof KIND_LABEL): CallDevice[] => {
    const seen = new Set<string>();
    const list: CallDevice[] = [];
    for (const d of all) {
      if (d.kind !== kind || !d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications') continue;
      if (seen.has(d.deviceId)) continue;
      seen.add(d.deviceId);
      list.push({ deviceId: d.deviceId, label: d.label || `${KIND_LABEL[kind]} ${list.length + 1}` });
    }
    return list;
  };
  return {
    mics: pick('audioinput'),
    cameras: pick('videoinput'),
    speakers: canPickSpeaker() ? pick('audiooutput') : [],
  };
}

// deviceId / facing of a live track (getSettings), null when unknown
export const trackDeviceId = (track: MediaStreamTrack | undefined): string | null =>
  track?.getSettings?.().deviceId || null;

export const trackFacing = (track: MediaStreamTrack | undefined): CameraFacing | null => {
  const facing = track?.getSettings?.().facingMode;
  return facing === 'user' || facing === 'environment' ? facing : null;
};

// The camera "Đổi camera" moves to: the other facing when the browser reports one (phones),
// otherwise the next camera in the list. null when there is no other camera.
export function nextCamera(
  cameras: CallDevice[],
  currentId: string | null,
  facing: CameraFacing | null
): { facingMode: CameraFacing } | { deviceId: string } | null {
  if (cameras.length < 2) return null;
  if (facing) return { facingMode: facing === 'user' ? 'environment' : 'user' };
  const at = cameras.findIndex((c) => c.deviceId === currentId);
  return { deviceId: cameras[(at + 1) % cameras.length].deviceId };
}

// Vietnamese text for a device that could not be opened
export function deviceErrorText(err: unknown, kind: 'mic' | 'camera'): string {
  const name = (err as { name?: string })?.name;
  const what = kind === 'mic' ? 'micro' : 'camera';
  if (name === 'NotAllowedError' || name === 'SecurityError') return `Bạn chưa cho phép dùng ${what}`;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return `Không tìm thấy ${what} này`;
  if (name === 'NotReadableError') return `${kind === 'mic' ? 'Micro' : 'Camera'} đang được ứng dụng khác dùng`;
  return `Không mở được ${what}`;
}
