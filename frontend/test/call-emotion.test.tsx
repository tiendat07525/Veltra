// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallScreen } from '@/components/call/CallScreen';
import type { CallView } from '@/hooks/use-call';
import type { CallEmotionState } from '@/hooks/use-call-emotion';
import { EMOTION_TEXT, emotionErrorText, emotionText } from '@/lib/call-emotion';
import { DEFAULT_SETTINGS, UserSettings } from '@/types/settings';
import { EMOTION_LABELS } from '@/types/call';

vi.mock('@/lib/call-tones', () => ({ previewRingtone: vi.fn() }));
vi.mock('@/services/api/auth.service', () => ({ authService: {} }));

import { SettingsView } from '@/components/common/SettingsView';

const HAPPY = { status: 'ok', label: 'happiness', confidence: 0.82 } as const;

describe('emotion texts', () => {
  it('every model label has a Vietnamese text; uncertain / no face have their own', () => {
    expect(Object.keys(EMOTION_TEXT).sort()).toEqual([...EMOTION_LABELS].sort());
    expect(emotionText(HAPPY)).toBe('😄 Vui');
    expect(emotionText(HAPPY, true)).toBe('😄 Vui · 82%');
    expect(emotionText({ status: 'uncertain', label: 'fear', confidence: 0.41 }, true)).toBe('Không rõ');
    expect(emotionText({ status: 'no_face', label: null, confidence: null })).toBe('Không thấy khuôn mặt');
  });

  it('only a server that is off or down is worth a message', () => {
    expect(emotionErrorText('EMOTION_DISABLED')).toMatch(/chưa được bật/);
    expect(emotionErrorText('EMOTION_UNAVAILABLE')).toMatch(/tạm thời/);
    for (const code of ['EMOTION_BUSY', 'RATE_LIMITED', 'NOT_ACTIVE', 'NOT_JOINED', 'EMOTION_OFF']) {
      expect(emotionErrorText(code)).toBeNull();
    }
  });
});

const fakeStream = (video: boolean) =>
  ({ getTracks: () => [], getAudioTracks: () => [{}], getVideoTracks: () => (video ? [{}] : []) }) as unknown as MediaStream;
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
const emotion = (over: Partial<CallEmotionState> = {}): CallEmotionState => ({
  askConsent: false,
  consent: true,
  on: true,
  mine: null,
  peer: null,
  peerOff: false,
  problem: null,
  answerConsent: vi.fn(),
  toggle: vi.fn(),
  ...over,
});
const noop = vi.fn();
const show = (v: CallView, e?: CallEmotionState) =>
  render(
    <CallScreen
      view={v}
      onAccept={noop}
      onDecline={noop}
      onHangUp={noop}
      onResume={noop}
      onToggleMic={noop}
      onToggleCamera={noop}
      emotion={e}
    />
  );

describe('CallScreen: emotion', () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, set() {}, get: () => null });
  });
  afterEach(cleanup);

  it('mine on my tile with the percentage, theirs under their name; 😊 turns it off', () => {
    const e = emotion({ mine: HAPPY, peer: { status: 'ok', label: 'surprise', confidence: 0.7 } });
    show(view(), e);
    expect(screen.getByText('Bạn: 😄 Vui · 82%')).toBeTruthy();
    expect(screen.getByText('Bình: 😮 Ngạc nhiên')).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Tắt phân tích cảm xúc' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);
    expect(e.toggle).toHaveBeenCalled();
  });

  it('off here: the button turns it on; the other party off: a note instead of a label', () => {
    show(view(), emotion({ on: false, peerOff: true, mine: HAPPY }));
    expect(screen.getByRole('button', { name: 'Bật phân tích cảm xúc' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText(/Bạn:/)).toBeNull();
    expect(screen.getByText('Bình đã tắt phân tích cảm xúc')).toBeTruthy();
  });

  it('never asked: the consent question, each answer passed on', () => {
    const e = emotion({ askConsent: true, consent: null, on: false });
    show(view(), e);
    expect(screen.getByRole('alertdialog', { name: 'Bật phân tích cảm xúc?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Không' }));
    expect(e.answerConsent).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý' }));
    expect(e.answerConsent).toHaveBeenLastCalledWith(true);
  });

  it('a server problem is shown', () => {
    show(view(), emotion({ problem: 'Phân tích cảm xúc tạm thời không dùng được' }));
    expect(screen.getByText('Phân tích cảm xúc tạm thời không dùng được')).toBeTruthy();
  });

  it('nothing before the call is connected, in a voice call, or without the emotion prop', () => {
    show(view({ phase: 'connecting' }), emotion({ askConsent: true, mine: HAPPY }));
    expect(screen.queryByRole('button', { name: /phân tích cảm xúc/ })).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    cleanup();
    show(view({ media: 'audio' }), emotion({ mine: HAPPY }));
    expect(screen.queryByRole('button', { name: /phân tích cảm xúc/ })).toBeNull();
    cleanup();
    show(view());
    expect(screen.queryByRole('button', { name: /phân tích cảm xúc/ })).toBeNull();
  });
});

describe('Settings: emotion analysis', () => {
  afterEach(cleanup);
  const renderSettings = (settings: UserSettings, update = vi.fn().mockResolvedValue(undefined)) => {
    render(
      <SettingsView
        theme="system"
        onThemeChange={vi.fn()}
        settingsHook={{ settings, loaded: true, update, setMuted: vi.fn() }}
        browserPermission="granted"
        onRequestBrowserPermission={vi.fn()}
        onLogout={vi.fn()}
        currentUser={null}
        onProfileChanged={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('tab', { name: /Trò chuyện/ }));
    return { update, box: screen.getByRole('checkbox', { name: /Phân tích cảm xúc/ }) as HTMLInputElement };
  };

  it('never asked and refused show off; switching saves the consent', () => {
    const { update, box } = renderSettings(DEFAULT_SETTINGS);
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(update).toHaveBeenCalledWith({ call: { emotion: true } });
  });

  it('agreed shows on; switching off saves false', () => {
    const { update, box } = renderSettings({ ...DEFAULT_SETTINGS, call: { emotion: true } });
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(update).toHaveBeenCalledWith({ call: { emotion: false } });
  });
});
