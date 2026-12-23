// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallView } from '@/hooks/use-call';
import type { CallInfo } from '@/types/call';

const { handlers, emitWithAck, captureFrame, sourceStop } = vi.hoisted(() => ({
  handlers: new Map<string, Set<(payload?: unknown) => void>>(),
  emitWithAck: vi.fn(),
  captureFrame: vi.fn(),
  sourceStop: vi.fn(),
}));
vi.mock('@/services/socket/socket.service', () => ({
  socketService: {
    on: (event: string, handler: (payload?: unknown) => void) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(handler);
    },
    off: (event: string, handler: (payload?: unknown) => void) => handlers.get(event)?.delete(handler),
    emitWithAck,
  },
}));
vi.mock('@/lib/call-emotion', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/call-emotion')>()),
  captureFrame,
  frameSource: () => ({ video: {} as HTMLVideoElement, stop: sourceStop }),
}));

import { useCallEmotion } from '@/hooks/use-call-emotion';
import { EMOTION_FRAME_INTERVAL_MS } from '@/lib/call-emotion';

const JPEG = new ArrayBuffer(8);
const HAPPY = { status: 'ok', label: 'happiness', confidence: 0.82 } as const;
const stream = (video = true) =>
  ({
    getVideoTracks: () => (video ? [{ readyState: 'live' }] : []),
    getAudioTracks: () => [{}],
    getTracks: () => [],
  }) as unknown as MediaStream;
const info = (id = 'call-1'): CallInfo => ({
  id,
  conversationId: 'c1',
  callerId: 'me',
  calleeId: 'bob',
  media: 'video',
  state: 'active',
  createdAt: '2026-12-23T00:00:00.000Z',
});
const view = (over: Partial<CallView> = {}): CallView => ({
  phase: 'connected',
  call: info(),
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
  localStream: stream(),
  remoteStream: stream(),
  devices: { mics: [], cameras: [], speakers: [] },
  micId: null,
  cameraId: null,
  cameraFacing: null,
  ...over,
});

const emit = (event: string, payload?: unknown) =>
  act(() => handlers.get(event)?.forEach((h) => h(payload)));
const frames = () => emitWithAck.mock.calls.filter(([e]) => e === 'call:frame');
const emotionSignals = () =>
  emitWithAck.mock.calls
    .filter(([e, p]) => e === 'call:signal' && (p as { data: { type: string } }).data.type === 'emotion')
    .map(([, p]) => p);
// One frame interval plus the promises after it
const tick = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(EMOTION_FRAME_INTERVAL_MS);
  });

type Props = { v: CallView | null; consent: boolean | null };
const setConsent = vi.fn(() => Promise.resolve());
const render = (initial: Props) =>
  renderHook(({ v, consent }: Props) => useCallEmotion({ view: v, consent, setConsent }), { initialProps: initial });

beforeEach(() => {
  vi.useFakeTimers();
  handlers.clear();
  emitWithAck.mockReset();
  emitWithAck.mockImplementation((event: string) =>
    Promise.resolve(event === 'call:frame' ? { ok: true, data: HAPPY } : { ok: true })
  );
  captureFrame.mockReset();
  captureFrame.mockResolvedValue(JPEG);
  sourceStop.mockReset();
  setConsent.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useCallEmotion', () => {
  it('connected video call with consent: one frame every interval, the result is mine', async () => {
    const { result } = render({ v: view(), consent: true });
    expect(frames()).toHaveLength(0);
    await tick();
    expect(frames()).toEqual([['call:frame', { callId: 'call-1', image: JPEG }]]);
    expect(result.current.mine).toEqual(HAPPY);
    await tick();
    expect(frames()).toHaveLength(2);
  });

  it('no frames without consent, before connected, with the camera off, in an audio call', async () => {
    for (const props of [
      { v: view(), consent: null },
      { v: view(), consent: false },
      { v: view({ phase: 'connecting' }), consent: true },
      { v: view({ cameraOff: true }), consent: true },
      { v: view({ localStream: stream(false) }), consent: true },
      { v: view({ media: 'audio' }), consent: true },
    ]) {
      const { unmount } = render(props);
      await tick();
      unmount();
    }
    expect(frames()).toHaveLength(0);
  });

  it('asks for consent once in a connected video call when never asked', () => {
    const { result, rerender } = render({ v: view(), consent: null });
    expect(result.current.askConsent).toBe(true);
    act(() => result.current.answerConsent(true));
    expect(setConsent).toHaveBeenCalledWith(true);
    rerender({ v: view(), consent: true });
    expect(result.current.askConsent).toBe(false);
    rerender({ v: view({ phase: 'connecting' }), consent: null });
    expect(result.current.askConsent).toBe(false);
  });

  it('a frame still waiting for its ack: the next tick sends nothing', async () => {
    let release!: (v: unknown) => void;
    emitWithAck.mockImplementation((event: string) =>
      event === 'call:frame' ? new Promise((r) => (release = r)) : Promise.resolve({ ok: true })
    );
    render({ v: view(), consent: true });
    await tick();
    await tick();
    expect(frames()).toHaveLength(1);
    await act(async () => release({ ok: true, data: HAPPY }));
    await tick();
    expect(frames()).toHaveLength(2);
  });

  it('😊 off for this call: frames stop, my result is hidden, the other side is told', async () => {
    const { result } = render({ v: view(), consent: true });
    await tick();
    expect(emotionSignals()).toEqual([{ callId: 'call-1', data: { type: 'emotion', off: false } }]);
    act(() => result.current.toggle());
    expect(result.current.on).toBe(false);
    expect(result.current.mine).toBeNull();
    expect(sourceStop).toHaveBeenCalled();
    expect(emotionSignals().at(-1)).toEqual({ callId: 'call-1', data: { type: 'emotion', off: true } });
    await tick();
    expect(frames()).toHaveLength(1);
  });

  it('😊 after refusing: agreeing again (saved), frames start', async () => {
    const { result, rerender } = render({ v: view(), consent: false });
    act(() => result.current.toggle());
    expect(setConsent).toHaveBeenCalledWith(true);
    rerender({ v: view(), consent: true });
    await tick();
    expect(frames()).toHaveLength(1);
  });

  it('the other party: call:emotion of this call shown, their off signal hides it', () => {
    const { result } = render({ v: view(), consent: true });
    emit('call:emotion', { callId: 'other', userId: 'bob', ...HAPPY });
    expect(result.current.peer).toBeNull();
    emit('call:emotion', { callId: 'call-1', userId: 'bob', ...HAPPY });
    expect(result.current.peer).toEqual(HAPPY);
    emit('call:signal', { callId: 'call-1', data: { type: 'emotion', off: true } });
    expect(result.current.peer).toBeNull();
    expect(result.current.peerOff).toBe(true);
    emit('call:signal', { callId: 'call-1', data: { type: 'state', micMuted: true } });
    expect(result.current.peerOff).toBe(true);
    emit('call:signal', { callId: 'call-1', data: { type: 'emotion', off: false } });
    expect(result.current.peerOff).toBe(false);
  });

  it('tells a party that joins from a new socket again', () => {
    render({ v: view(), consent: false });
    const before = emotionSignals().length;
    emit('call:peer-joined', { callId: 'call-1' });
    expect(emotionSignals()).toHaveLength(before + 1);
    expect(emotionSignals().at(-1)).toEqual({ callId: 'call-1', data: { type: 'emotion', off: true } });
  });

  it('server not configured: shown, no more frames in this call; busy is skipped silently', async () => {
    emitWithAck.mockImplementation((event: string) =>
      Promise.resolve(
        event === 'call:frame' ? { ok: false, error: { code: 'EMOTION_BUSY', message: '' } } : { ok: true }
      )
    );
    const { result } = render({ v: view(), consent: true });
    await tick();
    expect(result.current.problem).toBeNull();

    emitWithAck.mockImplementation((event: string) =>
      Promise.resolve(
        event === 'call:frame' ? { ok: false, error: { code: 'EMOTION_DISABLED', message: '' } } : { ok: true }
      )
    );
    await tick();
    expect(result.current.problem).toMatch(/chưa được bật/);
    await tick();
    expect(frames()).toHaveLength(2);
  });

  it('a new call starts fresh', async () => {
    const { result, rerender } = render({ v: view(), consent: true });
    await tick();
    emit('call:signal', { callId: 'call-1', data: { type: 'emotion', off: true } });
    act(() => result.current.toggle());
    rerender({ v: view({ call: info('call-2') }), consent: true });
    expect(result.current.on).toBe(true);
    expect(result.current.peerOff).toBe(false);
    await tick();
    expect(frames().at(-1)).toEqual(['call:frame', { callId: 'call-2', image: JPEG }]);
  });
});
