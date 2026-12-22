// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallScreen } from '@/components/call/CallScreen';
import type { CallView } from '@/hooks/use-call';
import { deviceErrorText, listCallDevices, nextCamera } from '@/lib/call-devices';

const fakeStream = (video: boolean) =>
  ({
    getTracks: () => [],
    getAudioTracks: () => [{}],
    getVideoTracks: () => (video ? [{}] : []),
  }) as unknown as MediaStream;

const DEVICES = {
  mics: [
    { deviceId: 'mic-1', label: 'Micro máy' },
    { deviceId: 'mic-2', label: 'Tai nghe USB' },
  ],
  cameras: [
    { deviceId: 'cam-front', label: 'Camera trước' },
    { deviceId: 'cam-back', label: 'Camera sau' },
  ],
  speakers: [
    { deviceId: 'spk-1', label: 'Loa máy' },
    { deviceId: 'spk-2', label: 'Tai nghe' },
  ],
};

const view = (over: Partial<CallView> = {}): CallView => ({
  phase: 'connected',
  call: null,
  conversationId: 'c1',
  media: 'video',
  peer: { _id: 'bob', username: 'bob', displayName: 'Bình' },
  role: 'caller',
  micMuted: false,
  remoteMicMuted: false,
  cameraOff: false,
  remoteCameraOff: false,
  connectedAt: null,
  message: null,
  notice: null,
  localStream: fakeStream(true),
  remoteStream: fakeStream(true),
  devices: DEVICES,
  micId: 'mic-1',
  cameraId: 'cam-front',
  cameraFacing: 'user',
  ...over,
});

const handlers = () => ({
  onAccept: vi.fn(),
  onDecline: vi.fn(),
  onHangUp: vi.fn(),
  onResume: vi.fn(),
  onToggleMic: vi.fn(),
  onToggleCamera: vi.fn(),
  onSwitchMic: vi.fn(async () => undefined),
  onSwitchCamera: vi.fn(async () => undefined),
  onFlipCamera: vi.fn(async () => undefined),
});
let h: ReturnType<typeof handlers>;
const show = (v: CallView, extra: Partial<ReturnType<typeof handlers>> = {}) =>
  render(React.createElement(CallScreen, { view: v, ...h, ...extra }));
const openPanel = () => fireEvent.click(screen.getByRole('button', { name: 'Thiết bị' }));
const selectOf = (label: string) => screen.getByLabelText(label, { selector: 'select' }) as HTMLSelectElement;

let setSinkId: ReturnType<typeof vi.fn>;
beforeEach(() => {
  h = handlers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, set() {}, get: () => null });
  setSinkId = vi.fn(async () => undefined);
  Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', { configurable: true, writable: true, value: setSinkId });
});
afterEach(() => {
  cleanup();
  delete (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId;
});

describe('CallScreen: "Thiết bị"', () => {
  it('picks a microphone, a camera and a speaker', async () => {
    show(view());
    openPanel();
    expect(Array.from(selectOf('Micro').options).map((o) => o.text)).toEqual(['Micro máy', 'Tai nghe USB']);
    expect(selectOf('Micro').value).toBe('mic-1');

    await act(async () => fireEvent.change(selectOf('Micro'), { target: { value: 'mic-2' } }));
    expect(h.onSwitchMic).toHaveBeenCalledWith('mic-2');
    await act(async () => fireEvent.change(selectOf('Camera'), { target: { value: 'cam-back' } }));
    expect(h.onSwitchCamera).toHaveBeenCalledWith('cam-back');

    // Speaker: "Mặc định" until one is picked, then sound goes there
    expect(selectOf('Loa').value).toBe('');
    await act(async () => fireEvent.change(selectOf('Loa'), { target: { value: 'spk-2' } }));
    expect(setSinkId).toHaveBeenCalledWith('spk-2');
    expect(selectOf('Loa').value).toBe('spk-2');
  });

  it('a failed switch is shown in the panel', async () => {
    show(view(), { onSwitchMic: vi.fn(async () => Promise.reject(new Error('Micro đang được ứng dụng khác dùng'))) });
    openPanel();
    await act(async () => fireEvent.change(selectOf('Micro'), { target: { value: 'mic-2' } }));
    expect(screen.getByRole('alert').textContent).toBe('Micro đang được ứng dụng khác dùng');
  });

  it('a speaker that refuses: the pick is not kept', async () => {
    setSinkId.mockRejectedValueOnce(new Error('NotFoundError'));
    show(view());
    openPanel();
    await act(async () => fireEvent.change(selectOf('Loa'), { target: { value: 'spk-2' } }));
    expect(screen.getByRole('alert').textContent).toBe('Không chuyển được sang loa này');
    expect(selectOf('Loa').value).toBe('');
  });

  it('voice call: no camera; no speaker list where the browser cannot pick one', () => {
    show(view({ media: 'audio', localStream: fakeStream(false), devices: { ...DEVICES, speakers: [] } }));
    openPanel();
    expect(screen.queryByLabelText('Camera', { selector: 'select' })).toBeNull();
    expect(screen.queryByLabelText('Loa', { selector: 'select' })).toBeNull();
    expect(selectOf('Micro')).toBeTruthy();
  });

  it('only once my media is open: ringing out yes, incoming / preparing / ended no', () => {
    for (const phase of ['incoming', 'preparing', 'ended'] as const) {
      // Even with a stream open (a ringing call taken over here): nothing to pick before accepting
      show(view({ phase }));
      expect(screen.queryByRole('button', { name: 'Thiết bị' })).toBeNull();
      cleanup();
    }
    show(view({ phase: 'outgoing' }));
    expect(screen.getByRole('button', { name: 'Thiết bị' })).toBeTruthy();
  });

  it('closes on Escape and with ✕', () => {
    show(view());
    openPanel();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Thiết bị' })).toBeNull();
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng thiết bị' }));
    expect(screen.queryByRole('dialog', { name: 'Thiết bị' })).toBeNull();
  });
});

describe('CallScreen: "Đổi camera"', () => {
  it('shown with two cameras on a video call; a failure is shown', async () => {
    show(view(), { onFlipCamera: vi.fn(async () => Promise.reject(new Error('Camera đang được ứng dụng khác dùng'))) });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Đổi camera' })));
    expect(screen.getByText('Camera đang được ứng dụng khác dùng')).toBeTruthy();
  });

  it('hidden with one camera, without a camera track, and on voice calls', () => {
    show(view({ devices: { ...DEVICES, cameras: [DEVICES.cameras[0]] } }));
    expect(screen.queryByRole('button', { name: 'Đổi camera' })).toBeNull();
    cleanup();
    show(view({ localStream: fakeStream(false), cameraOff: true }));
    expect(screen.queryByRole('button', { name: 'Đổi camera' })).toBeNull();
    cleanup();
    show(view({ media: 'audio' }));
    expect(screen.queryByRole('button', { name: 'Đổi camera' })).toBeNull();
  });

  it('the back camera is not mirrored', () => {
    show(view({ cameraFacing: 'environment' }));
    const tiles = document.querySelectorAll('video');
    expect(tiles[tiles.length - 1].className).not.toContain('-scale-x-100');
  });

  it('a device note shows on voice calls too', () => {
    show(view({ media: 'audio', localStream: fakeStream(false), notice: 'Micro đã bị ngắt, đã chuyển sang micro mặc định' }));
    expect(screen.getByText('Micro đã bị ngắt, đã chuyển sang micro mặc định')).toBeTruthy();
  });
});

describe('lib/call-devices', () => {
  it('lists real devices once each, names unnamed ones, speakers only with setSinkId', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: async () => [
          { kind: 'audioinput', deviceId: 'default', label: 'Mặc định' },
          { kind: 'audioinput', deviceId: 'communications', label: 'Liên lạc' },
          { kind: 'audioinput', deviceId: 'm1', label: '' },
          { kind: 'audioinput', deviceId: 'm1', label: '' },
          { kind: 'audioinput', deviceId: 'm2', label: 'USB' },
          { kind: 'videoinput', deviceId: '', label: '' },
          { kind: 'audiooutput', deviceId: 's1', label: 'Loa' },
        ],
      },
    });
    await waitFor(async () =>
      expect(await listCallDevices()).toEqual({
        mics: [
          { deviceId: 'm1', label: 'Micro 1' },
          { deviceId: 'm2', label: 'USB' },
        ],
        cameras: [],
        speakers: [{ deviceId: 's1', label: 'Loa' }],
      })
    );
    delete (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId;
    expect((await listCallDevices()).speakers).toEqual([]);
  });

  it('nextCamera: the other facing on phones, else the next in the list', () => {
    const cams = DEVICES.cameras;
    expect(nextCamera(cams, 'cam-front', 'user')).toEqual({ facingMode: 'environment' });
    expect(nextCamera(cams, 'cam-back', 'environment')).toEqual({ facingMode: 'user' });
    expect(nextCamera(cams, 'cam-front', null)).toEqual({ deviceId: 'cam-back' });
    expect(nextCamera(cams, 'cam-back', null)).toEqual({ deviceId: 'cam-front' });
    expect(nextCamera(cams, null, null)).toEqual({ deviceId: 'cam-front' });
    expect(nextCamera([cams[0]], 'cam-front', 'user')).toBeNull();
  });

  it('deviceErrorText', () => {
    expect(deviceErrorText({ name: 'NotAllowedError' }, 'camera')).toBe('Bạn chưa cho phép dùng camera');
    expect(deviceErrorText({ name: 'OverconstrainedError' }, 'mic')).toBe('Không tìm thấy micro này');
    expect(deviceErrorText({ name: 'NotReadableError' }, 'mic')).toBe('Micro đang được ứng dụng khác dùng');
    expect(deviceErrorText(new Error('x'), 'camera')).toBe('Không mở được camera');
  });
});
