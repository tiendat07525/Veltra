// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatLastSeen, newestTime } from '@/lib/last-seen';
import { highlightParts } from '@/lib/fold-text';

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (payload?: unknown) => void>() }));
vi.mock('@/services/socket/socket.service', () => ({
  socketService: {
    on: (event: string, handler: (payload?: unknown) => void) => handlers.set(event, handler),
    off: (event: string) => handlers.delete(event),
    isConnected: () => false,
    emitWithAck: vi.fn(async () => ({ ok: true, data: { online: [] } })),
  },
}));

import { usePresence } from '@/hooks/use-presence';

const NOW = Date.parse('2026-12-22T10:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;

describe('formatLastSeen', () => {
  it('counts minutes, hours and days', () => {
    expect(formatLastSeen(ago(10_000), NOW)).toBe('Vừa hoạt động');
    expect(formatLastSeen(ago(5 * MIN), NOW)).toBe('Hoạt động 5 phút trước');
    expect(formatLastSeen(ago(59 * MIN), NOW)).toBe('Hoạt động 59 phút trước');
    expect(formatLastSeen(ago(3 * 60 * MIN), NOW)).toBe('Hoạt động 3 giờ trước');
    expect(formatLastSeen(ago(2 * 24 * 60 * MIN), NOW)).toBe('Hoạt động 2 ngày trước');
  });

  it('gives null when unknown, bad, a week old or in the future', () => {
    expect(formatLastSeen(undefined, NOW)).toBeNull();
    expect(formatLastSeen(null, NOW)).toBeNull();
    expect(formatLastSeen('không phải ngày', NOW)).toBeNull();
    expect(formatLastSeen(ago(7 * 24 * 60 * MIN), NOW)).toBeNull();
    expect(formatLastSeen(ago(-2 * MIN), NOW)).toBeNull();
    // A little clock skew is "Vừa hoạt động"
    expect(formatLastSeen(ago(-30_000), NOW)).toBe('Vừa hoạt động');
  });

  it('newestTime keeps the later time', () => {
    expect(newestTime(ago(MIN), ago(2 * MIN))).toBe(ago(MIN));
    expect(newestTime(ago(2 * MIN), ago(MIN))).toBe(ago(MIN));
    expect(newestTime(undefined, ago(MIN))).toBe(ago(MIN));
    expect(newestTime(ago(MIN), null)).toBe(ago(MIN));
    expect(newestTime(null, undefined)).toBeNull();
  });
});

describe('highlightParts', () => {
  const marked = (text: string, q: string) =>
    highlightParts(text, q)
      .filter((p) => p.match)
      .map((p) => p.text);

  it('marks matches ignoring case and accents, keeping the original text', () => {
    const parts = highlightParts('Hẹn Gặp lại nhé, gặp sau', 'gap');
    expect(parts.map((p) => p.text).join('')).toBe('Hẹn Gặp lại nhé, gặp sau');
    expect(marked('Hẹn Gặp lại nhé, gặp sau', 'gap')).toEqual(['Gặp', 'gặp']);
    expect(marked('Đường đi', 'duong')).toEqual(['Đường']);
  });

  it('no match or an empty query: one unmarked part', () => {
    expect(highlightParts('xin chào', 'tạm biệt')).toEqual([{ text: 'xin chào', match: false }]);
    expect(highlightParts('xin chào', '   ')).toEqual([{ text: 'xin chào', match: false }]);
  });

  it('takes regex characters literally', () => {
    expect(marked('giá (100$) .* rẻ', '(100$)')).toEqual(['(100$)']);
  });
});

describe('usePresence: lastSeenById', () => {
  beforeEach(() => handlers.clear());
  afterEach(cleanup);

  it('keeps the time of an offline event, not of online ones or my own', async () => {
    const { result } = renderHook(() => usePresence(true, 'me'));
    const emit = (payload: unknown) => act(async () => handlers.get('presence')!(payload));

    await emit({ userId: 'bob', status: 'online' });
    expect(result.current.lastSeenById).toEqual({});
    expect(result.current.onlineIds.has('bob')).toBe(true);

    await emit({ userId: 'bob', status: 'offline', lastSeenAt: '2026-12-22T09:00:00.000Z' });
    expect(result.current.lastSeenById).toEqual({ bob: '2026-12-22T09:00:00.000Z' });
    expect(result.current.onlineIds.has('bob')).toBe(false);

    // Online again: the last time stays (shown again after the next offline)
    await emit({ userId: 'bob', status: 'online', lastSeenAt: '2030-01-01T00:00:00.000Z' });
    expect(result.current.lastSeenById).toEqual({ bob: '2026-12-22T09:00:00.000Z' });

    await emit({ userId: 'me', status: 'offline', lastSeenAt: '2026-12-22T09:30:00.000Z' });
    // An offline event without a time (older server) changes nothing
    await emit({ userId: 'cy', status: 'offline' });
    expect(result.current.lastSeenById).toEqual({ bob: '2026-12-22T09:00:00.000Z' });
  });
});
