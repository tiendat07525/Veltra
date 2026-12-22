// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, MessageEdit, MessagesResponse } from '@/types/message';

type SendResult = { success: boolean; message: string; data?: Message };

const { getMessages, sendMessage, editMessage, markAsSeen, handlers } = vi.hoisted(() => ({
  getMessages: vi.fn<(id: string, limit?: number, beforeSeq?: number) => Promise<MessagesResponse>>(),
  sendMessage: vi.fn<(p: { clientMsgId: string; content?: string; replyToMessageId?: string }) => Promise<SendResult>>(),
  editMessage: vi.fn<(id: string, content: string) => Promise<MessageEdit>>(),
  markAsSeen: vi.fn<(id: string, upToSeq?: number) => Promise<unknown>>(),
  handlers: new Map<string, (payload: unknown) => void>(),
}));
vi.mock('@/services/api/message.service', () => ({ messageService: { getMessages, sendMessage, editMessage } }));
vi.mock('@/services/api/conversation.service', () => ({ conversationService: { markAsSeen } }));
vi.mock('@/services/api/attachment.service', () => ({
  attachmentService: { upload: vi.fn() },
  classifyFile: () => ({ ok: false }),
}));
vi.mock('@/services/socket/socket.service', () => ({
  socketService: {
    on: (event: string, handler: (payload: unknown) => void) => handlers.set(event, handler),
    off: (event: string) => handlers.delete(event),
  },
}));

import { useMessages } from '@/hooks/use-messages';

const msg = (over: Partial<Message>): Message => ({
  _id: `id-${over.seq}`,
  conversationId: 'c1',
  senderId: 'me',
  content: 'x',
  createdAt: '2026-12-21T00:00:00.000Z',
  ...over,
});
const page = (messages: Message[], hasMore = false): MessagesResponse => ({ messages, hasMore });
const edit = (over: Partial<MessageEdit>): MessageEdit => ({
  messageId: 'id-1',
  conversationId: 'c1',
  seq: 1,
  content: 'mới',
  preview: 'mới',
  editedAt: '2026-12-21T00:01:00.000Z',
  ...over,
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
};
const emit = (event: string, payload: unknown) => act(() => handlers.get(event)!(payload));

const render = () =>
  renderHook(({ conv }) => useMessages(conv, vi.fn(), true, 'me'), { initialProps: { conv: 'c1' as string | null } });
const renderLoaded = async (first: MessagesResponse) => {
  getMessages.mockResolvedValueOnce(first);
  const hook = render();
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(cleanup);

describe('useMessages: edits', () => {
  it('message:edited changes the text and editedAt, keeping the place', async () => {
    const { result } = await renderLoaded(page([msg({ seq: 1, content: 'cũ' }), msg({ seq: 2 })]));
    emit('message:edited', edit({}));
    expect(result.current.messages.map((m) => [m.seq, m.content])).toEqual([
      [1, 'mới'],
      [2, 'x'],
    ]);
    expect(result.current.messages[0].editedAt).toBe('2026-12-21T00:01:00.000Z');
  });

  it('an older event arriving late does not undo a newer edit', async () => {
    const { result } = await renderLoaded(page([msg({ seq: 1, content: 'cũ' })]));
    emit('message:edited', edit({ content: 'hai', editedAt: '2026-12-21T00:02:00.000Z' }));
    emit('message:edited', edit({ content: 'một', editedAt: '2026-12-21T00:01:00.000Z' }));
    expect(result.current.messages[0].content).toBe('hai');
  });

  it('a page read before the edit does not bring the old text back', async () => {
    const { result } = await renderLoaded(page([msg({ seq: 1, content: 'cũ' }), msg({ seq: 2 })], true));
    emit('message:edited', edit({}));
    // A reconnect reads history that was built before the edit
    getMessages.mockResolvedValueOnce(page([msg({ seq: 1, content: 'cũ' }), msg({ seq: 2 })], true));
    emit('connect', undefined);
    await waitFor(() => expect(getMessages).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(result.current.messages[0].content).toBe('mới');
  });

  it('a revoke after an edit wins', async () => {
    const { result } = await renderLoaded(page([msg({ seq: 1, content: 'cũ' })]));
    emit('message:edited', edit({}));
    emit('message:revoked', { messageId: 'id-1', conversationId: 'c1', content: 'Tin nhắn đã thu hồi', isRevoked: true });
    expect(result.current.messages[0]).toMatchObject({ isRevoked: true, content: 'Tin nhắn đã thu hồi' });
  });

  it('editMessage shows the stored edit once the server answers; an error is passed on and changes nothing', async () => {
    const { result } = await renderLoaded(page([msg({ seq: 1, content: 'cũ' })]));
    const answer = deferred<MessageEdit>();
    editMessage.mockReturnValueOnce(answer.promise);
    let done!: Promise<void>;
    act(() => {
      done = result.current.editMessage('id-1', 'mới');
    });
    expect(editMessage).toHaveBeenCalledWith('id-1', 'mới');
    // Not optimistic
    expect(result.current.messages[0].content).toBe('cũ');
    await act(async () => {
      answer.resolve(edit({}));
      await done;
    });
    expect(result.current.messages[0].content).toBe('mới');

    editMessage.mockRejectedValueOnce(new Error('Chỉ sửa được tin nhắn trong 15 phút sau khi gửi'));
    await expect(act(() => result.current.editMessage('id-1', 'nữa'))).rejects.toThrow('15 phút');
    expect(result.current.messages[0].content).toBe('mới');
  });

  it('ignores an edit of another conversation', async () => {
    const { result } = await renderLoaded(page([msg({ seq: 1, content: 'cũ' })]));
    emit('message:edited', edit({ conversationId: 'c2' }));
    expect(result.current.messages[0].content).toBe('cũ');
  });
});

describe('useMessages: replies', () => {
  it('a reply shows its quote at once and sends replyToMessageId; the stored copy brings the server quote', async () => {
    const original = msg({ seq: 1, senderId: 'bob', content: 'câu hỏi?' });
    const { result } = await renderLoaded(page([original]));
    const sent = deferred<SendResult>();
    sendMessage.mockReturnValueOnce(sent.promise);

    act(() => result.current.sendMessage('trả lời', [], original));
    const pending = result.current.messages[1];
    expect(pending.replyTo).toEqual({ messageId: 'id-1', seq: 1, senderId: 'bob', preview: 'câu hỏi?' });
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0][0]).toMatchObject({ content: 'trả lời', replyToMessageId: 'id-1' });

    const stored = msg({
      seq: 2,
      clientMsgId: pending.clientMsgId,
      content: 'trả lời',
      replyTo: { messageId: 'id-1', seq: 1, senderId: 'bob', preview: 'câu hỏi?' },
    });
    await act(async () => sent.resolve({ success: true, message: '', data: stored }));
    expect(result.current.messages.map((m) => m._id)).toEqual(['id-1', 'id-2']);
    expect(result.current.messages[1].replyTo?.preview).toBe('câu hỏi?');
  });

  it('a plain send has no replyToMessageId', async () => {
    const { result } = await renderLoaded(page([msg({ seq: 1 })]));
    sendMessage.mockResolvedValueOnce({ success: true, message: '' });
    act(() => result.current.sendMessage('chào'));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0][0]).not.toHaveProperty('replyToMessageId');
  });

  it('revoking the original replaces the quote in replies already shown', async () => {
    const { result } = await renderLoaded(
      page([
        msg({ seq: 1, senderId: 'bob', content: 'bí mật' }),
        msg({ seq: 2, replyTo: { messageId: 'id-1', seq: 1, senderId: 'bob', preview: 'bí mật' } }),
      ])
    );
    emit('message:revoked', { messageId: 'id-1', conversationId: 'c1', content: 'Tin nhắn đã thu hồi', isRevoked: true });
    expect(result.current.messages[1].replyTo).toMatchObject({ preview: 'Tin nhắn đã thu hồi', revoked: true });
    expect(JSON.stringify(result.current.messages)).not.toContain('bí mật');
  });
});
