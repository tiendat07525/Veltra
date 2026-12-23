'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { socketService } from '@/services/socket/socket.service';
import { EMOTION_FRAME_INTERVAL_MS, captureFrame, emotionErrorText, frameSource } from '@/lib/call-emotion';
import type { CallEmotionEvent, CallSignal, EmotionResult } from '@/types/call';
import type { CallView } from '@/hooks/use-call';

type FrameAck =
  | { ok: true; data: EmotionResult }
  | { ok: false; error: { code: string; message: string } };

interface Options {
  view: CallView | null;
  // settings.call.emotion: null = never asked
  consent: boolean | null;
  // Saves the answer to "Bật phân tích cảm xúc?" / the settings switch
  setConsent: (value: boolean) => Promise<void>;
}

export interface CallEmotionState {
  // The consent question is on screen (an active video call, never asked)
  askConsent: boolean;
  consent: boolean | null;
  // 😊 in the call: analysis on for this call (consent given and not turned off here)
  on: boolean;
  // My last frame / the other party's, null before the first one (or while off)
  mine: EmotionResult | null;
  peer: EmotionResult | null;
  // The other party turned it off (or refused)
  peerOff: boolean;
  // Why my frames are not analyzed (server not configured, inference down)
  problem: string | null;
  answerConsent: (value: boolean) => void;
  toggle: () => void;
}

const hasCamera = (stream: MediaStream | null): stream is MediaStream =>
  !!stream && stream.getVideoTracks().some((t) => t.readyState !== 'ended');

/**
 * Emotion analysis of my own camera in a video call (message_logic.md §9 Emotion): one frame
 * every EMOTION_FRAME_INTERVAL_MS to the server (`call:frame`) while the call is connected, my
 * camera is on, I agreed (settings) and did not turn it off for this call (😊). The other party's
 * result arrives as `call:emotion`; whether they turned it off, as an `emotion` call signal.
 */
export function useCallEmotion({ view, consent, setConsent }: Options): CallEmotionState {
  const callId = view?.call?.id ?? null;
  const isVideo = view?.media === 'video';
  const connected = isVideo && view?.phase === 'connected';
  const localStream = view?.localStream ?? null;
  const cameraOn = connected && !view?.cameraOff && hasCamera(localStream);

  const [offHere, setOffHere] = useState(false);
  const [mine, setMine] = useState<EmotionResult | null>(null);
  const [peer, setPeer] = useState<EmotionResult | null>(null);
  const [peerOff, setPeerOff] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The server said it is not configured: no more frames in this call
  const [disabled, setDisabled] = useState(false);

  // A new call starts fresh
  const [seenCall, setSeenCall] = useState<string | null>(callId);
  if (seenCall !== callId) {
    setSeenCall(callId);
    setOffHere(false);
    setMine(null);
    setPeer(null);
    setPeerOff(false);
    setProblem(null);
    setDisabled(false);
  }

  const on = consent === true && !offHere;
  const sending = on && cameraOn && !disabled && !!callId;

  // My frames
  useEffect(() => {
    if (!sending || !callId || !localStream) return;
    const source = frameSource(localStream);
    let inFlight = false;
    let stopped = false;
    const tick = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const image = await captureFrame(source.video);
        if (!image || stopped) return;
        const ack = await socketService.emitWithAck<FrameAck>('call:frame', { callId, image });
        if (stopped || !ack) return;
        if (ack.ok) {
          setMine(ack.data);
          setProblem(null);
          return;
        }
        if (ack.error.code === 'EMOTION_DISABLED') setDisabled(true);
        const text = emotionErrorText(ack.error.code);
        if (text) {
          setProblem(text);
          setMine(null);
        }
      } catch {
        // A frame that could not be taken or sent: the next one tries again
      } finally {
        inFlight = false;
      }
    };
    const timer = setInterval(() => void tick(), EMOTION_FRAME_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      source.stop();
      // An old result is not shown when frames start again
      setMine(null);
    };
  }, [sending, callId, localStream]);

  // Tell the other party whether mine is on (again whenever they join from a new socket)
  const latest = useRef({ callId, connected, on });
  useEffect(() => {
    latest.current = { callId, connected, on };
  });
  const sendOff = useCallback(() => {
    const { callId: id, connected: c, on: isOn } = latest.current;
    if (!id || !c) return;
    const data: CallSignal = { type: 'emotion', off: !isOn };
    void socketService.emitWithAck('call:signal', { callId: id, data });
  }, []);
  useEffect(() => {
    sendOff();
  }, [sendOff, callId, connected, on]);

  // The other party's results and switch
  useEffect(() => {
    if (!callId || !isVideo) return;
    const onEmotion = (event: CallEmotionEvent) => {
      if (event?.callId !== callId || latest.current.callId !== callId) return;
      setPeer({ status: event.status, label: event.label, confidence: event.confidence });
      setPeerOff(false);
    };
    const onSignal = (event: { callId?: string; data?: CallSignal }) => {
      const data = event?.data;
      if (event?.callId !== callId || !data || data.type !== 'emotion') return;
      setPeerOff(!!data.off);
      if (data.off) setPeer(null);
    };
    const onPeerJoined = (event: { callId?: string }) => {
      if (event?.callId === callId) sendOff();
    };
    socketService.on('call:emotion', onEmotion);
    socketService.on('call:signal', onSignal);
    socketService.on('call:peer-joined', onPeerJoined);
    return () => {
      socketService.off('call:emotion', onEmotion);
      socketService.off('call:signal', onSignal);
      socketService.off('call:peer-joined', onPeerJoined);
    };
  }, [callId, isVideo, sendOff]);

  const answerConsent = useCallback(
    (value: boolean) => {
      void setConsent(value).catch(() => setProblem('Không lưu được lựa chọn, thử lại sau'));
    },
    [setConsent]
  );

  const toggle = useCallback(() => {
    if (consent !== true) {
      // Refused before: turning it on here is agreeing again
      answerConsent(true);
      setOffHere(false);
      return;
    }
    setOffHere((off) => !off);
  }, [consent, answerConsent]);

  return {
    askConsent: connected && consent === null,
    consent,
    on,
    // Nothing of mine while my frames are not analyzed
    mine: sending ? mine : null,
    peer,
    peerOff,
    problem,
    answerConsent,
    toggle,
  };
}
