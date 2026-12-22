// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallInfo, CallMedia } from '@/types/call';
import { DEFAULT_SETTINGS } from '@/types/settings';

const { handlers, emitWithAck, api, peers } = vi.hoisted(() => ({
  handlers: new Map<string, (payload?: unknown) => void>(),
  emitWithAck: vi.fn(),
  api: { start: vi.fn(), accept: vi.fn(), decline: vi.fn(), end: vi.fn(), getActive: vi.fn() },
  peers: [] as { replaceTrack: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[],
}));
vi.mock('@/services/socket/socket.service', () => ({
  socketService: {
    on: (event: string, handler: (payload?: unknown) => void) => handlers.set(event, handler),
    off: (event: string) => handlers.delete(event),
    emitWithAck,
  },
}));
vi.mock('@/services/api/call.service', () => ({ callService: api }));
vi.mock('@/lib/call-tones', () => ({ startCallTone: () => () => undefined }));
vi.mock('@/lib/call-peer', () => ({
  CallPeer: class {
    offer = vi.fn(() => Promise.resolve());
    handle = vi.fn(() => Promise.resolve());
    close = vi.fn();
    replaceTrack = vi.fn(() => Promise.resolve());
    constructor() {
      peers.push(this as unknown as (typeof peers)[number]);
    }
  },
}));

import { useCall } from '@/hooks/use-call';

// ── fake media ──────────────────────────────────────────────────────────────────────────────
interface FakeTrack {
  kind: 'audio' | 'video';
  enabled: boolean;
  stopped: boolean;
  settings: { deviceId: string; facingMode?: string };
  stop: () => void;
  getSettings: () => { deviceId: string; facingMode?: string };
  addEventListener: (type: string, fn: () => void) => void;
  fire: (type: string) => void;
}
const fakeTrack = (kind: 'audio' | 'video', deviceId: string, facingMode?: string): FakeTrack => {
  const listeners: Record<string, (() => void)[]> = {};
  const t: FakeTrack = {
    kind,
    enabled: true,
    stopped: false,
    settings: { deviceId, ...(facingMode ? { facingMode } : {}) },
    stop: () => (t.stopped = true),
    getSettings: () => t.settings,
    addEventListener: (type, fn) => (listeners[type] ??= []).push(fn),
    fire: (type) => listeners[type]?.forEach((fn) => fn()),
  };
  return t;
};
class FakeStream {
  tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = []) {
    this.tracks = [...tracks];
  }
  getTracks = () => [...this.tracks];
  getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
  getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
  addTrack = (t: FakeTrack) => void this.tracks.push(t);
  removeTrack = (t: FakeTrack) => void (this.tracks = this.tracks.filter((x) => x !== t));
}

type Exact<T> = { exact: T } | T | undefined;
const exact = <T>(v: Exact<T>): T | undefined => (v && typeof v === 'object' && 'exact' in v ? v.exact : (v as T));
const CAMERAS: Record<string, string> = { 'cam-front': 'user', 'cam-back': 'environment' };
const BY_FACING: Record<string, string> = { user: 'cam-front', environment: 'cam-back' };

let opened: FakeTrack[];
let failNext: { kind: 'audio' | 'video'; name: string }[];
let getUserMedia: ReturnType<typeof vi.fn>;
let deviceListeners: (() => void)[];
let deviceList: { kind: string; deviceId: string; label: string }[];

const media = (constraints: { audio?: MediaTrackConstraints | boolean; video?: MediaTrackConstraints | boolean }) => {
  const tracks: FakeTrack[] = [];
  for (const kind of ['audio', 'video'] as const) {
    const c = constraints[kind];
    if (!c) continue;
    const fail = failNext.findIndex((f) => f.kind === kind);
    if (fail >= 0) {
      const { name } = failNext.splice(fail, 1)[0];
      return Promise.reject(Object.assign(new Error(name), { name }));
    }
    const opts = typeof c === 'object' ? c : {};
    if (kind === 'audio') {
      tracks.push(fakeTrack('audio', exact(opts.deviceId as Exact<string>) ?? 'mic-default'));
    } else {
      const facing = exact(opts.facingMode as Exact<string>);
      const id = exact(opts.deviceId as Exact<string>) ?? BY_FACING[facing ?? 'user'];
      tracks.push(fakeTrack('video', id, CAMERAS[id]));
    }
  }
  opened.push(...tracks);
  return Promise.resolve(new FakeStream(tracks));
};

const call = (media: CallMedia): CallInfo => ({
  id: 'call-1',
  conversationId: 'c1',
  callerId: 'me',
  calleeId: 'bob',
  media,
  state: 'ringing',
  createdAt: '2026-12-23T00:00:00.000Z',
});

const start = async (m: CallMedia) => {
  api.start.mockResolvedValue({ call: call(m), iceServers: [] });
  const hook = renderHook(() =>
    useCall({ enabled: true, currentUserId: 'me', settings: DEFAULT_SETTINGS, mutedConversationIds: new Set() })
  );
  await act(() => hook.result.current.startCall('c1', { _id: 'bob', username: 'bob' }, m));
  await waitFor(() => expect(hook.result.current.view?.devices.mics.length).toBeGreaterThan(0));
  return hook;
};
const signals = () => emitWithAck.mock.calls.filter(([e]) => e === 'call:signal').map(([, p]) => p.data);

beforeEach(() => {
  vi.clearAllMocks();
  handlers.clear();
  peers.length = 0;
  opened = [];
  failNext = [];
  deviceListeners = [];
  deviceList = [
    { kind: 'audioinput', deviceId: 'default', label: 'Mặc định - Micro máy' },
    { kind: 'audioinput', deviceId: 'mic-default', label: 'Micro máy' },
    { kind: 'audioinput', deviceId: 'mic-usb', label: 'Tai nghe USB' },
    { kind: 'videoinput', deviceId: 'cam-front', label: 'Camera trước' },
    { kind: 'videoinput', deviceId: 'cam-back', label: 'Camera sau' },
  ];
  getUserMedia = vi.fn(media);
  Object.defineProperty(navigator, 'mediaDevices', {
    value: {
      getUserMedia,
      enumerateDevices: vi.fn(async () => deviceList),
      addEventListener: (_: string, fn: () => void) => deviceListeners.push(fn),
      removeEventListener: (_: string, fn: () => void) => (deviceListeners = deviceListeners.filter((f) => f !== fn)),
    },
    configurable: true,
  });
  vi.stubGlobal('MediaStream', FakeStream);
  api.getActive.mockResolvedValue({ call: null });
  api.end.mockResolvedValue(undefined);
  emitWithAck.mockResolvedValue({ ok: true, data: { role: 'caller', state: 'ringing', peerJoined: false } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useCall: devices', () => {
  it('lists the devices once the call is set up, without Chrome\'s "default" entry', async () => {
    const { result } = await start('video');
    expect(result.current.view).toMatchObject({
      devices: {
        mics: [
          { deviceId: 'mic-default', label: 'Micro máy' },
          { deviceId: 'mic-usb', label: 'Tai nghe USB' },
        ],
        cameras: [
          { deviceId: 'cam-front', label: 'Camera trước' },
          { deviceId: 'cam-back', label: 'Camera sau' },
        ],
      },
      micId: 'mic-default',
      cameraId: 'cam-front',
      cameraFacing: 'user',
    });
  });

  it('another microphone: sent in place of the old one, which is closed; mute carries over', async () => {
    const { result } = await start('audio');
    act(() => result.current.toggleMic());
    const old = opened[0];
    await act(() => result.current.switchMic('mic-usb'));

    const fresh = opened[1];
    expect(getUserMedia).toHaveBeenLastCalledWith(
      expect.objectContaining({ audio: expect.objectContaining({ deviceId: { exact: 'mic-usb' }, echoCancellation: true }) })
    );
    expect(peers[0].replaceTrack).toHaveBeenCalledWith(fresh);
    expect(old.stopped).toBe(true);
    expect(fresh.enabled).toBe(false);
    expect(result.current.view?.micId).toBe('mic-usb');
    expect(result.current.view?.localStream?.getAudioTracks()).toEqual([fresh]);
  });

  it('a microphone that cannot be opened: rejects with the reason, the old one stays', async () => {
    const { result } = await start('audio');
    const old = opened[0];
    failNext.push({ kind: 'audio', name: 'NotReadableError' });
    await act(() => expect(result.current.switchMic('mic-usb')).rejects.toThrow('Micro đang được ứng dụng khác dùng'));
    expect(old.stopped).toBe(false);
    expect(peers[0].replaceTrack).not.toHaveBeenCalled();
    expect(result.current.view?.micId).toBe('mic-default');
  });

  it('"Đổi camera" asks for the other facing and stops mirroring the back camera; camera off carries over', async () => {
    const { result } = await start('video');
    act(() => result.current.toggleCamera());
    await act(() => result.current.flipCamera());
    expect(getUserMedia).toHaveBeenLastCalledWith(
      expect.objectContaining({ video: expect.objectContaining({ facingMode: { exact: 'environment' } }) })
    );
    const back = opened[opened.length - 1];
    expect(peers[0].replaceTrack).toHaveBeenCalledWith(back);
    expect(back.enabled).toBe(false);
    expect(result.current.view).toMatchObject({ cameraId: 'cam-back', cameraFacing: 'environment' });

    await act(() => result.current.flipCamera());
    expect(result.current.view).toMatchObject({ cameraId: 'cam-front', cameraFacing: 'user' });
  });

  it('"Đổi camera" on a computer whose camera reports a facing: no camera faces the other way, so the next one is used', async () => {
    const { result } = await start('video');
    failNext.push({ kind: 'video', name: 'OverconstrainedError' });
    await act(() => result.current.flipCamera());
    expect(getUserMedia).toHaveBeenLastCalledWith(
      expect.objectContaining({ video: expect.objectContaining({ deviceId: { exact: 'cam-back' } }) })
    );
    expect(result.current.view).toMatchObject({ cameraId: 'cam-back', notice: null });
  });

  it('"Đổi camera" refused for another reason: not tried with the next camera', async () => {
    const { result } = await start('video');
    failNext.push({ kind: 'video', name: 'NotAllowedError' });
    await act(() => expect(result.current.flipCamera()).rejects.toThrow('Bạn chưa cho phép dùng camera'));
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(result.current.view?.cameraId).toBe('cam-front');
  });

  it('a phone that opens one camera at a time: the current one is closed and the other tried again', async () => {
    const { result } = await start('video');
    const front = opened[1];
    failNext.push({ kind: 'video', name: 'NotReadableError' });
    await act(() => result.current.flipCamera());
    expect(front.stopped).toBe(true);
    expect(result.current.view?.cameraId).toBe('cam-back');
  });

  it('...and if the other one fails too, the previous camera is opened again', async () => {
    const { result } = await start('video');
    failNext.push({ kind: 'video', name: 'NotReadableError' }, { kind: 'video', name: 'NotReadableError' });
    await act(() => expect(result.current.flipCamera()).rejects.toThrow('Camera đang được ứng dụng khác dùng'));
    expect(getUserMedia).toHaveBeenLastCalledWith(
      expect.objectContaining({ video: expect.objectContaining({ deviceId: { exact: 'cam-front' } }) })
    );
    expect(result.current.view).toMatchObject({ cameraId: 'cam-front', cameraOff: false });
  });

  it('two quick picks are opened one after the other', async () => {
    const { result } = await start('audio');
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.switchMic('mic-usb');
      second = result.current.switchMic('mic-default');
    });
    await act(() => Promise.all([first, second]).then(() => undefined));
    expect(opened.filter((t) => !t.stopped).map((t) => t.settings.deviceId)).toEqual(['mic-default']);
    expect(result.current.view?.micId).toBe('mic-default');
  });

  it('an unplugged microphone: the default one takes over, with a note', async () => {
    const { result } = await start('audio');
    await act(() => result.current.switchMic('mic-usb'));
    const usb = opened[1];
    await act(async () => usb.fire('ended'));
    await waitFor(() => expect(result.current.view?.micId).toBe('mic-default'));
    expect(result.current.view?.notice).toBe('Micro đã bị ngắt, đã chuyển sang micro mặc định');
  });

  it('an unplugged camera with no other: camera off, and the other side is told', async () => {
    const { result } = await start('video');
    failNext.push({ kind: 'video', name: 'NotFoundError' });
    await act(async () => opened[1].fire('ended'));
    await waitFor(() => expect(result.current.view?.cameraOff).toBe(true));
    expect(result.current.view?.notice).toBe('Camera đã bị ngắt');
    expect(signals()).toContainEqual({ type: 'state', micMuted: false, cameraOff: true });
  });

  it('a device plugged in shows up in the list', async () => {
    const { result } = await start('audio');
    deviceList = [...deviceList, { kind: 'audioinput', deviceId: 'mic-bt', label: 'Tai nghe Bluetooth' }];
    await act(async () => deviceListeners.forEach((fn) => fn()));
    await waitFor(() => expect(result.current.view?.devices.mics.map((d) => d.deviceId)).toContain('mic-bt'));
  });

  it('after the call nothing is switched', async () => {
    const { result } = await start('audio');
    act(() => result.current.hangUp());
    await act(() => result.current.switchMic('mic-usb'));
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });
});
