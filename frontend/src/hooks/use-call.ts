'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { socketService } from '@/services/socket/socket.service';
import { callService } from '@/services/api/call.service';
import { apiErrorText } from '@/lib/api-error';
import { CallPeer } from '@/lib/call-peer';
import {
  CallDevices,
  CameraFacing,
  NO_DEVICES,
  deviceErrorText,
  listCallDevices,
  nextCamera,
  trackDeviceId,
  trackFacing,
} from '@/lib/call-devices';
import { callStartedAt, describeCallEnd, mediaLabel } from '@/lib/call-format';
import { CallTone, startCallTone } from '@/lib/call-tones';
import { UserSettings } from '@/types/settings';
import {
  CallIceServer,
  CallIncomingEvent,
  CallInfo,
  CallMedia,
  CallPeerInfo,
  CallRole,
  CallSignal,
  CallUpdatedEvent,
} from '@/types/call';

// call:join again this often while the call lasts (the server's keys live 90 s)
export const CALL_HEARTBEAT_MS = 25_000;
// The ended screen stays this long
export const CALL_END_SCREEN_MS = 2_500;
// The caller re-negotiates at most this often after an ICE failure
const RESTART_GAP_MS = 3_000;

export type CallPhase =
  // Asking for the microphone (and camera) / waiting for POST /call
  | 'preparing'
  // Caller: ringing at the other side
  | 'outgoing'
  // Callee: the call rings here
  | 'incoming'
  // Answered, media not flowing yet
  | 'connecting'
  | 'connected'
  // Socket or media connection lost, trying again
  | 'reconnecting'
  // A call of mine is going on (after a reload, or in another tab): "Tiếp tục ở đây"
  | 'resumable'
  | 'ended';

export interface CallView {
  phase: CallPhase;
  // null only while preparing
  call: CallInfo | null;
  conversationId: string;
  media: CallMedia;
  peer: CallPeerInfo;
  role: CallRole;
  micMuted: boolean;
  remoteMicMuted: boolean;
  // Video call: my camera is off (turned off, or it could not be opened: no video track)
  cameraOff: boolean;
  remoteCameraOff: boolean;
  // When the call timer starts (ms): the server's acceptedAt, capped at the local clock (display only)
  connectedAt: number | null;
  // Ended screen text or an error
  message: string | null;
  // A note during the call (camera could not be opened)
  notice: string | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  // Devices that can be picked during the call ("Thiết bị"), refreshed on `devicechange`
  devices: CallDevices;
  // The microphone / camera in use (deviceId), and which way the camera faces (mirroring)
  micId: string | null;
  cameraId: string | null;
  cameraFacing: CameraFacing | null;
}

// View fields before any media is open
const NO_MEDIA = { devices: NO_DEVICES, micId: null, cameraId: null, cameraFacing: null } as const;

interface Session {
  call: CallInfo;
  role: CallRole;
  iceServers: CallIceServer[];
  stream: MediaStream;
  peer: CallPeer;
  heartbeat: ReturnType<typeof setInterval>;
  lastRestartAt: number;
}

type JoinAck =
  | { ok: true; data: { role: CallRole; state: 'ringing' | 'active'; peerJoined: boolean } }
  | { ok: false; error: { code: string; message: string } };

interface Options {
  enabled: boolean;
  currentUserId: string | null;
  settings: UserSettings;
  mutedConversationIds: Set<string>;
}

export const mediaErrorText = (err: unknown): string => {
  const name = (err as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Bạn chưa cho phép dùng micro';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Không tìm thấy micro';
  if (name === 'NotReadableError') return 'Micro đang được ứng dụng khác dùng';
  return 'Không mở được micro';
};

const AUDIO: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const VIDEO_SIZE: MediaTrackConstraints = { width: { ideal: 1280 }, height: { ideal: 720 } };
const VIDEO: MediaTrackConstraints = { facingMode: 'user', ...VIDEO_SIZE };

// The microphone, plus the camera for a video call. A camera that cannot be opened (none, refused,
// in use) does not stop the call: it goes on with sound only (`cameraFailed`).
async function openMedia(media: CallMedia): Promise<{ stream: MediaStream; cameraFailed: boolean }> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error('unsupported'), { name: 'Unsupported' });
  }
  if (media === 'video') {
    try {
      return { stream: await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: VIDEO }), cameraFailed: false };
    } catch {
      // Retried with the microphone alone below; its error (if any) is the one shown
    }
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: false });
  return { stream, cameraFailed: media === 'video' };
}

// The devices behind a stream's tracks
const trackFields = (stream: MediaStream) => ({
  micId: trackDeviceId(stream.getAudioTracks()[0]),
  cameraId: trackDeviceId(stream.getVideoTracks()[0]),
  cameraFacing: trackFacing(stream.getVideoTracks()[0]),
});

// View fields for freshly opened media
const mediaFields = ({ stream, cameraFailed }: { stream: MediaStream; cameraFailed: boolean }) => ({
  localStream: stream,
  cameraOff: stream.getVideoTracks().length === 0,
  notice: cameraFailed ? 'Không mở được camera, cuộc gọi chỉ có tiếng' : null,
  ...trackFields(stream),
});

const stopStream = (stream: MediaStream | null | undefined) => stream?.getTracks().forEach((t) => t.stop());

// One microphone or camera track
async function openTrack(kind: 'audio' | 'video', constraints: MediaTrackConstraints): Promise<MediaStreamTrack> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error('unsupported'), { name: 'Unsupported' });
  }
  const stream = await navigator.mediaDevices.getUserMedia(
    kind === 'audio' ? { audio: constraints, video: false } : { audio: false, video: constraints }
  );
  const track = kind === 'audio' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
  stream.getTracks().forEach((t) => t !== track && t.stop());
  if (!track) throw Object.assign(new Error('none'), { name: 'NotFoundError' });
  return track;
}

const errorName = (err: unknown) => (err as { name?: string })?.name;

/**
 * 1-1 calls (message_logic.md §9). Mounted once (VeltraClientApp). REST starts / answers / ends
 * a call; the socket binds this tab to it (`call:join`, repeated as a heartbeat) and carries the
 * WebRTC signaling (`call:signal`). One call at a time; a second tab sees it as "resumable".
 */
export function useCall({ enabled, currentUserId, settings, mutedConversationIds }: Options) {
  const [view, setViewState] = useState<CallView | null>(null);
  const viewRef = useRef<CallView | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const toneRef = useRef<(() => void) | null>(null);
  const endTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notificationRef = useRef<Notification | null>(null);
  // An active call found at start (reload / other tab) with its ICE servers
  const resumeRef = useRef<CallIceServer[] | null>(null);
  // Invalidates pending media and API requests when a call ends or the hook unmounts.
  const operationRef = useRef(0);
  const latest = useRef({ currentUserId, settings, mutedConversationIds });
  useEffect(() => {
    latest.current = { currentUserId, settings, mutedConversationIds };
  });

  const setView = useCallback((next: CallView | null | ((prev: CallView | null) => CallView | null)) => {
    const value = typeof next === 'function' ? next(viewRef.current) : next;
    viewRef.current = value;
    setViewState(value);
  }, []);

  const patchView = useCallback(
    (patch: Partial<CallView>) => setView((prev) => (prev ? { ...prev, ...patch } : prev)),
    [setView]
  );

  const stopTone = useCallback(() => {
    toneRef.current?.();
    toneRef.current = null;
  }, []);

  const playTone = useCallback(
    (kind: CallTone, conversationId: string) => {
      stopTone();
      const { settings: s, mutedConversationIds: muted } = latest.current;
      // Ringback is always played to the caller; the ringtone follows sound / DND / mute
      if (kind === 'ring' && (!s.notifications.sound || s.notifications.doNotDisturb || muted.has(conversationId))) {
        return;
      }
      toneRef.current = kind === 'ring' ? startCallTone(kind, s.notifications.ringtone) : startCallTone(kind);
    },
    [stopTone]
  );

  const closeNotification = useCallback(() => {
    notificationRef.current?.close();
    notificationRef.current = null;
  }, []);

  const teardown = useCallback(() => {
    operationRef.current += 1;
    const session = sessionRef.current;
    sessionRef.current = null;
    if (session) {
      clearInterval(session.heartbeat);
      session.peer.close();
      stopStream(session.stream);
    }
    stopTone();
    closeNotification();
  }, [stopTone, closeNotification]);

  const clearEndTimer = () => {
    if (endTimerRef.current) clearTimeout(endTimerRef.current);
    endTimerRef.current = null;
  };

  // Show the ended screen for a moment, then nothing
  const finish = useCallback(
    (message: string) => {
      teardown();
      resumeRef.current = null;
      setView((prev) =>
        prev ? { ...prev, phase: 'ended', message, localStream: null, remoteStream: null } : prev
      );
      clearEndTimer();
      endTimerRef.current = setTimeout(() => {
        endTimerRef.current = null;
        setView((prev) => (prev?.phase === 'ended' ? null : prev));
      }, CALL_END_SCREEN_MS);
    },
    [teardown, setView]
  );

  const sendSignal = useCallback((callId: string, data: CallSignal) => {
    void socketService.emitWithAck('call:signal', { callId, data });
  }, []);

  const sendState = useCallback(() => {
    const session = sessionRef.current;
    const v = viewRef.current;
    if (!session || !v) return;
    sendSignal(session.call.id, {
      type: 'state',
      micMuted: v.micMuted,
      ...(session.call.media === 'video' ? { cameraOff: v.cameraOff } : {}),
    });
  }, [sendSignal]);

  // Caller: a new negotiation (the other side joined / re-joined, or ICE failed)
  const renegotiate = useCallback(() => {
    const session = sessionRef.current;
    if (!session || session.role !== 'caller') return;
    session.lastRestartAt = Date.now();
    void session.peer.offer().catch(() => undefined);
  }, []);

  // Binds this socket to the call. `fresh`: first join on this socket (not a heartbeat)
  const join = useCallback(
    async (fresh: boolean) => {
      const session = sessionRef.current;
      if (!session) return;
      const ack = await socketService.emitWithAck<JoinAck>('call:join', { callId: session.call.id });
      if (sessionRef.current !== session || !ack) return; // not connected: the connect handler joins again
      if (!ack.ok) {
        if (ack.error.code === 'NOT_FOUND') finish('Cuộc gọi đã kết thúc');
        return;
      }
      if (fresh && ack.data.peerJoined) {
        sendState();
        if (session.role === 'caller') renegotiate();
      }
    },
    [finish, renegotiate, sendState]
  );

  // ── devices ("Thiết bị", "Đổi camera", a device unplugged) ──────────────────────────────
  const refreshDevices = useCallback(async () => {
    if (!sessionRef.current) return;
    const devices = await listCallDevices();
    if (sessionRef.current) patchView({ devices });
  }, [patchView]);

  // One switch at a time: two quick picks never hold two devices open
  const deviceQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const queueDevice = useCallback(<T>(work: () => Promise<T>): Promise<T> => {
    const next = deviceQueueRef.current.then(work, work);
    deviceQueueRef.current = next.catch(() => undefined);
    return next;
  }, []);

  const onTrackEndedRef = useRef<(session: Session, track: MediaStreamTrack) => void>(() => undefined);
  const watchTrack = useCallback((session: Session, track: MediaStreamTrack) => {
    track.addEventListener('ended', () => onTrackEndedRef.current(session, track));
  }, []);

  // Puts `track` in place of the session's track of that kind: sent on the current connection,
  // kept in the stream for later ones; my mute / camera-off state carries over
  const installTrack = useCallback(
    async (session: Session, track: MediaStreamTrack) => {
      const v = viewRef.current;
      track.enabled = track.kind === 'audio' ? !v?.micMuted : !v?.cameraOff;
      await session.peer.replaceTrack(track);
      const old = track.kind === 'audio' ? session.stream.getAudioTracks() : session.stream.getVideoTracks();
      for (const t of old) {
        session.stream.removeTrack(t);
        t.stop();
      }
      session.stream.addTrack(track);
      watchTrack(session, track);
      // A new stream object, so the preview picks the new camera up
      patchView({ localStream: new MediaStream(session.stream.getTracks()), ...trackFields(session.stream) });
    },
    [patchView, watchTrack]
  );

  /**
   * Opens another microphone / camera and sends it instead of the current one. If it cannot be
   * opened, the current one stays and the promise rejects with a Vietnamese text. Phones that open
   * one camera at a time (NotReadableError) get the current camera closed and one more try; if
   * that fails too, the previous camera is opened again.
   */
  const switchTo = useCallback(
    (kind: 'audio' | 'video', constraints: MediaTrackConstraints) =>
      queueDevice(async () => {
        const session = sessionRef.current;
        if (!session) return;
        const what = kind === 'audio' ? 'mic' : 'camera';
        const current = kind === 'audio' ? session.stream.getAudioTracks()[0] : session.stream.getVideoTracks()[0];
        if (kind === 'video' && !current) throw new Error('Cuộc gọi này không có camera');
        let track: MediaStreamTrack;
        try {
          track = await openTrack(kind, constraints);
        } catch (err: unknown) {
          if (kind !== 'video' || errorName(err) !== 'NotReadableError' || sessionRef.current !== session) {
            throw new Error(deviceErrorText(err, what), { cause: err });
          }
          const previous = trackDeviceId(current);
          current.stop();
          try {
            track = await openTrack('video', constraints);
          } catch (again: unknown) {
            try {
              const back = await openTrack('video', previous ? { ...VIDEO_SIZE, deviceId: { exact: previous } } : VIDEO);
              if (sessionRef.current === session) await installTrack(session, back);
              else back.stop();
            } catch {
              if (sessionRef.current === session) {
                patchView({ cameraOff: true, notice: 'Không mở lại được camera' });
                sendState();
              }
            }
            throw new Error(deviceErrorText(again, what), { cause: again });
          }
        }
        if (sessionRef.current !== session) {
          track.stop();
          return;
        }
        try {
          await installTrack(session, track);
        } catch {
          track.stop();
          throw new Error(kind === 'audio' ? 'Không đổi được micro' : 'Không đổi được camera');
        }
      }),
    [installTrack, patchView, queueDevice, sendState]
  );

  // A device in use was unplugged (its track ended): carry on with the default one
  useEffect(() => {
    onTrackEndedRef.current = (session, track) => {
      if (sessionRef.current !== session || !session.stream.getTracks().includes(track)) return;
      const kind = track.kind === 'audio' ? 'audio' : 'video';
      void queueDevice(async () => {
        if (sessionRef.current !== session || !session.stream.getTracks().includes(track)) return;
        try {
          const fresh = await openTrack(kind, kind === 'audio' ? AUDIO : VIDEO);
          if (sessionRef.current !== session) {
            fresh.stop();
            return;
          }
          await installTrack(session, fresh);
          patchView({
            notice:
              kind === 'audio'
                ? 'Micro đã bị ngắt, đã chuyển sang micro mặc định'
                : 'Camera đã bị ngắt, đã chuyển sang camera mặc định',
          });
        } catch {
          if (sessionRef.current !== session) return;
          if (kind === 'audio') {
            patchView({ notice: 'Mất micro, người kia không nghe thấy bạn' });
          } else {
            patchView({ cameraOff: true, notice: 'Camera đã bị ngắt' });
            sendState();
          }
        }
        void refreshDevices();
      });
    };
  }, [installTrack, patchView, queueDevice, refreshDevices, sendState]);

  // Devices plugged in / out: the lists follow
  useEffect(() => {
    const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!enabled || !mediaDevices?.addEventListener) return;
    const onChange = () => void refreshDevices();
    mediaDevices.addEventListener('devicechange', onChange);
    return () => mediaDevices.removeEventListener('devicechange', onChange);
  }, [enabled, refreshDevices]);

  // From here on this tab carries the call
  const begin = useCallback(
    (call: CallInfo, role: CallRole, iceServers: CallIceServer[], stream: MediaStream) => {
      const peer = new CallPeer({
        iceServers,
        localStream: stream,
        send: (data) => sendSignal(call.id, data),
        receiveVideo: call.media === 'video',
        onRemoteStream: (remoteStream) => patchView({ remoteStream }),
        onConnectionState: (state) => {
          if (state === 'connected') {
            stopTone();
            setView((prev) =>
              prev
                ? {
                    ...prev,
                    phase: 'connected',
                    connectedAt: prev.connectedAt ?? callStartedAt(prev.call?.acceptedAt, Date.now()),
                  }
                : prev
            );
          } else if (state === 'disconnected' || state === 'failed') {
            setView((prev) =>
              prev && (prev.phase === 'connected' || prev.phase === 'connecting')
                ? { ...prev, phase: 'reconnecting' }
                : prev
            );
            const session = sessionRef.current;
            if (state === 'failed' && session && Date.now() - session.lastRestartAt >= RESTART_GAP_MS) {
              renegotiate();
            }
          }
        },
      });
      const session: Session = {
        call,
        role,
        iceServers,
        stream,
        peer,
        heartbeat: setInterval(() => void join(false), CALL_HEARTBEAT_MS),
        lastRestartAt: 0,
      };
      sessionRef.current = session;
      stream.getTracks().forEach((track) => watchTrack(session, track));
      void refreshDevices();
      void join(true);
    },
    [join, patchView, refreshDevices, renegotiate, sendSignal, setView, stopTone, watchTrack]
  );

  const showIncoming = useCallback(
    (call: CallInfo, caller: CallPeerInfo) => {
      clearEndTimer();
      setView({
        phase: 'incoming',
        call,
        conversationId: call.conversationId,
        media: call.media,
        peer: caller,
        role: 'callee',
        micMuted: false,
        remoteMicMuted: false,
        cameraOff: false,
        remoteCameraOff: false,
        connectedAt: null,
        message: null,
        notice: null,
        localStream: null,
        remoteStream: null,
        ...NO_MEDIA,
      });
      playTone('ring', call.conversationId);
      // System notification while the tab is hidden (same settings as messages)
      const { settings: s, mutedConversationIds: muted } = latest.current;
      if (
        typeof document !== 'undefined' &&
        document.hidden &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted' &&
        s.notifications.browser &&
        !s.notifications.doNotDisturb &&
        !muted.has(call.conversationId)
      ) {
        try {
          const name = caller.displayName || caller.username;
          const n = new Notification('Veltra', {
            body: `${mediaLabel(call.media)} đến từ ${name}`,
            tag: `call:${call.id}`,
          });
          n.onclick = () => {
            window.focus();
            n.close();
          };
          notificationRef.current = n;
        } catch {
          // Some browsers only allow notifications from a service worker
        }
      }
    },
    [playTone, setView]
  );

  // Socket events
  useEffect(() => {
    if (!enabled) return;

    const onIncoming = (event: CallIncomingEvent) => {
      const current = viewRef.current;
      if (!event?.call || sessionRef.current || (current && current.phase !== 'ended')) return;
      showIncoming(event.call, event.caller);
    };

    const onUpdated = (event: CallUpdatedEvent) => {
      const call = event?.call;
      if (!call) return;
      const session = sessionRef.current;
      if (session && session.call.id === call.id) {
        if (call.state === 'ended') {
          finish(describeCallEnd(event.reason, session.role === 'caller'));
        } else if (call.state === 'active') {
          session.call = call;
          stopTone();
          setView((prev) => (prev && prev.phase === 'outgoing' ? { ...prev, call, phase: 'connecting' } : prev));
        }
        return;
      }
      const current = viewRef.current;
      if (!current || current.call?.id !== call.id || session) return;
      if (current.phase === 'incoming') {
        if (call.state === 'ended') {
          finish(describeCallEnd(event.reason, false));
        } else if (call.state === 'active') {
          // Answered in another tab of mine: that tab carries it
          stopTone();
          closeNotification();
          resumeRef.current = null;
          setView({ ...current, call, phase: 'resumable' });
        }
      } else if (call.state === 'ended' && current.phase !== 'ended') {
        // Resumable here, or a screen left without its connection: the call is over
        finish(describeCallEnd(event.reason, current.role === 'caller'));
      }
    };

    const onPeerJoined = (event: { callId?: string }) => {
      const session = sessionRef.current;
      if (!session || event?.callId !== session.call.id) return;
      sendState();
      if (session.role === 'caller') renegotiate();
    };

    const onSignal = (event: { callId?: string; data?: CallSignal }) => {
      const session = sessionRef.current;
      const data = event?.data;
      if (!session || event?.callId !== session.call.id || !data || typeof data !== 'object') return;
      if (data.type === 'state') {
        patchView({ remoteMicMuted: !!data.micMuted, remoteCameraOff: !!data.cameraOff });
        return;
      }
      // Emotion analysis on / off: use-call-emotion
      if (data.type === 'emotion') return;
      void session.peer.handle(data).catch(() => undefined);
    };

    // Another tab of mine took the call over
    const onMoved = (event: { callId?: string }) => {
      const session = sessionRef.current;
      if (!session || event?.callId !== session.call.id) return;
      finish('Cuộc gọi đã chuyển sang thiết bị khác');
    };

    const onConnect = () => {
      if (sessionRef.current) void join(true);
    };
    const onDisconnect = () => {
      if (sessionRef.current) {
        setView((prev) =>
          prev && (prev.phase === 'connected' || prev.phase === 'connecting') ? { ...prev, phase: 'reconnecting' } : prev
        );
      }
    };

    socketService.on('call:incoming', onIncoming);
    socketService.on('call:updated', onUpdated);
    socketService.on('call:peer-joined', onPeerJoined);
    socketService.on('call:signal', onSignal);
    socketService.on('call:moved', onMoved);
    socketService.on('connect', onConnect);
    socketService.on('disconnect', onDisconnect);
    return () => {
      socketService.off('call:incoming', onIncoming);
      socketService.off('call:updated', onUpdated);
      socketService.off('call:peer-joined', onPeerJoined);
      socketService.off('call:signal', onSignal);
      socketService.off('call:moved', onMoved);
      socketService.off('connect', onConnect);
      socketService.off('disconnect', onDisconnect);
    };
  }, [enabled, closeNotification, finish, join, patchView, renegotiate, sendState, setView, showIncoming, stopTone]);

  // At start: a call of mine already going on (reload, another tab)
  useEffect(() => {
    if (!enabled || !currentUserId) return;
    let cancelled = false;
    callService
      .getActive()
      .then((res) => {
        if (cancelled || !res.call || sessionRef.current || viewRef.current) return;
        const role: CallRole = res.call.callerId === currentUserId ? 'caller' : 'callee';
        if (role === 'callee' && res.call.state === 'ringing') {
          showIncoming(res.call, res.peer);
          return;
        }
        resumeRef.current = res.iceServers ?? null;
        setView({
          phase: 'resumable',
          call: res.call,
          conversationId: res.call.conversationId,
          media: res.call.media,
          peer: res.peer,
          role,
          micMuted: false,
          remoteMicMuted: false,
          cameraOff: false,
          remoteCameraOff: false,
          connectedAt: null,
          message: null,
          notice: null,
          localStream: null,
          remoteStream: null,
          ...NO_MEDIA,
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [enabled, currentUserId, setView, showIncoming]);

  // Signed out / unmounted: drop everything (the server ends the call after its grace window)
  useEffect(() => {
    if (enabled) return;
    teardown();
    clearEndTimer();
    setView(null);
  }, [enabled, teardown, setView]);
  useEffect(
    () => () => {
      teardown();
      clearEndTimer();
    },
    [teardown]
  );

  const startCall = useCallback(
    async (conversationId: string, peer: CallPeerInfo, media: CallMedia) => {
      const current = viewRef.current;
      if (sessionRef.current || (current && current.phase !== 'ended')) return;
      clearEndTimer();
      const operation = ++operationRef.current;
      setView({
        phase: 'preparing',
        call: null,
        conversationId,
        media,
        peer,
        role: 'caller',
        micMuted: false,
        remoteMicMuted: false,
        cameraOff: false,
        remoteCameraOff: false,
        connectedAt: null,
        message: null,
        notice: null,
        localStream: null,
        remoteStream: null,
        ...NO_MEDIA,
      });
      let opened: Awaited<ReturnType<typeof openMedia>>;
      try {
        opened = await openMedia(media);
      } catch (err: unknown) {
        if (operation === operationRef.current) finish(mediaErrorText(err));
        return;
      }
      const { stream } = opened;
      if (operation !== operationRef.current) {
        stopStream(stream);
        return;
      }
      try {
        const { call, iceServers } = await callService.start(conversationId, media);
        if (operation !== operationRef.current) {
          stopStream(stream);
          void callService.end(call.id).catch((err: unknown) => console.error('Không thể hủy cuộc gọi', err));
          return;
        }
        // The call may have been answered (call:updated) before this response arrived
        setView((prev) =>
          prev
            ? { ...prev, call, phase: call.state === 'active' ? 'connecting' : 'outgoing', ...mediaFields(opened) }
            : prev
        );
        if (call.state === 'ringing') playTone('ringback', conversationId);
        begin(call, 'caller', iceServers, stream);
      } catch (err: unknown) {
        stopStream(stream);
        if (operation === operationRef.current) finish(apiErrorText(err, 'Không thể bắt đầu cuộc gọi'));
      }
    },
    [begin, finish, playTone, setView]
  );

  const accept = useCallback(async () => {
    const current = viewRef.current;
    if (!current?.call || current.phase !== 'incoming') return;
    const call = current.call;
    const operation = ++operationRef.current;
    stopTone();
    closeNotification();
    setView({ ...current, phase: 'connecting' });
    let opened: Awaited<ReturnType<typeof openMedia>>;
    try {
      opened = await openMedia(call.media);
    } catch (err: unknown) {
      if (operation !== operationRef.current) return;
      // Without a microphone the call cannot be taken: decline it so the caller is told
      void callService.decline(call.id).catch(() => undefined);
      finish(mediaErrorText(err));
      return;
    }
    const { stream } = opened;
    if (operation !== operationRef.current) {
      stopStream(stream);
      return;
    }
    try {
      const res = await callService.accept(call.id);
      if (operation !== operationRef.current) {
        stopStream(stream);
        void callService.end(call.id).catch((err: unknown) => console.error('Không thể kết thúc cuộc gọi', err));
        return;
      }
      patchView({ call: res.call, ...mediaFields(opened) });
      begin(res.call, 'callee', res.iceServers, stream);
    } catch (err: unknown) {
      stopStream(stream);
      if (operation === operationRef.current) finish(apiErrorText(err, 'Không thể trả lời cuộc gọi'));
    }
  }, [begin, closeNotification, finish, patchView, setView, stopTone]);

  const decline = useCallback(() => {
    const current = viewRef.current;
    if (!current?.call || current.phase !== 'incoming') return;
    void callService.decline(current.call.id).catch(() => undefined);
    finish('Đã từ chối');
  }, [finish]);

  // Hang up / cancel / leave the ended screen
  const hangUp = useCallback(() => {
    const current = viewRef.current;
    if (!current) return;
    if (current.phase === 'ended') {
      clearEndTimer();
      setView(null);
      return;
    }
    if (current.phase === 'incoming') {
      decline();
      return;
    }
    if (current.phase === 'preparing' && !current.call) {
      finish('Đã hủy cuộc gọi');
      return;
    }
    if (current.call) void callService.end(current.call.id).catch(() => undefined);
    finish(current.phase === 'outgoing' ? 'Đã hủy cuộc gọi' : 'Cuộc gọi đã kết thúc');
  }, [decline, finish, setView]);

  // "Tiếp tục ở đây": take an ongoing call of mine over in this tab
  const resume = useCallback(async () => {
    const current = viewRef.current;
    if (!current?.call || current.phase !== 'resumable') return;
    const call = current.call;
    const operation = ++operationRef.current;
    setView({ ...current, phase: 'connecting' });
    let iceServers = resumeRef.current;
    let opened: Awaited<ReturnType<typeof openMedia>>;
    try {
      opened = await openMedia(call.media);
    } catch (err: unknown) {
      if (operation === operationRef.current) setView({ ...current, message: mediaErrorText(err) });
      return;
    }
    const { stream } = opened;
    if (operation !== operationRef.current) {
      stopStream(stream);
      return;
    }
    try {
      if (!iceServers) {
        const res = await callService.getActive();
        if (!res.call || res.call.id !== call.id) throw new Error('gone');
        iceServers = res.iceServers ?? null;
      }
      if (!iceServers) throw new Error('no ice');
    } catch {
      stopStream(stream);
      if (operation === operationRef.current) setView({ ...current, message: 'Không thể kết nối lại, hãy thử lại' });
      return;
    }
    if (operation !== operationRef.current) {
      stopStream(stream);
      return;
    }
    resumeRef.current = null;
    patchView({
      ...mediaFields(opened),
      phase: call.state === 'ringing' ? 'outgoing' : 'connecting',
      message: null,
    });
    begin(call, current.role, iceServers, stream);
  }, [begin, patchView, setView]);

  const toggleMic = useCallback(() => {
    const session = sessionRef.current;
    const current = viewRef.current;
    if (!session || !current) return;
    const micMuted = !current.micMuted;
    session.stream.getAudioTracks().forEach((t) => (t.enabled = !micMuted));
    patchView({ micMuted });
    sendState();
  }, [patchView, sendState]);

  // Video call: camera off / on (black frames are sent while off; the other side shows my avatar)
  const toggleCamera = useCallback(() => {
    const session = sessionRef.current;
    const current = viewRef.current;
    if (!session || !current) return;
    const tracks = session.stream.getVideoTracks();
    if (tracks.length === 0) return;
    const cameraOff = !current.cameraOff;
    tracks.forEach((t) => (t.enabled = !cameraOff));
    patchView({ cameraOff });
    sendState();
  }, [patchView, sendState]);

  // "Thiết bị": reject with the text to show in the panel
  const switchMic = useCallback(
    (deviceId: string) => switchTo('audio', { ...AUDIO, deviceId: { exact: deviceId } }),
    [switchTo]
  );
  const switchCamera = useCallback(
    (deviceId: string) => switchTo('video', { ...VIDEO_SIZE, deviceId: { exact: deviceId } }),
    [switchTo]
  );
  // "Đổi camera": front ↔ back on phones, the next camera elsewhere
  const flipCamera = useCallback(async () => {
    const v = viewRef.current;
    const next = v ? nextCamera(v.devices.cameras, v.cameraId, v.cameraFacing) : null;
    if (!v || !next) return;
    if ('deviceId' in next) {
      await switchTo('video', { ...VIDEO_SIZE, deviceId: { exact: next.deviceId } });
      return;
    }
    try {
      await switchTo('video', { ...VIDEO_SIZE, facingMode: { exact: next.facingMode } });
    } catch (err: unknown) {
      // A computer whose built-in camera reports a facing (Chrome on some Windows laptops) has no
      // camera facing the other way: take the next camera in the list instead
      const cause = errorName(err instanceof Error ? err.cause : undefined);
      const other = nextCamera(v.devices.cameras, v.cameraId, null);
      if ((cause !== 'OverconstrainedError' && cause !== 'NotFoundError') || !other || !('deviceId' in other)) throw err;
      await switchTo('video', { ...VIDEO_SIZE, deviceId: { exact: other.deviceId } });
    }
  }, [switchTo]);

  return {
    view,
    // A call of mine is on screen (start buttons are disabled)
    busy: !!view && view.phase !== 'ended',
    startCall,
    accept,
    decline,
    hangUp,
    resume,
    toggleMic,
    toggleCamera,
    switchMic,
    switchCamera,
    flipCamera,
  };
}
