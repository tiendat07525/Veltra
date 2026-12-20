// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RINGTONES, RINGTONE_LABELS } from '@/types/settings';

// A fake Web Audio context recording every oscillator started
class FakeContext {
  static instances: FakeContext[] = [];
  state = 'running';
  currentTime = 0;
  destination = {};
  oscillators: { type: string; frequency: { value: number } }[] = [];
  constructor() {
    FakeContext.instances.push(this);
  }
  resume = vi.fn(() => Promise.resolve());
  createOscillator() {
    const osc = {
      type: 'sine',
      frequency: { value: 0 },
      connect: (node: unknown) => node,
      start: vi.fn(),
      stop: vi.fn(),
    };
    this.oscillators.push(osc);
    return osc;
  }
  createGain() {
    const param = { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
    return { gain: param, connect: (node: unknown) => node };
  }
}

let tones: typeof import('@/lib/call-tones');

beforeEach(async () => {
  vi.useFakeTimers();
  FakeContext.instances = [];
  vi.stubGlobal('AudioContext', FakeContext);
  vi.resetModules();
  tones = await import('@/lib/call-tones');
});

afterEach(() => {
  vi.useRealTimers();
});

const ctx = () => FakeContext.instances[0];

describe('call tones', () => {
  it('every ringtone offered has a sound and a label', () => {
    expect(Object.keys(tones.RINGTONE_PATTERNS).sort()).toEqual([...RINGTONES].sort());
    for (const ringtone of RINGTONES) {
      expect(tones.RINGTONE_PATTERNS[ringtone].notes.length).toBeGreaterThan(0);
      expect(RINGTONE_LABELS[ringtone]).toBeTruthy();
    }
  });

  it('rings with the chosen pattern, repeated until stopped', () => {
    const pattern = tones.RINGTONE_PATTERNS.marimba;
    const stop = tones.startCallTone('ring', 'marimba');
    expect(ctx().oscillators).toHaveLength(pattern.notes.length);
    expect(ctx().oscillators.map((o) => o.frequency.value)).toEqual(pattern.notes.map(([f]) => f));
    expect(ctx().oscillators.every((o) => o.type === pattern.wave)).toBe(true);

    vi.advanceTimersByTime(pattern.every);
    expect(ctx().oscillators).toHaveLength(pattern.notes.length * 2);
    stop();
    vi.advanceTimersByTime(pattern.every * 3);
    expect(ctx().oscillators).toHaveLength(pattern.notes.length * 2);
  });

  it('no ringtone or an unknown one rings the default; ringback ignores the ringtone', () => {
    const defaults = tones.RINGTONE_PATTERNS.default.notes.map(([f]) => f);
    tones.startCallTone('ring')();
    tones.startCallTone('ring', 'siren' as never)();
    expect(ctx().oscillators.map((o) => o.frequency.value)).toEqual([...defaults, ...defaults]);

    ctx().oscillators = [];
    tones.startCallTone('ringback', 'pulse')();
    expect(ctx().oscillators.map((o) => o.frequency.value)).toEqual([440]);
  });

  it('a preview plays one round only', () => {
    tones.previewRingtone('chime');
    vi.advanceTimersByTime(10_000);
    expect(ctx().oscillators).toHaveLength(tones.RINGTONE_PATTERNS.chime.notes.length);
  });

  it('without Web Audio nothing plays and nothing throws', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal('AudioContext', undefined);
    // 'AudioContext' in window is still true with an undefined value: remove it
    delete (window as unknown as Record<string, unknown>).AudioContext;
    vi.resetModules();
    const fresh = await import('@/lib/call-tones');
    expect(() => fresh.startCallTone('ring', 'soft')()).not.toThrow();
    expect(() => fresh.previewRingtone('soft')).not.toThrow();
  });
});
