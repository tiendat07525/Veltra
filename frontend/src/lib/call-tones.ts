// Ringtones (incoming) and ringback (outgoing) made with the Web Audio API, repeated until stopped
import type { Ringtone } from '@/types/settings';

let context: AudioContext | null = null;

const getContext = (): AudioContext | null => {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return null;
  context ??= new AudioContext();
  return context;
};

// [frequency Hz, start offset s, length s]
type Note = readonly [number, number, number];

export interface TonePattern {
  // Repeats every this many ms
  every: number;
  notes: readonly Note[];
  wave: OscillatorType;
  // Peak gain (square waves sound much louder than sine at the same gain)
  gain: number;
  // true: struck (fades out over the note), false: held, then released
  struck?: boolean;
}

export const RINGTONE_PATTERNS: Record<Ringtone, TonePattern> = {
  // Two short rising notes every 2 s (the ringtone before it could be chosen)
  default: { every: 2000, wave: 'sine', gain: 0.12, notes: [[660, 0, 0.35], [880, 0.4, 0.35]] },
  // Three falling bell notes
  chime: {
    every: 2600,
    wave: 'triangle',
    gain: 0.16,
    struck: true,
    notes: [[1046.5, 0, 0.9], [784, 0.3, 0.9], [659.3, 0.6, 1.2]],
  },
  // A slow, quiet rising chord
  soft: { every: 3200, wave: 'sine', gain: 0.08, notes: [[523.3, 0, 0.6], [659.3, 0.6, 0.6], [784, 1.2, 0.9]] },
  // Four quick beeps
  pulse: {
    every: 1400,
    wave: 'square',
    gain: 0.035,
    notes: [[880, 0, 0.1], [880, 0.18, 0.1], [880, 0.36, 0.1], [880, 0.54, 0.1]],
  },
  // A short struck melody
  marimba: {
    every: 2400,
    wave: 'triangle',
    gain: 0.18,
    struck: true,
    notes: [[784, 0, 0.3], [987.8, 0.18, 0.3], [1174.7, 0.36, 0.3], [987.8, 0.54, 0.3], [1318.5, 0.72, 0.5]],
  },
};

// One long low tone every 3 s, heard by the caller while it rings
const RINGBACK: TonePattern = { every: 3000, wave: 'sine', gain: 0.12, notes: [[440, 0, 1.0]] };

export type CallTone = 'ring' | 'ringback';

const patternOf = (kind: CallTone, ringtone?: Ringtone): TonePattern =>
  kind === 'ringback' ? RINGBACK : (RINGTONE_PATTERNS[ringtone ?? 'default'] ?? RINGTONE_PATTERNS.default);

function playOnce(ctx: AudioContext, pattern: TonePattern) {
  const start = ctx.currentTime;
  for (const [frequency, offset, length] of pattern.notes) {
    const at = start + offset;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = pattern.wave;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(pattern.gain, at + 0.01);
    if (!pattern.struck) gain.gain.setValueAtTime(pattern.gain, at + length - 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(at);
    oscillator.stop(at + length + 0.01);
  }
}

// Starts the tone now; the returned function stops it (notes already scheduled finish)
export function startCallTone(kind: CallTone, ringtone?: Ringtone): () => void {
  const ctx = getContext();
  if (!ctx) return () => undefined;
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  const pattern = patternOf(kind, ringtone);
  playOnce(ctx, pattern);
  const timer = setInterval(() => playOnce(ctx, pattern), pattern.every);
  return () => clearInterval(timer);
}

// One round of a ringtone ("Nghe thử" in the settings)
export function previewRingtone(ringtone: Ringtone): void {
  const ctx = getContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  playOnce(ctx, patternOf('ring', ringtone));
}
