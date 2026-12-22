import { describe, expect, it } from 'vitest';
import type { Message } from '@/types/message';
import {
  EDIT_WINDOW_MS,
  applyEdits,
  attachmentPreview,
  canEditMessage,
  canReplyTo,
  quoteOf,
  rememberEdit,
} from '@/lib/message-edit';
import { applyRevokes } from '@/lib/message-list';

const NOW = Date.parse('2026-12-21T10:00:00.000Z');
const msg = (over: Partial<Message> = {}): Message => ({
  _id: 'm1',
  conversationId: 'c1',
  senderId: 'me',
  content: 'xin chào',
  seq: 1,
  createdAt: new Date(NOW - 60_000).toISOString(),
  ...over,
});

describe('canEditMessage', () => {
  it('my stored text message within 15 minutes', () => {
    expect(canEditMessage(msg(), 'me', NOW)).toBe(true);
    expect(canEditMessage(msg({ createdAt: new Date(NOW - EDIT_WINDOW_MS).toISOString() }), 'me', NOW)).toBe(true);
    expect(canEditMessage(msg({ attachments: [{ kind: 'image', url: 'u', name: 'a.png', bytes: 1 }] }), 'me', NOW)).toBe(
      true
    );
  });

  it.each<[string, Partial<Message>, string | null]>([
    ['someone else’s', { senderId: 'bob' }, 'me'],
    ['no user', {}, null],
    ['older than the window', { createdAt: new Date(NOW - EDIT_WINDOW_MS - 1).toISOString() }, 'me'],
    ['system', { type: 'system' }, 'me'],
    ['call', { type: 'call' }, 'me'],
    ['revoked', { isRevoked: true }, 'me'],
    ['sending', { status: 'sending', _id: 'pending:x' }, 'me'],
    ['failed', { status: 'failed', _id: 'pending:x' }, 'me'],
  ])('not %s', (_, over, me) => {
    expect(canEditMessage(msg(over), me, NOW)).toBe(false);
  });
});

describe('canReplyTo', () => {
  it('any stored message, call records too, not system / revoked / unsent', () => {
    expect(canReplyTo(msg({ senderId: 'bob' }))).toBe(true);
    expect(canReplyTo(msg({ type: 'call' }))).toBe(true);
    expect(canReplyTo(msg({ type: 'system' }))).toBe(false);
    expect(canReplyTo(msg({ isRevoked: true }))).toBe(false);
    expect(canReplyTo(msg({ status: 'sending', _id: 'pending:x' }))).toBe(false);
  });
});

describe('quoteOf / attachmentPreview (same text as the server)', () => {
  it('text, cut at 100 code points', () => {
    expect(quoteOf(msg({ content: '  chào  ' }))).toEqual({ messageId: 'm1', seq: 1, senderId: 'me', preview: 'chào' });
    const cut = quoteOf(msg({ content: '😀'.repeat(105) })).preview;
    expect(Array.from(cut)).toHaveLength(101);
    expect(cut.endsWith('😀…')).toBe(true);
  });

  it('files, then the call text', () => {
    const file = (kind: 'image' | 'video' | 'audio' | 'file', name = 'a') => ({ kind, url: 'u', name, bytes: 1 });
    expect(attachmentPreview([file('image')])).toBe('[Ảnh]');
    expect(attachmentPreview([file('file', 'báo cáo.pdf')])).toBe('[Tệp] báo cáo.pdf');
    expect(attachmentPreview([file('image'), file('image')])).toBe('[2 ảnh]');
    expect(attachmentPreview([file('image'), file('audio')])).toBe('[2 tệp đính kèm]');
    expect(quoteOf(msg({ content: undefined, attachments: [file('video')] })).preview).toBe('[Video]');
    expect(quoteOf(msg({ content: undefined, type: 'call' })).preview).toBe('Cuộc gọi');
  });
});

describe('rememberEdit / applyEdits', () => {
  const edit = (content: string, editedAt?: string) => ({
    messageId: 'm1',
    conversationId: 'c1',
    seq: 1,
    content,
    preview: content,
    editedAt,
  });

  it('keeps the newest edit only', () => {
    const a = rememberEdit(new Map(), edit('một', '2026-12-21T10:00:01.000Z'));
    const b = rememberEdit(a, edit('hai', '2026-12-21T10:00:02.000Z'));
    expect(rememberEdit(b, edit('cũ', '2026-12-21T10:00:01.500Z'))).toBe(b);
    // Same text sent again: no editedAt, nothing to keep
    expect(rememberEdit(b, edit('hai'))).toBe(b);
    expect(b.get('m1')).toEqual({ content: 'hai', editedAt: '2026-12-21T10:00:02.000Z' });
  });

  it('a response built before the edit does not bring the old text back; a newer one wins', () => {
    const known = rememberEdit(new Map(), edit('mới', '2026-12-21T10:00:02.000Z'));
    const [stale] = applyEdits([msg({ content: 'cũ' })], known);
    expect(stale).toMatchObject({ content: 'mới', editedAt: '2026-12-21T10:00:02.000Z' });

    const newer = msg({ content: 'mới hơn', editedAt: '2026-12-21T10:00:03.000Z' });
    expect(applyEdits([newer], known)[0]).toBe(newer);
  });

  it("'' removes the caption", () => {
    const known = rememberEdit(new Map(), edit('', '2026-12-21T10:00:02.000Z'));
    expect(applyEdits([msg()], known)[0].content).toBeUndefined();
  });
});

describe('applyRevokes on replies', () => {
  it('a quote of a revoked message loses its text; the reply itself stays', () => {
    const reply = msg({
      _id: 'm2',
      seq: 2,
      senderId: 'bob',
      content: 'trả lời',
      replyTo: { messageId: 'm1', seq: 1, senderId: 'me', preview: 'bí mật' },
    });
    const [original, shown] = applyRevokes([msg({ content: 'bí mật' }), reply], new Map([['m1', 'Tin nhắn đã thu hồi']]));
    expect(original).toMatchObject({ isRevoked: true, content: 'Tin nhắn đã thu hồi' });
    expect(shown.content).toBe('trả lời');
    expect(shown.isRevoked).toBeUndefined();
    expect(shown.replyTo).toEqual({ messageId: 'm1', seq: 1, senderId: 'me', preview: 'Tin nhắn đã thu hồi', revoked: true });
    expect(JSON.stringify([original, shown])).not.toContain('bí mật');
  });
});
