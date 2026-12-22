// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallScreen } from '@/components/call/CallScreen';
import type { CallView } from '@/hooks/use-call';

const fakeStream = (video: boolean) =>
  ({
    getTracks: () => [],
    getAudioTracks: () => [{}],
    getVideoTracks: () => (video ? [{}] : []),
  }) as unknown as MediaStream;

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
  devices: { mics: [], cameras: [], speakers: [] },
  micId: null,
  cameraId: null,
  cameraFacing: null,
  ...over,
});

const handlers = {
  onAccept: vi.fn(),
  onDecline: vi.fn(),
  onHangUp: vi.fn(),
  onResume: vi.fn(),
  onToggleMic: vi.fn(),
  onToggleCamera: vi.fn(),
};
const show = (v: CallView) => render(React.createElement(CallScreen, { view: v, ...handlers }));
const videos = () => document.querySelectorAll('video');

beforeEach(() => {
  vi.clearAllMocks();
  // happy-dom has no media playback and only takes its own MediaStream
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, set() {}, get: () => null });
});
afterEach(cleanup);

describe('CallScreen: video', () => {
  it('in call: the other side fills the screen, mine is a mirrored tile; camera button toggles', () => {
    show(view());
    expect(videos()).toHaveLength(2);
    expect(videos()[1].className).toContain('-scale-x-100');
    fireEvent.click(screen.getByRole('button', { name: 'Tắt camera' }));
    expect(handlers.onToggleCamera).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Kết thúc cuộc gọi' })).toBeTruthy();
  });

  it('the other camera off: avatar and a note instead of the picture', () => {
    show(view({ remoteCameraOff: true }));
    expect(videos()).toHaveLength(1);
    expect(screen.getByText('Bình đã tắt camera')).toBeTruthy();
  });

  it('my camera off: no tile picture, button says turn on', () => {
    show(view({ cameraOff: true }));
    expect(videos()).toHaveLength(1);
    expect(screen.getByLabelText('Camera của bạn đang tắt')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Bật camera' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('ringing: my own camera fills the screen', () => {
    show(view({ phase: 'outgoing', remoteStream: null }));
    expect(videos()).toHaveLength(1);
    expect(screen.getByText('Đang đổ chuông…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hủy cuộc gọi' })).toBeTruthy();
  });

  it('no camera could be opened: the notice, camera button disabled', () => {
    show(view({ localStream: fakeStream(false), cameraOff: true, notice: 'Không mở được camera, cuộc gọi chỉ có tiếng' }));
    expect(screen.getByText('Không mở được camera, cuộc gọi chỉ có tiếng')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Bật camera' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('incoming video call: the voice layout with "Cuộc gọi video đến"', () => {
    show(view({ phase: 'incoming', localStream: null, remoteStream: null }));
    expect(videos()).toHaveLength(0);
    expect(screen.getByText('Cuộc gọi video đến')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Trả lời' }));
    expect(handlers.onAccept).toHaveBeenCalled();
  });

  it('voice call: no camera button, no video', () => {
    show(view({ media: 'audio', localStream: fakeStream(false), remoteStream: fakeStream(false) }));
    expect(videos()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /camera/ })).toBeNull();
  });
});
