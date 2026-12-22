// @vitest-environment happy-dom
import React, { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, PinnedMessage } from '@/types/conversation';
import type { Message } from '@/types/message';

const { searchMessages } = vi.hoisted(() => ({ searchMessages: vi.fn() }));
vi.mock('@/services/api/conversation.service', () => ({ conversationService: { searchMessages } }));

import { PinBar } from '@/components/chat/PinBar';
import { MessageSearch } from '@/components/chat/MessageSearch';
import { MessageBubble } from '@/components/chat/MessageBubble';
import { MessageList, MessageListHandle } from '@/components/chat/MessageList';
import { ChatHeader } from '@/components/chat/ChatHeader';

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
  senderId: 'bob',
  content: 'xin chào',
  seq: 1,
  createdAt: new Date().toISOString(),
  ...over,
});
const pin = (messageId: string, preview: string, seq?: number): PinnedMessage => ({
  messageId,
  seq,
  senderId: 'bob',
  preview,
  pinnedBy: 'me',
  pinnedAt: '2026-12-22T09:00:00.000Z',
});
const nameOf = (id: string) => (id === 'me' ? 'Bạn' : 'Bob');

let scrolled: Element[] = [];
let behaviors: (ScrollBehavior | undefined)[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  scrolled = [];
  behaviors = [];
  Element.prototype.scrollIntoView = function (this: Element, options?: boolean | ScrollIntoViewOptions) {
    scrolled.push(this);
    behaviors.push(typeof options === 'object' ? options.behavior : undefined);
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PinBar', () => {
  it('shows the newest pin; the list jumps and unpins', async () => {
    const onJump = vi.fn();
    const onUnpin = vi.fn(async () => undefined);
    render(<PinBar pins={[pin('m1', 'cũ', 1), pin('m2', 'mới', 2)]} nameOf={nameOf} onJump={onJump} onUnpin={onUnpin} />);

    fireEvent.click(screen.getByRole('button', { name: 'Tin đã ghim của Bob: mới' }));
    expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'm2', seq: 2 }));

    fireEvent.click(screen.getByRole('button', { name: /2 tin đã ghim/ }));
    const list = screen.getByRole('list', { name: 'Tin nhắn đã ghim' });
    // Newest first
    expect(Array.from(list.querySelectorAll('li')).map((li) => li.textContent)).toEqual([
      'BobmớiBỏ ghim',
      'BobcũBỏ ghim',
    ]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Bỏ ghim' })[1]);
    await waitFor(() => expect(onUnpin).toHaveBeenCalledWith('m1'));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('list', { name: 'Tin nhắn đã ghim' })).toBeNull();
  });

  it('shows a failed unpin; renders nothing without pins', async () => {
    const onUnpin = vi.fn(async () => {
      throw new Error('Không thể bỏ ghim');
    });
    const { container, rerender } = render(<PinBar pins={[pin('m1', 'a')]} nameOf={nameOf} onJump={vi.fn()} onUnpin={onUnpin} />);
    expect(screen.queryByRole('button', { name: /tin đã ghim$/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ ghim tin nhắn này' }));
    expect(await screen.findByText('Không thể bỏ ghim')).toBeTruthy();

    rerender(<PinBar pins={[]} nameOf={nameOf} onJump={vi.fn()} onUnpin={onUnpin} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows the preview as text, never HTML', () => {
    render(<PinBar pins={[pin('m1', '<img src=x onerror=alert(1)>')]} nameOf={nameOf} onJump={vi.fn()} onUnpin={vi.fn()} />);
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText(/<img src=x/)).toBeTruthy();
  });
});

describe('MessageSearch', () => {
  const hit = (id: string, seq: number, content: string, extra: object = {}) => ({
    _id: id,
    seq,
    senderId: 'bob',
    content,
    type: 'text',
    attachmentCount: 0,
    createdAt: '2026-12-22T09:00:00.000Z',
    ...extra,
  });
  const panel = (onJump = vi.fn(), onClose = vi.fn()) =>
    render(<MessageSearch conversationId="c1" nameOf={nameOf} onJump={onJump} onClose={onClose} />);
  const type = (text: string) =>
    fireEvent.change(screen.getByRole('searchbox', { name: 'Tìm trong cuộc trò chuyện' }), { target: { value: text } });

  it('asks once typing pauses, marks the match, pages with "Xem thêm" and jumps', async () => {
    vi.useFakeTimers();
    searchMessages
      .mockResolvedValueOnce({ messages: [hit('m9', 9, 'Hẹn gặp lại'), hit('m7', 7, 'gặp sau', { attachmentCount: 2 })], hasMore: true })
      .mockResolvedValueOnce({ messages: [hit('m3', 3, 'GẶP nhé')], hasMore: false });
    const onJump = vi.fn();
    panel(onJump);

    type('g');
    type('gap');
    await act(async () => vi.advanceTimersByTime(299));
    expect(searchMessages).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    expect(searchMessages).toHaveBeenCalledTimes(1);
    expect(searchMessages).toHaveBeenCalledWith('c1', 'gap', undefined);

    expect(Array.from(document.querySelectorAll('mark')).map((m) => m.textContent)).toEqual(['gặp', 'gặp']);
    expect(screen.getByText(/2 tệp/)).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Xem thêm' })));
    expect(searchMessages).toHaveBeenLastCalledWith('c1', 'gap', 7);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Xem thêm' })).toBeNull();

    fireEvent.click(screen.getByText('nhé').closest('button')!);
    expect(onJump).toHaveBeenCalledWith('m3', 3);
  });

  it('drops an answer to an older query', async () => {
    vi.useFakeTimers();
    let answerOld!: (v: unknown) => void;
    searchMessages
      .mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)))
      .mockResolvedValueOnce({ messages: [hit('m2', 2, 'mới')], hasMore: false });
    panel();
    type('cũ');
    await act(async () => vi.advanceTimersByTime(300));
    type('mới');
    await act(async () => vi.advanceTimersByTime(300));
    await act(async () => answerOld({ messages: [hit('m1', 1, 'cũ')], hasMore: false }));
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('mới')]);
  });

  it('says when nothing matches, shows the server error, and closes on Escape', async () => {
    vi.useFakeTimers();
    searchMessages
      .mockResolvedValueOnce({ messages: [], hasMore: false })
      .mockRejectedValueOnce({ response: { data: { message: 'Từ khóa tìm kiếm không hợp lệ' } } });
    const onClose = vi.fn();
    panel(vi.fn(), onClose);
    type('xyz');
    await act(async () => vi.advanceTimersByTime(300));
    expect(screen.getByText('Không có tin nhắn nào khớp')).toBeTruthy();
    type('abc');
    await act(async () => vi.advanceTimersByTime(300));
    expect(screen.getByText('Từ khóa tìm kiếm không hợp lệ')).toBeTruthy();

    // Clearing the box clears the results without asking
    type('');
    await act(async () => vi.advanceTimersByTime(300));
    expect(searchMessages).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Không có tin nhắn nào khớp')).toBeNull();

    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('MessageBubble: pin', () => {
  const bubble = (m: Message, extra: Partial<React.ComponentProps<typeof MessageBubble>> = {}) =>
    render(<MessageBubble msg={m} conversation={conversation} currentUserId="me" onOpenImage={vi.fn()} {...extra} />);

  it('"Ghim" / "Bỏ ghim" by pinned state, on others\' messages and call records too', async () => {
    const onTogglePin = vi.fn(async () => undefined);
    bubble(msg(), { onTogglePin });
    fireEvent.click(screen.getByRole('button', { name: 'Ghim tin nhắn' }));
    await waitFor(() => expect(onTogglePin).toHaveBeenCalledWith(expect.objectContaining({ _id: 'm1' }), false));
    cleanup();

    bubble(msg({ type: 'call', call: { media: 'audio', status: 'completed', durationSec: 5 } }), {
      onTogglePin,
      pinned: true,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ ghim tin nhắn' }));
    await waitFor(() => expect(onTogglePin).toHaveBeenLastCalledWith(expect.objectContaining({ _id: 'm1' }), true));
  });

  it('no pin action on revoked, unsent or system messages, or without a handler', () => {
    const onTogglePin = vi.fn(async () => undefined);
    for (const m of [
      msg({ isRevoked: true, content: 'Tin nhắn đã thu hồi' }),
      msg({ _id: '', status: 'sending', clientMsgId: 'x' }),
      msg({ type: 'system', content: 'Bob đã ghim một tin nhắn' }),
    ]) {
      bubble(m, { onTogglePin });
      expect(screen.queryByRole('button', { name: 'Ghim tin nhắn' })).toBeNull();
      cleanup();
    }
    bubble(msg());
    expect(screen.queryByRole('button', { name: 'Ghim tin nhắn' })).toBeNull();
  });

  it('shows a refused pin under the bubble', async () => {
    const onTogglePin = vi.fn(async () => {
      throw new Error('Chỉ ghim được tối đa 5 tin nhắn, hãy bỏ ghim bớt');
    });
    bubble(msg(), { onTogglePin });
    fireEvent.click(screen.getByRole('button', { name: 'Ghim tin nhắn' }));
    expect(await screen.findByText('Chỉ ghim được tối đa 5 tin nhắn, hãy bỏ ghim bớt')).toBeTruthy();
  });
});

describe('MessageList: jump handle', () => {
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

  it('scrolls to a held message, reads older pages for one not held, and says when it is nowhere', () => {
    const handle = createRef<MessageListHandle>();
    const onLoadMore = vi.fn();
    const { container, rerender } = render(
      list([msg({ _id: 'm5', seq: 5 }), msg({ _id: 'm6', seq: 6 })], { handleRef: handle, hasMoreMessages: true, onLoadMore })
    );
    scrolled = [];
    act(() => handle.current!.jumpTo('m5', 5, 'Không tìm thấy tin nhắn'));
    expect(scrolled).toContain(container.querySelector('[data-message-id="m5"]'));

    onLoadMore.mockClear();
    act(() => handle.current!.jumpTo('m2', 2, 'Không tìm thấy tin nhắn'));
    expect(onLoadMore).toHaveBeenCalled();
    rerender(list([msg({ _id: 'm4', seq: 4 }), msg({ _id: 'm5', seq: 5 }), msg({ _id: 'm6', seq: 6 })], { handleRef: handle }));
    expect(screen.getByRole('status').textContent).toBe('Không tìm thấy tin nhắn');
  });

  it('scrolls smoothly to a held message, at once to one found on an older page', () => {
    const handle = createRef<MessageListHandle>();
    const { container, rerender } = render(
      list([msg({ _id: 'm60', seq: 60 })], { handleRef: handle, hasMoreMessages: true, onLoadMore: vi.fn() })
    );
    scrolled = [];
    behaviors = [];
    act(() => handle.current!.jumpTo('m60', 60));
    expect(behaviors).toEqual(['smooth']);

    act(() => handle.current!.jumpTo('m3', 3));
    behaviors = [];
    scrolled = [];
    rerender(list([msg({ _id: 'm3', seq: 3 }), msg({ _id: 'm60', seq: 60 })], { handleRef: handle }));
    expect(scrolled).toEqual([container.querySelector('[data-message-id="m3"]')]);
    expect(behaviors).toEqual(['instant']);
  });

  it('passes the pinned state to each bubble', () => {
    render(
      list([msg({ _id: 'm5', seq: 5 }), msg({ _id: 'm6', seq: 6 })], {
        pinnedIds: new Set(['m6']),
        onTogglePin: vi.fn(async () => undefined),
      })
    );
    expect(screen.getAllByRole('button', { name: 'Ghim tin nhắn' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Bỏ ghim tin nhắn' })).toHaveLength(1);
  });
});

describe('ChatHeader: last seen and search', () => {
  const direct: Conversation = {
    _id: 'd1',
    type: 'direct',
    participants: [
      { _id: 'me', username: 'me' },
      { _id: 'bob', username: 'bob', lastSeenAt: null },
    ],
  };
  const header = (props: Partial<React.ComponentProps<typeof ChatHeader>> = {}) =>
    render(
      <ChatHeader
        conversation={direct}
        conversationName="Bob"
        partner={direct.participants[1]}
        currentUserId="me"
        onBackMobile={vi.fn()}
        {...props}
      />
    );

  it('"Hoạt động N phút trước" from the newer of the list time and the socket time', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-22T10:00:00.000Z') });
    header({ partner: { ...direct.participants[1], lastSeenAt: '2026-12-22T09:00:00.000Z' } });
    expect(screen.getByText('Hoạt động 1 giờ trước')).toBeTruthy();
    cleanup();

    header({
      partner: { ...direct.participants[1], lastSeenAt: '2026-12-22T09:00:00.000Z' },
      lastSeenById: { bob: '2026-12-22T09:55:00.000Z' },
    });
    expect(screen.getByText('Hoạt động 5 phút trước')).toBeTruthy();
    // Moves on by itself
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText('Hoạt động 6 phút trước')).toBeTruthy();
  });

  it('"Đang hoạt động" when online, "Ngoại tuyến" when unknown, nothing of it in groups', () => {
    header({ onlineIds: new Set(['bob']), lastSeenById: { bob: new Date().toISOString() } });
    expect(screen.getByText('Đang hoạt động')).toBeTruthy();
    cleanup();
    header();
    expect(screen.getByText('Ngoại tuyến')).toBeTruthy();
    cleanup();
    header({ conversation, partner: null, conversationName: 'Nhóm', lastSeenById: { bob: new Date().toISOString() } });
    expect(screen.getByText('2 thành viên')).toBeTruthy();
    expect(screen.queryByText(/Hoạt động/)).toBeNull();
  });

  it('the search button toggles the panel', () => {
    const onToggleSearch = vi.fn();
    header({ onToggleSearch, searchOpen: true });
    const button = screen.getByRole('button', { name: 'Tìm trong cuộc trò chuyện' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button);
    expect(onToggleSearch).toHaveBeenCalled();
  });
});
