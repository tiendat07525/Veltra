// Emotion analysis in video calls (message_logic.md §9 Emotion): frames, labels, texts
import type { EmotionLabel, EmotionResult } from '@/types/call';

// One frame of my camera this often (the server takes one per 3.5 s per socket, and the
// inference API 30 per minute for everyone: two people in a call use all of it)
export const EMOTION_FRAME_INTERVAL_MS = 4_000;
// Frames are scaled down to this width (the model crops the face to 112 × 112 anyway)
export const EMOTION_FRAME_WIDTH = 480;
const JPEG_QUALITY = 0.7;

export const EMOTION_TEXT: Record<EmotionLabel, { emoji: string; text: string }> = {
  disgust: { emoji: '🤢', text: 'Ghê sợ' },
  happiness: { emoji: '😄', text: 'Vui' },
  repression: { emoji: '😶', text: 'Kìm nén' },
  surprise: { emoji: '😮', text: 'Ngạc nhiên' },
  fear: { emoji: '😨', text: 'Sợ hãi' },
  sadness: { emoji: '😢', text: 'Buồn' },
};

// What a badge says; `withConfidence` adds the percentage (my own tile)
export function emotionText(result: EmotionResult, withConfidence = false): string {
  if (result.status === 'no_face') return 'Không thấy khuôn mặt';
  if (result.status === 'uncertain' || !result.label) return 'Không rõ';
  const { emoji, text } = EMOTION_TEXT[result.label];
  const percent =
    withConfidence && typeof result.confidence === 'number' ? ` · ${Math.round(result.confidence * 100)}%` : '';
  return `${emoji} ${text}${percent}`;
}

// A call:frame refusal worth showing (others, such as busy or too fast, are just skipped)
export function emotionErrorText(code: string): string | null {
  if (code === 'EMOTION_DISABLED') return 'Chức năng phân tích cảm xúc chưa được bật trên máy chủ';
  if (code === 'EMOTION_UNAVAILABLE' || code === 'INTERNAL') return 'Phân tích cảm xúc tạm thời không dùng được';
  return null;
}

/**
 * The current picture of `video` as a JPEG, at most EMOTION_FRAME_WIDTH wide; null while the
 * video has no picture yet or the browser cannot encode it.
 */
export async function captureFrame(video: HTMLVideoElement): Promise<ArrayBuffer | null> {
  const { videoWidth: w, videoHeight: h } = video;
  if (!w || !h) return null;
  const scale = Math.min(1, EMOTION_FRAME_WIDTH / w);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
  return blob ? blob.arrayBuffer() : null;
}

// A muted, hidden <video> playing `stream`, to take frames from; stop() releases it
export function frameSource(stream: MediaStream): { video: HTMLVideoElement; stop: () => void } {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  void video.play().catch(() => undefined);
  return {
    video,
    stop: () => {
      video.pause();
      video.srcObject = null;
    },
  };
}
