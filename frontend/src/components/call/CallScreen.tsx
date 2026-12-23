'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Phone, PhoneOff, Settings2, Smile, SwitchCamera, Video, VideoOff, Volume2 } from 'lucide-react';
import { CallDevicePanel } from './CallDevicePanel';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { formatCallDuration, mediaLabel } from '@/lib/call-format';
import { emotionText } from '@/lib/call-emotion';
import type { CallView } from '@/hooks/use-call';
import type { CallEmotionState } from '@/hooks/use-call-emotion';

interface CallScreenProps {
  view: CallView;
  onAccept: () => void;
  onDecline: () => void;
  onHangUp: () => void;
  onResume: () => void;
  onToggleMic: () => void;
  onToggleCamera: () => void;
  // "Thiết bị" / "Đổi camera" (use-call): reject with the text to show
  onSwitchMic?: (deviceId: string) => Promise<void>;
  onSwitchCamera?: (deviceId: string) => Promise<void>;
  onFlipCamera?: () => Promise<void>;
  // Emotion analysis of video calls (use-call-emotion); left out: no emotion UI
  emotion?: CallEmotionState;
}

type SinkAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };

// Seconds since `from` (local clock), updated every second
function CallTimer({ from }: { from: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="tabular-nums">{formatCallDuration((now - from) / 1000)}</span>;
}

const statusText = (view: CallView): string | null => {
  switch (view.phase) {
    case 'preparing':
      return 'Đang chuẩn bị…';
    case 'outgoing':
      return 'Đang đổ chuông…';
    case 'incoming':
      return `${mediaLabel(view.media)} đến`;
    case 'connecting':
      return 'Đang kết nối…';
    case 'reconnecting':
      return 'Mất kết nối, đang kết nối lại…';
    case 'ended':
      return view.message;
    default:
      return null;
  }
};

// The other side's audio, on the chosen speaker; a blocked autoplay (page reloaded without a
// click) needs one tap
function RemoteAudio({
  stream,
  audioRef: ref,
  sinkId,
}: {
  stream: MediaStream | null;
  audioRef: React.RefObject<SinkAudio | null>;
  sinkId: string | null;
}) {
  const [blocked, setBlocked] = useState(false);
  // A new element (the layout changed) plays on the speaker picked before
  useEffect(() => {
    if (sinkId) void ref.current?.setSinkId?.(sinkId).catch(() => undefined);
  }, [ref, sinkId]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    if (stream) {
      el.play().then(
        () => setBlocked(false),
        () => setBlocked(true)
      );
    }
  }, [ref, stream]);
  return (
    <>
      <audio ref={ref} autoPlay className="hidden" />
      {blocked && (
        <button
          type="button"
          onClick={() => void ref.current?.play().then(() => setBlocked(false), () => undefined)}
          className="mt-4 inline-flex items-center gap-2 rounded-full bg-white/15 px-4 py-2 text-sm hover:bg-white/25"
        >
          <Volume2 className="w-4 h-4" />
          Bấm để bật âm thanh
        </button>
      )}
    </>
  );
}

// A camera picture; always muted (the sound plays through RemoteAudio)
function VideoTile({ stream, mirrored, className }: { stream: MediaStream; mirrored?: boolean; className: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    void el.play().catch(() => undefined);
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted className={`${className} ${mirrored ? '-scale-x-100' : ''}`} />;
}

const hasVideo = (stream: MediaStream | null): stream is MediaStream => !!stream && stream.getVideoTracks().length > 0;

const roundButton = 'w-14 h-14 rounded-full flex items-center justify-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white';

/**
 * The call on screen: incoming (accept / decline), ringing, in call (mic, camera, hang up), the ended
 * note, or a small bar for a call carried by another tab / before a reload ("Tiếp tục ở đây").
 * Video call: the other side's picture fills the screen, mine is a small tile (my own camera fills
 * the screen while it rings); a camera that is off shows the avatar.
 */
export const CallScreen: React.FC<CallScreenProps> = ({
  view,
  onAccept,
  onDecline,
  onHangUp,
  onResume,
  onToggleMic,
  onToggleCamera,
  onSwitchMic,
  onSwitchCamera,
  onFlipCamera,
  emotion,
}) => {
  const name = view.peer.displayName || view.peer.username;
  const audioRef = useRef<SinkAudio>(null);
  const [devicesOpen, setDevicesOpen] = useState(false);
  // Speaker picked for this call (sound only: nothing is sent)
  const [speakerId, setSpeakerId] = useState<string | null>(null);
  const [flipping, setFlipping] = useState(false);
  const [flipError, setFlipError] = useState<string | null>(null);
  const closeDevices = useCallback(() => setDevicesOpen(false), []);

  const pickSpeaker = async (deviceId: string) => {
    const el = audioRef.current;
    if (!el?.setSinkId) throw new Error('Trình duyệt này không chọn được loa');
    try {
      await el.setSinkId(deviceId);
    } catch {
      throw new Error('Không chuyển được sang loa này');
    }
    setSpeakerId(deviceId);
  };

  const flip = async () => {
    if (!onFlipCamera || flipping) return;
    setFlipping(true);
    setFlipError(null);
    try {
      await onFlipCamera();
    } catch (err: unknown) {
      setFlipError(err instanceof Error && err.message ? err.message : 'Không đổi được camera');
    } finally {
      setFlipping(false);
    }
  };

  if (view.phase === 'resumable') {
    return (
      <div
        role="status"
        className="fixed top-2 left-1/2 -translate-x-1/2 z-[60] w-[calc(100%-1rem)] max-w-md rounded-2xl bg-[#14162a] text-white shadow-lg px-4 py-3 flex items-center gap-3"
      >
        {view.media === 'video' ? (
          <Video className="w-5 h-5 shrink-0 text-green-400" aria-hidden="true" />
        ) : (
          <Phone className="w-5 h-5 shrink-0 text-green-400" aria-hidden="true" />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold truncate">Đang trong cuộc gọi với {name}</p>
          <p className="text-[11px] text-white/70 truncate">{view.message ?? 'Cuộc gọi đang diễn ra ở thẻ hoặc thiết bị khác'}</p>
        </div>
        <button
          type="button"
          onClick={onResume}
          className="shrink-0 rounded-full bg-green-600 hover:bg-green-500 px-3 py-1.5 text-xs font-semibold"
        >
          Tiếp tục ở đây
        </button>
        <button
          type="button"
          onClick={onHangUp}
          className="shrink-0 rounded-full bg-red-600 hover:bg-red-500 p-2"
          aria-label="Kết thúc cuộc gọi"
          title="Kết thúc cuộc gọi"
        >
          <PhoneOff className="w-4 h-4" />
        </button>
      </div>
    );
  }

  const status = statusText(view);
  const inCall = view.phase === 'connected' || view.phase === 'connecting' || view.phase === 'reconnecting';
  const isVideo = view.media === 'video';
  const AcceptIcon = isVideo ? Video : Phone;
  const statusLine =
    view.phase === 'connected' && view.connectedAt ? <CallTimer from={view.connectedAt} /> : status;
  const remoteMicNote = inCall && view.remoteMicMuted && (
    <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-white/80">
      <MicOff className="w-3.5 h-3.5" aria-hidden="true" />
      {name} đã tắt micro
    </p>
  );
  const hangUpLabel = view.phase === 'outgoing' || view.phase === 'preparing' ? 'Hủy cuộc gọi' : 'Kết thúc cuộc gọi';
  // Devices can be changed once mine are open: ringing out and in the call
  const canPickDevices = (inCall || view.phase === 'outgoing') && !!view.localStream && !!onSwitchMic;
  const cameraTrack = hasVideo(view.localStream);
  const canFlip = isVideo && canPickDevices && cameraTrack && view.devices.cameras.length >= 2 && !!onFlipCamera;
  // Front camera (or unknown) mirrored like a mirror; the back camera shows the scene as it is
  const mirrored = view.cameraFacing !== 'environment';
  const deviceNote = (view.notice || flipError) && (
    <p className="mt-2 text-xs text-amber-300">{flipError ?? view.notice}</p>
  );

  const controls = (
    // relative: the device panel is centred over the whole row (the ⚙ button sits right of centre),
    // so it stays inside a phone screen
    <div className="relative flex items-center gap-4 sm:gap-8">
      <button
        type="button"
        onClick={onToggleMic}
        disabled={!inCall && view.phase !== 'outgoing'}
        className={`${roundButton} ${view.micMuted ? 'bg-white text-[#0f1020]' : 'bg-white/15 hover:bg-white/25'} disabled:opacity-40`}
        aria-label={view.micMuted ? 'Bật micro' : 'Tắt micro'}
        aria-pressed={view.micMuted}
        title={view.micMuted ? 'Bật micro' : 'Tắt micro'}
      >
        {view.micMuted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
      </button>
      {isVideo && (
        <button
          type="button"
          onClick={onToggleCamera}
          disabled={(!inCall && view.phase !== 'outgoing') || !hasVideo(view.localStream)}
          className={`${roundButton} ${view.cameraOff ? 'bg-white text-[#0f1020]' : 'bg-white/15 hover:bg-white/25'} disabled:opacity-40`}
          aria-label={view.cameraOff ? 'Bật camera' : 'Tắt camera'}
          aria-pressed={view.cameraOff}
          title={view.cameraOff ? 'Bật camera' : 'Tắt camera'}
        >
          {view.cameraOff ? <VideoOff className="w-6 h-6" /> : <Video className="w-6 h-6" />}
        </button>
      )}
      {canFlip && (
        <button
          type="button"
          onClick={() => void flip()}
          disabled={flipping}
          className={`${roundButton} bg-white/15 hover:bg-white/25 disabled:opacity-40`}
          aria-label="Đổi camera"
          title="Đổi camera"
        >
          <SwitchCamera className="w-6 h-6" />
        </button>
      )}
      {canPickDevices && (
        <div>
          <button
            type="button"
            data-device-toggle
            onClick={() => setDevicesOpen((open) => !open)}
            className={`${roundButton} ${devicesOpen ? 'bg-white text-[#0f1020]' : 'bg-white/15 hover:bg-white/25'}`}
            aria-label="Thiết bị"
            aria-expanded={devicesOpen}
            title="Thiết bị"
          >
            <Settings2 className="w-6 h-6" />
          </button>
          {devicesOpen && (
            <CallDevicePanel
              devices={view.devices}
              micId={view.micId}
              cameraId={view.cameraId}
              speakerId={speakerId}
              showCamera={isVideo && cameraTrack}
              onMic={onSwitchMic!}
              onCamera={onSwitchCamera ?? (() => Promise.resolve())}
              onSpeaker={pickSpeaker}
              onClose={closeDevices}
            />
          )}
        </div>
      )}
      <button
        type="button"
        onClick={onHangUp}
        className={`${roundButton} bg-red-600 hover:bg-red-500`}
        aria-label={hangUpLabel}
        title={hangUpLabel}
      >
        <PhoneOff className="w-6 h-6" />
      </button>
    </div>
  );

  // Video call under way (ringing included): pictures fill the screen
  if (isVideo && view.phase !== 'incoming' && view.phase !== 'ended') {
    const remoteShown = inCall && hasVideo(view.remoteStream) && !view.remoteCameraOff;
    const localShown = hasVideo(view.localStream) && !view.cameraOff;
    // Before the other side's picture: my own camera fills the screen
    const localFull = !inCall && localShown;
    const emotionShown = !!emotion && view.phase === 'connected';
    const peerEmotion =
      emotionShown &&
      (emotion.peerOff ? `${name} đã tắt phân tích cảm xúc` : emotion.peer ? `${name}: ${emotionText(emotion.peer)}` : null);
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${mediaLabel(view.media)} với ${name}`}
        className="fixed inset-0 z-[60] bg-[#0f1020] text-white select-none overflow-hidden"
      >
        {remoteShown && <VideoTile stream={view.remoteStream!} className="absolute inset-0 w-full h-full object-cover" />}
        {localFull && (
          <VideoTile stream={view.localStream!} mirrored={mirrored} className="absolute inset-0 w-full h-full object-cover opacity-60" />
        )}

        {emotionShown && (
          <button
            type="button"
            onClick={emotion.toggle}
            className={`absolute right-3 top-3 z-10 w-10 h-10 rounded-full flex items-center justify-center transition-colors focus-visible:outline-2 focus-visible:outline-white ${
              emotion.on ? 'bg-white/15 hover:bg-white/25' : 'bg-white text-[#0f1020]'
            }`}
            aria-label={emotion.on ? 'Tắt phân tích cảm xúc' : 'Bật phân tích cảm xúc'}
            aria-pressed={!emotion.on}
            title={emotion.on ? 'Tắt phân tích cảm xúc' : 'Bật phân tích cảm xúc'}
          >
            <Smile className="w-5 h-5" />
          </button>
        )}

        <div className="absolute inset-x-0 top-0 bg-gradient-to-b from-black/70 to-transparent px-14 pt-8 pb-10 flex flex-col items-center text-center">
          {!remoteShown && (
            <div className={`mb-4 ${view.phase === 'outgoing' ? 'animate-pulse' : ''}`}>
              <UserAvatar src={view.peer.avatarUrl ?? undefined} name={name} size="xl" />
            </div>
          )}
          <h2 className="text-xl font-bold truncate max-w-full drop-shadow">{name}</h2>
          <p className="mt-1 text-sm text-white/85 min-h-5 drop-shadow" aria-live="polite">
            {statusLine}
          </p>
          {inCall && view.remoteCameraOff && (
            <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-white/80">
              <VideoOff className="w-3.5 h-3.5" aria-hidden="true" />
              {name} đã tắt camera
            </p>
          )}
          {remoteMicNote}
          {peerEmotion && (
            <p className="mt-2 rounded-full bg-black/45 px-3 py-1 text-xs" aria-live="polite">
              {peerEmotion}
            </p>
          )}
          {deviceNote}
          {emotionShown && emotion.problem && <p className="mt-2 text-xs text-amber-300">{emotion.problem}</p>}
          <RemoteAudio stream={view.remoteStream} audioRef={audioRef} sinkId={speakerId} />
        </div>

        {!localFull && (
          <div className="absolute right-3 bottom-32 w-28 h-40 sm:w-40 sm:h-56 rounded-xl overflow-hidden bg-[#14162a] ring-1 ring-white/20 shadow-lg flex items-center justify-center">
            {localShown ? (
              <VideoTile stream={view.localStream!} mirrored={mirrored} className="w-full h-full object-cover" />
            ) : (
              <VideoOff className="w-6 h-6 text-white/60" aria-label="Camera của bạn đang tắt" />
            )}
            {emotionShown && emotion.on && emotion.mine && localShown && (
              <p className="absolute inset-x-0 bottom-0 bg-black/55 px-1 py-1 text-center text-[11px] truncate">
                Bạn: {emotionText(emotion.mine, true)}
              </p>
            )}
          </div>
        )}

        {emotionShown && emotion.askConsent && (
          <div
            role="alertdialog"
            aria-labelledby="emotion-consent-title"
            aria-describedby="emotion-consent-text"
            className="absolute inset-x-4 top-1/3 z-20 mx-auto max-w-sm rounded-2xl bg-[#14162a]/95 p-4 shadow-xl ring-1 ring-white/15"
          >
            <h3 id="emotion-consent-title" className="text-sm font-semibold">
              Bật phân tích cảm xúc?
            </h3>
            <p id="emotion-consent-text" className="mt-1 text-xs text-white/75">
              Mỗi 4 giây, một ảnh từ camera của bạn được gửi lên máy chủ Veltra để đoán cảm xúc, ảnh không được
              lưu. Kết quả hiện cho bạn và {name}. Đổi lại được trong Cài đặt.
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => emotion.answerConsent(false)}
                className="rounded-full bg-white/15 hover:bg-white/25 px-4 py-1.5 text-xs font-semibold"
              >
                Không
              </button>
              <button
                type="button"
                onClick={() => emotion.answerConsent(true)}
                className="rounded-full bg-green-600 hover:bg-green-500 px-4 py-1.5 text-xs font-semibold"
              >
                Đồng ý
              </button>
            </div>
          </div>
        )}

        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent pt-10 pb-10 flex justify-center">
          {controls}
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${mediaLabel(view.media)} với ${name}`}
      className="fixed inset-0 z-[60] flex flex-col items-center justify-between bg-[#0f1020] text-white px-6 py-12 select-none"
    >
      <div className="flex flex-col items-center text-center mt-8 min-w-0 max-w-full">
        <div className={view.phase === 'incoming' || view.phase === 'outgoing' ? 'animate-pulse' : ''}>
          <UserAvatar src={view.peer.avatarUrl ?? undefined} name={name} size="xl" />
        </div>
        <h2 className="mt-5 text-xl font-bold truncate max-w-full">{name}</h2>
        <p className="mt-1 text-sm text-white/75 min-h-5" aria-live="polite">
          {statusLine}
        </p>
        {remoteMicNote}
        {view.phase !== 'ended' && deviceNote}
        <RemoteAudio stream={view.remoteStream} audioRef={audioRef} sinkId={speakerId} />
      </div>

      {view.phase === 'incoming' ? (
        <div className="flex items-center gap-16">
          <div className="flex flex-col items-center gap-2">
            <button type="button" onClick={onDecline} className={`${roundButton} bg-red-600 hover:bg-red-500`} aria-label="Từ chối">
              <PhoneOff className="w-6 h-6" />
            </button>
            <span className="text-xs text-white/80">Từ chối</span>
          </div>
          <div className="flex flex-col items-center gap-2">
            <button type="button" onClick={onAccept} className={`${roundButton} bg-green-600 hover:bg-green-500`} aria-label="Trả lời">
              <AcceptIcon className="w-6 h-6" />
            </button>
            <span className="text-xs text-white/80">Trả lời</span>
          </div>
        </div>
      ) : view.phase === 'ended' ? (
        <button
          type="button"
          onClick={onHangUp}
          className="rounded-full bg-white/15 hover:bg-white/25 px-6 py-2.5 text-sm font-semibold"
        >
          Đóng
        </button>
      ) : (
        controls
      )}
    </div>
  );
};
