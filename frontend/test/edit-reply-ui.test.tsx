// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '@/types/conversation';
import type { Message } from '@/types/message';
import { MessageBubble } from '@/components/chat/MessageBubble';
import { MessageList } from '@/components/chat/MessageList';
import { ChatInput } from '@/components/chat/ChatInput';

const conversation: Conversation = {
  _id: 'c1',
  type: 'group',
  participants: [
    { _id: 'me', username: 'me' },
    { _id: 'bob', username: 'bob', displayName: 'Bob' },
  ],
};
const msg = (over: Partial<Message> = {}): Message => ({
  _id: 'm1',
  conversationId: 'c1',
  senderId: 'me',
  content: 'xin chào',
  seq: 1,
  createdAt: new Date().toISOString(),
  ...over,
});

let scrolled: Element[] = [];
beforeEach(() => {
  scrolled = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
});
afterEach(cleanup);

describe('MessageBubble: edit / reply', () => {
  const bubble = (m: Message, extra: Partial<React.ComponentProps<typeof MessageBubble>> = {}) =>
    render(
      <MessageBubble
        msg={m}
        conversation={conversation}
        currentUserId="me"
        onRevokeMessage={vi.fn()}
        onReactMessage={vi.fn()}
        onOpenImage={vi.fn()}
        onReply={vi.fn()}
        onEdit={vi.fn()}
        {...extra}
      />
    );

  it('"Đã chỉnh sửa" on an edited message, not on a revoked one', () => {
    bubble(msg({ editedAt: new Date().toISOString() }));
    expect(screen.getByText(/Đã chỉnh sửa/)).toBeTruthy();
    cleanup();
    bubble(msg({ editedAt: new Date().toISOString(), isRevoked: true, content: 'Tin nhắn đã thu hồi' }));
    expect(screen.queryByText(/Đã chỉnh sửa/)).toBeNull();
  });

  it('the quote shows who and what; a click jumps to the original', () => {
    const jump = vi.fn();
    bubble(
      msg({ _id: 'm2', seq: 4, senderId: 'bob', replyTo: { messageId: 'm1', seq: 3, senderId: 'me', preview: 'câu hỏi?' } }),
      { onJumpToMessage: jump }
    );
    const quote = screen.getByRole('button', { name: 'Trả lời Bạn: câu hỏi?' });
    fireEvent.click(quote);
    expect(jump).toHaveBeenCalledWith('m1', 3);
  });

  it('a revoked quote is shown as such; a revoked reply hides its quote', () => {
    bubble(
      msg({
        _id: 'm2',
        senderId: 'bob',
        replyTo: { messageId: 'm1', senderId: 'me', preview: 'Tin nhắn đã thu hồi', revoked: true },
      })
    );
    expect(screen.getByText('Tin nhắn đã thu hồi').className).toContain('italic');
    cleanup();
    bubble(
      msg({
        _id: 'm2',
        isRevoked: true,
        content: 'Tin nhắn đã thu hồi',
        replyTo: { messageId: 'm1', senderId: 'me', preview: 'câu hỏi?' },
      })
    );
    expect(screen.queryByText('câu hỏi?')).toBeNull();
  });

  it('"Trả lời" and "Sửa" on my recent message; only "Trả lời" on someone else’s', () => {
    const onReply = vi.fn();
    const onEdit = vi.fn();
    const mine = msg();
    bubble(mine, { onReply, onEdit });
    fireEvent.click(screen.getByRole('button', { name: 'Trả lời' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sửa tin nhắn' }));
    expect(onReply).toHaveBeenCalledWith(mine);
    expect(onEdit).toHaveBeenCalledWith(mine);
    cleanup();

    bubble(msg({ senderId: 'bob' }));
    expect(screen.getByRole('button', { name: 'Trả lời' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sửa tin nhắn' })).toBeNull();
  });

  it('no "Sửa" after 15 minutes, on a call record or while sending; no "Trả lời" while sending', () => {
    bubble(msg({ createdAt: new Date(Date.now() - 16 * 60_000).toISOString() }));
    expect(screen.queryByRole('button', { name: 'Sửa tin nhắn' })).toBeNull();
    cleanup();
    bubble(msg({ type: 'call', call: { media: 'audio', status: 'completed', durationSec: 5 } }));
    expect(screen.queryByRole('button', { name: 'Sửa tin nhắn' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Trả lời' })).toBeTruthy();
    cleanup();
    bubble(msg({ _id: 'pending:x', seq: undefined, status: 'sending' }));
    expect(screen.queryByRole('button', { name: 'Trả lời' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sửa tin nhắn' })).toBeNull();
  });
});

describe('MessageList: jump to the quoted message', () => {
  const list = (messages: Message[], props: Partial<React.ComponentProps<typeof MessageList>> = {}) => (
    <MessageList
      conversation={conversation}
      messages={messages}
      currentUserId="me"
      loadingMessages={false}
      messagesError={null}
      onRefreshMessages={vi.fn()}
      hasMoreMessages={false}
      loadingMore={false}
      onOpenImage={vi.fn()}
      {...props}
    />
  );
  const reply = msg({
    _id: 'm61',
    seq: 61,
    senderId: 'bob',
    content: 'trả lời',
    replyTo: { messageId: 'm5', seq: 5, senderId: 'me', preview: 'gốc' },
  });

  it('scrolls to an original already shown and marks it', () => {
    const original = msg({ _id: 'm5', seq: 5, content: 'gốc' });
    const { container } = render(list([original, reply]));
    scrolled = [];
    fireEvent.click(screen.getByRole('button', { name: 'Trả lời Bạn: gốc' }));
    const target = container.querySelector('[data-message-id="m5"]')!;
    expect(scrolled).toContain(target);
    expect(target.className).toContain('bg-accent-soft');
  });

  it('reads older pages until the original is held', () => {
    const onLoadMore = vi.fn();
    const { container, rerender } = render(list([msg({ _id: 'm60', seq: 60 }), reply], { hasMoreMessages: true, onLoadMore }));
    onLoadMore.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Trả lời Bạn: gốc' }));
    expect(onLoadMore).toHaveBeenCalled();

    scrolled = [];
    rerender(
      list([msg({ _id: 'm5', seq: 5, content: 'gốc' }), msg({ _id: 'm60', seq: 60 }), reply], {
        hasMoreMessages: false,
        onLoadMore,
      })
    );
    expect(scrolled).toContain(container.querySelector('[data-message-id="m5"]'));
  });

  it('says so when the original is nowhere', () => {
    vi.useFakeTimers();
    try {
      render(list([msg({ _id: 'm60', seq: 60 }), reply]));
      fireEvent.click(screen.getByRole('button', { name: 'Trả lời Bạn: gốc' }));
      expect(screen.getByRole('status').textContent).toBe('Không tìm thấy tin nhắn gốc');
      act(() => vi.advanceTimersByTime(3000));
      expect(screen.queryByRole('status')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ChatInput: reply / edit', () => {
  const input = (props: Partial<React.ComponentProps<typeof ChatInput>> = {}) => (
    <ChatInput
      conversation={conversation}
      conversationName="Nhóm"
      onSendMessage={vi.fn()}
      nameOf={(id) => (id === 'me' ? 'Bạn' : 'Bob')}
      onCancelCompose={vi.fn()}
      {...props}
    />
  );
  const box = () => screen.getByLabelText('Nội dung tin nhắn') as HTMLTextAreaElement;
  const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
  const enter = () => fireEvent.keyDown(box(), { key: 'Enter' });

  it('replying: the bar shows who and what; Enter sends with the original, then the bar goes', () => {
    const original = msg({ senderId: 'bob', content: 'câu hỏi?' });
    const onSendMessage = vi.fn();
    const onCancelCompose = vi.fn();
    render(input({ replyTo: original, onSendMessage, onCancelCompose }));
    expect(screen.getByText('Đang trả lời Bob')).toBeTruthy();
    expect(screen.getByText('câu hỏi?')).toBeTruthy();
    type('trả lời');
    enter();
    expect(onSendMessage).toHaveBeenCalledWith('trả lời', [], original);
    expect(onCancelCompose).toHaveBeenCalled();
  });

  it('Esc and ✕ cancel a reply', () => {
    const onCancelCompose = vi.fn();
    render(input({ replyTo: msg({ senderId: 'bob' }), onCancelCompose }));
    fireEvent.keyDown(box(), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Hủy trả lời' }));
    expect(onCancelCompose).toHaveBeenCalledTimes(2);
  });

  it('editing: the box holds the text; Enter saves it, then the draft comes back', async () => {
    const onSaveEdit = vi.fn().mockResolvedValue(undefined);
    const onCancelCompose = vi.fn();
    const onSendMessage = vi.fn();
    const target = msg({ content: 'cũ' });
    const { rerender } = render(input({ onSaveEdit, onCancelCompose, onSendMessage }));
    type('bản nháp');

    rerender(input({ editing: target, onSaveEdit, onCancelCompose, onSendMessage }));
    expect(box().value).toBe('cũ');
    expect(screen.getByText('Đang sửa tin nhắn')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Đính kèm file' }) as HTMLButtonElement).disabled).toBe(true);
    type('  mới  ');
    await act(async () => enter());
    expect(onSaveEdit).toHaveBeenCalledWith('m1', 'mới');
    expect(onSendMessage).not.toHaveBeenCalled();
    expect(onCancelCompose).toHaveBeenCalled();

    rerender(input({ editing: null, onSaveEdit, onCancelCompose, onSendMessage }));
    expect(box().value).toBe('bản nháp');
  });

  it('a refused edit shows the server message and keeps the text', async () => {
    const onSaveEdit = vi.fn().mockRejectedValue(new Error('Chỉ sửa được tin nhắn trong 15 phút sau khi gửi'));
    const onCancelCompose = vi.fn();
    render(input({ editing: msg({ content: 'cũ' }), onSaveEdit, onCancelCompose }));
    type('mới');
    await act(async () => enter());
    expect(screen.getByText('Chỉ sửa được tin nhắn trong 15 phút sau khi gửi')).toBeTruthy();
    expect(box().value).toBe('mới');
    expect(onCancelCompose).not.toHaveBeenCalled();
  });

  it('empty text cannot be saved unless the message has files; the same text just leaves edit mode', async () => {
    const onSaveEdit = vi.fn().mockResolvedValue(undefined);
    const onCancelCompose = vi.fn();
    const { rerender } = render(input({ editing: msg({ content: 'cũ' }), onSaveEdit, onCancelCompose }));
    type('   ');
    expect((screen.getByRole('button', { name: 'Lưu tin nhắn' }) as HTMLButtonElement).disabled).toBe(true);
    type('cũ');
    await act(async () => enter());
    expect(onSaveEdit).not.toHaveBeenCalled();
    expect(onCancelCompose).toHaveBeenCalledTimes(1);

    const withFile = msg({ _id: 'm9', content: 'chú thích', attachments: [{ kind: 'image', url: 'u', name: 'a.png', bytes: 1 }] });
    rerender(input({ editing: withFile, onSaveEdit, onCancelCompose }));
    type('');
    expect((screen.getByRole('button', { name: 'Lưu tin nhắn' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => enter());
    expect(onSaveEdit).toHaveBeenCalledWith('m9', '');
  });
});
