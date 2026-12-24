// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttachmentGroup, Conversation, ConversationFile, PinnedMessage } from '@/types/conversation';
import type { AttachmentKind } from '@/types/message';

const { getFriends, jumpTo, listAttachments, socketHandlers } = vi.hoisted(() => ({
  getFriends: vi.fn(),
  jumpTo: vi.fn(),
  listAttachments: vi.fn(),
  socketHandlers: new Map<string, Set<(payload?: unknown) => void>>(),
}));
vi.mock('@/services/api/friend.service', () => ({ friendService: { getFriends } }));
vi.mock('@/services/api/conversation.service', () => ({ conversationService: { listAttachments } }));
vi.mock('@/services/socket/socket.service', () => ({
  socketService: {
    on: (event: string, handler: (payload?: unknown) => void) => {
      if (!socketHandlers.has(event)) socketHandlers.set(event, new Set());
      socketHandlers.get(event)!.add(handler);
    },
    off: (event: string, handler: (payload?: unknown) => void) => socketHandlers.get(event)?.delete(handler),
  },
}));
// The chat column is not under test here: list / composer / search are stubs
vi.mock('@/components/chat/MessageList', () => ({
  MessageList: ({ handleRef }: { handleRef: React.RefObject<unknown> }) => {
    (handleRef as React.MutableRefObject<unknown>).current = { jumpTo };
    return <div data-testid="message-list" />;
  },
}));
vi.mock('@/components/chat/ChatInput', () => ({ ChatInput: () => <div data-testid="chat-input" /> }));
vi.mock('@/components/chat/MessageSearch', () => ({ MessageSearch: () => <div data-testid="message-search" /> }));
vi.mock('@/components/chat/OfflineNotice', () => ({ OfflineNotice: () => null }));

import { ChatHeader } from '@/components/chat/ChatHeader';
import { ChatWindow } from '@/components/chat/ChatWindow';
import { ConversationInfoPanel } from '@/components/conversation/ConversationInfoPanel';
import type { GroupActions } from '@/components/conversation/GroupInfoPanel';

const pin = (messageId: string, preview: string, seq: number): PinnedMessage => ({
  messageId,
  seq,
  senderId: 'bob',
  preview,
  pinnedBy: 'me',
  pinnedAt: '2026-12-24T09:00:00.000Z',
});

const direct: Conversation = {
  _id: 'd1',
  type: 'direct',
  participants: [
    { _id: 'me', username: 'me' },
    { _id: 'bob', username: 'bob', displayName: 'Bob' },
  ],
  pins: [pin('m1', 'cũ nhất', 1), pin('m2', 'mới nhất', 2)],
};
const group = (owner = 'me'): Conversation => ({
  _id: 'g1',
  type: 'group',
  group: { name: 'Nhóm 7', createdBy: owner },
  participants: [
    { _id: 'me', username: 'me' },
    { _id: 'bob', username: 'bob', displayName: 'Bob' },
  ],
});
const groupActions = (): GroupActions => ({
  onRename: vi.fn().mockResolvedValue(undefined),
  onAddMembers: vi.fn().mockResolvedValue(undefined),
  onRemoveMember: vi.fn().mockResolvedValue(undefined),
  onTransferOwner: vi.fn().mockResolvedValue(undefined),
  onLeave: vi.fn().mockResolvedValue(undefined),
});

// matchMedia stub: `wide` decides whether the panel docks next to the chat
let wide = true;
const listeners = new Set<() => void>();
const setWide = (value: boolean) => {
  wide = value;
  act(() => listeners.forEach((l) => l()));
};

beforeEach(() => {
  wide = true;
  getFriends.mockReset().mockResolvedValue([{ _id: 'carol', username: 'carol', displayName: 'Carol' }]);
  jumpTo.mockReset();
  socketHandlers.clear();
  listAttachments.mockReset().mockResolvedValue({ items: [], hasMore: false });
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      get matches() {
        return query.includes('1280') ? wide : false;
      },
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    }))
  );
});
afterEach(() => {
  cleanup();
  listeners.clear();
  vi.unstubAllGlobals();
});

describe('ChatHeader buttons', () => {
  const header = (props: Partial<React.ComponentProps<typeof ChatHeader>> = {}) =>
    render(
      <ChatHeader
        conversation={direct}
        conversationName="Bob"
        partner={direct.participants[1]}
        currentUserId="me"
        onBackMobile={vi.fn()}
        onToggleSearch={vi.fn()}
        onStartCall={vi.fn()}
        onToggleInfo={vi.fn()}
        {...props}
      />
    );
  const names = () => screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));

  it('direct: search, voice call, video call, then the panel button (no bell)', () => {
    header();
    expect(names()).toEqual([
      'Quay lại danh sách',
      'Tìm trong cuộc trò chuyện',
      'Gọi thoại',
      'Gọi video',
      'Thông tin hội thoại',
    ]);
  });

  it('group: add members (when given), search, panel; no call buttons', () => {
    const onAddMembers = vi.fn();
    header({ conversation: group(), partner: null, conversationName: 'Nhóm 7', onAddMembers });
    expect(names()).toEqual(['Quay lại danh sách', 'Thêm thành viên', 'Tìm trong cuộc trò chuyện', 'Thông tin nhóm']);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thành viên' }));
    expect(onAddMembers).toHaveBeenCalled();
    cleanup();
    header({ conversation: group('bob'), partner: null, conversationName: 'Nhóm 7' });
    expect(screen.queryByRole('button', { name: 'Thêm thành viên' })).toBeNull();
  });

  it('the panel button shows whether the panel is open', () => {
    const onToggleInfo = vi.fn();
    header({ onToggleInfo, infoOpen: true });
    const button = screen.getByRole('button', { name: 'Thông tin hội thoại' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button);
    expect(onToggleInfo).toHaveBeenCalled();
  });
});

describe('ConversationInfoPanel', () => {
  const panel = (props: Partial<React.ComponentProps<typeof ConversationInfoPanel>> = {}) =>
    render(
      <ConversationInfoPanel
        conversation={direct}
        conversationName="Bob"
        partner={direct.participants[1]}
        currentUserId="me"
        layout="docked"
        onClose={vi.fn()}
        nameOf={(id) => (id === 'bob' ? 'Bob' : 'Bạn')}
        onOpenImage={vi.fn()}
        onJumpToMessage={vi.fn()}
        {...props}
      />
    );

  it('direct: name, status, quick actions (mute, search, video call)', () => {
    const onToggleMute = vi.fn();
    const onOpenSearch = vi.fn();
    const onStartVideoCall = vi.fn();
    panel({ onToggleMute, onOpenSearch, onStartVideoCall, onlineIds: new Set(['bob']) });
    expect(screen.getByRole('complementary', { name: 'Thông tin hội thoại' })).toBeTruthy();
    expect(screen.getByText('Đang hoạt động')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tắt thông báo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tìm tin nhắn' }));
    fireEvent.click(screen.getByRole('button', { name: 'Gọi video' }));
    expect(onToggleMute).toHaveBeenCalled();
    expect(onOpenSearch).toHaveBeenCalled();
    expect(onStartVideoCall).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Thêm thành viên' })).toBeNull();
  });

  it('muted: "Bật thông báo", pressed', () => {
    panel({ onToggleMute: vi.fn(), isMuted: true });
    expect(screen.getByRole('button', { name: 'Bật thông báo' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('a busy call disables "Gọi video"', () => {
    panel({ onStartVideoCall: vi.fn(), callDisabled: true });
    expect((screen.getByRole('button', { name: 'Gọi video' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('pins newest first: click jumps, "Bỏ ghim" unpins, a failure is shown', async () => {
    const onJumpToPin = vi.fn();
    const onUnpin = vi.fn().mockRejectedValue(new Error('Không thể bỏ ghim lúc này'));
    panel({ onJumpToPin, onUnpin });
    expect(screen.getByText('Tin nhắn đã ghim (2)')).toBeTruthy();
    const items = within(screen.getByRole('list', { name: 'Tin nhắn đã ghim' })).getAllByRole('listitem');
    expect(items[0].textContent).toContain('mới nhất');
    expect(items[1].textContent).toContain('cũ nhất');
    fireEvent.click(within(items[0]).getByText('mới nhất'));
    expect(onJumpToPin).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'm2' }));
    fireEvent.click(within(items[1]).getByRole('button', { name: 'Bỏ ghim' }));
    expect(onUnpin).toHaveBeenCalledWith('m1');
    expect(await screen.findByText('Không thể bỏ ghim lúc này')).toBeTruthy();
  });

  it('no pins: a short note', () => {
    panel({ conversation: { ...direct, pins: [] } });
    expect(screen.getByText('Chưa có tin nhắn nào được ghim.')).toBeTruthy();
  });

  it('a section folds and unfolds', () => {
    panel();
    const toggle = screen.getByRole('button', { name: /Tin nhắn đã ghim/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list', { name: 'Tin nhắn đã ghim' })).toBeNull();
  });

  it('group: title, members with count, "Rời nhóm"; owner gets "Thêm thành viên"', () => {
    const onRequestAdd = vi.fn();
    panel({ conversation: group(), partner: null, conversationName: 'Nhóm 7', groupActions: groupActions(), onRequestAdd });
    expect(screen.getByRole('complementary', { name: 'Thông tin nhóm' })).toBeTruthy();
    expect(screen.getByText('Thành viên nhóm (2)')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Rời nhóm/ })).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Thêm thành viên' })[0]);
    expect(onRequestAdd).toHaveBeenCalled();
    cleanup();
    panel({ conversation: group('bob'), partner: null, conversationName: 'Nhóm 7', groupActions: groupActions(), onRequestAdd });
    expect(screen.queryByRole('button', { name: 'Thêm thành viên' })).toBeNull();
  });

  it('an add request opens the friend picker', async () => {
    panel({ conversation: group(), partner: null, conversationName: 'Nhóm 7', groupActions: groupActions(), addRequest: 1 });
    expect(await screen.findByText('Carol')).toBeTruthy();
    expect(screen.getByText('Chọn bạn bè')).toBeTruthy();
    expect(getFriends).toHaveBeenCalledTimes(1);
  });

  it('overlay: a dialog; Escape and the backdrop close it, clicks inside do not', () => {
    const onClose = vi.fn();
    const { container } = panel({ layout: 'overlay', onClose });
    const dialog = screen.getByRole('dialog', { name: 'Thông tin hội thoại' });
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(container.firstChild as Element);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('docked: Escape does not close it', () => {
    const onClose = vi.fn();
    panel({ onClose });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('ChatWindow with the info panel', () => {
  const chat = (props: Partial<React.ComponentProps<typeof ChatWindow>> = {}) => {
    const base: React.ComponentProps<typeof ChatWindow> = {
      conversation: direct,
      conversationName: 'Bob',
      partner: direct.participants[1],
      messages: [],
      loadingMessages: false,
      onSendMessage: vi.fn(),
      onBackMobile: vi.fn(),
      currentUserId: 'me',
      messagesError: null,
      onRefreshMessages: vi.fn(),
      onUnpinMessage: vi.fn().mockResolvedValue(undefined),
    };
    const utils = render(<ChatWindow {...base} {...props} />);
    return { ...utils, rerender: (p: Partial<React.ComponentProps<typeof ChatWindow>>) => utils.rerender(<ChatWindow {...base} {...p} />) };
  };
  const toggle = () => screen.getByRole('button', { name: 'Thông tin hội thoại' });

  it('wide: docked and open at start; the button closes and reopens it, across conversations', () => {
    const { rerender } = chat();
    expect(screen.getByRole('complementary', { name: 'Thông tin hội thoại' })).toBeTruthy();
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggle());
    expect(screen.queryByRole('complementary', { name: 'Thông tin hội thoại' })).toBeNull();
    // Closed stays closed when another conversation opens
    rerender({ conversation: { ...direct, _id: 'd2' } });
    expect(screen.queryByRole('complementary', { name: 'Thông tin hội thoại' })).toBeNull();
    fireEvent.click(toggle());
    expect(screen.getByRole('complementary', { name: 'Thông tin hội thoại' })).toBeTruthy();
  });

  it('narrow: closed until asked, then a sheet that closes on a conversation switch', () => {
    wide = false;
    const { rerender } = chat();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(toggle());
    expect(screen.getByRole('dialog', { name: 'Thông tin hội thoại' })).toBeTruthy();
    rerender({ conversation: { ...direct, _id: 'd2' } });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('becoming wide turns an open sheet into the docked panel', () => {
    wide = false;
    chat();
    fireEvent.click(toggle());
    expect(screen.getByRole('dialog')).toBeTruthy();
    setWide(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Thông tin hội thoại' })).toBeTruthy();
    // Back to narrow: the sheet stays closed
    setWide(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a pin in the sheet jumps in the chat and closes the sheet', () => {
    wide = false;
    chat();
    fireEvent.click(toggle());
    fireEvent.click(screen.getByText('mới nhất'));
    expect(jumpTo).toHaveBeenCalledWith('m2', 2, 'Không tìm thấy tin nhắn');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('"Tìm tin nhắn" opens the search bar', () => {
    chat();
    fireEvent.click(screen.getByRole('button', { name: 'Tìm tin nhắn' }));
    expect(screen.getByTestId('message-search')).toBeTruthy();
  });

  it('group owner: the header "Thêm thành viên" opens the panel at the friend picker', async () => {
    chat({ conversation: group(), partner: null, conversationName: 'Nhóm 7', groupActions: groupActions() });
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin nhóm' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thành viên' }));
    expect(screen.getByRole('complementary', { name: 'Thông tin nhóm' })).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Carol')).toBeTruthy());
  });

  it('a member who is not the owner has no "Thêm thành viên" in the header', () => {
    chat({ conversation: group('bob'), partner: null, conversationName: 'Nhóm 7', groupActions: groupActions() });
    expect(screen.queryByRole('button', { name: 'Thêm thành viên' })).toBeNull();
  });
});

describe('Files in the info panel', () => {
  const file = (seq: number, kind: AttachmentKind, name: string): ConversationFile => ({
    messageId: `m${seq}`,
    seq,
    senderId: 'bob',
    createdAt: '2026-12-24T09:00:00.000Z',
    attachment: { kind, url: `https://res.cloudinary.com/demo/${name}`, name, bytes: 1_300_000 },
  });
  const answer = (pages: Partial<Record<AttachmentGroup, { items: ConversationFile[]; hasMore: boolean; oldestSeq?: number }[]>>) => {
    const left = { media: [...(pages.media ?? [])], file: [...(pages.file ?? [])] };
    listAttachments.mockImplementation(async (_id: string, kind: AttachmentGroup) => left[kind].shift() ?? { items: [], hasMore: false });
  };
  const panel = (props: Partial<React.ComponentProps<typeof ConversationInfoPanel>> = {}) =>
    render(
      <ConversationInfoPanel
        conversation={{ ...direct, pins: [] }}
        conversationName="Bob"
        partner={direct.participants[1]}
        currentUserId="me"
        layout="docked"
        onClose={vi.fn()}
        nameOf={() => 'Bob'}
        onOpenImage={vi.fn()}
        onJumpToMessage={vi.fn()}
        {...props}
      />
    );
  const emit = (event: string, payload: unknown) =>
    act(() => socketHandlers.get(event)?.forEach((h) => h(payload)));

  it('reads both lists of this conversation; empty lists say so', async () => {
    panel();
    expect(await screen.findByText('Chưa có ảnh hoặc video nào.')).toBeTruthy();
    expect(screen.getByText('Chưa có tệp nào.')).toBeTruthy();
    expect(listAttachments).toHaveBeenCalledWith('d1', 'media');
    expect(listAttachments).toHaveBeenCalledWith('d1', 'file');
  });

  it('images open the viewer, videos jump to their message, files are download links', async () => {
    answer({
      media: [{ items: [file(5, 'video', 'clip.mp4'), file(3, 'image', 'a.jpg')], hasMore: false, oldestSeq: 3 }],
      file: [{ items: [file(4, 'file', 'BaoCao.pdf')], hasMore: false, oldestSeq: 4 }],
    });
    const onOpenImage = vi.fn();
    const onJumpToMessage = vi.fn();
    panel({ onOpenImage, onJumpToMessage });
    fireEvent.click(await screen.findByRole('button', { name: 'Xem ảnh a.jpg' }));
    expect(onOpenImage).toHaveBeenCalledWith('https://res.cloudinary.com/demo/a.jpg', 'a.jpg');
    fireEvent.click(screen.getByRole('button', { name: 'Mở video clip.mp4' }));
    expect(onJumpToMessage).toHaveBeenCalledWith('m5', 5);
    const link = screen.getByRole('link', { name: /BaoCao\.pdf/ });
    expect(link.getAttribute('href')).toBe('https://res.cloudinary.com/demo/BaoCao.pdf');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.textContent).toContain('1.2 MB');
    // Nothing more to see: no "Xem tất cả"
    expect(screen.queryByRole('button', { name: 'Xem tất cả' })).toBeNull();
  });

  it('a file URL that is not a stored Cloudinary file is never linked or shown', async () => {
    answer({
      media: [{ items: [{ ...file(2, 'image', 'x.jpg'), attachment: { kind: 'image', url: 'javascript:alert(1)', name: 'x.jpg', bytes: 1 } }], hasMore: false, oldestSeq: 2 }],
      file: [{ items: [{ ...file(1, 'file', 'x.pdf'), attachment: { kind: 'file', url: 'https://evil.example/x.pdf', name: 'x.pdf', bytes: 1 } }], hasMore: false, oldestSeq: 1 }],
    });
    const { container } = panel();
    await screen.findByText('x.pdf');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a[href]')).toBeNull();
  });

  it('"Xem tất cả" shows every file and pages older ones with beforeSeq', async () => {
    const many = Array.from({ length: 9 }, (_, i) => file(40 - i, 'image', `${i}.jpg`));
    answer({
      media: [
        { items: many, hasMore: true, oldestSeq: 32 },
        { items: [file(10, 'image', 'old.jpg')], hasMore: false, oldestSeq: 10 },
      ],
    });
    panel();
    // The section shows 8 of them
    await screen.findByRole('button', { name: 'Xem ảnh 0.jpg' });
    expect(screen.queryByRole('button', { name: 'Xem ảnh 8.jpg' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Xem tất cả' })[0]);
    expect(screen.getByRole('heading', { name: 'Ảnh/Video' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xem ảnh 8.jpg' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tải thêm' }));
    expect(await screen.findByRole('button', { name: 'Xem ảnh old.jpg' })).toBeTruthy();
    expect(listAttachments).toHaveBeenLastCalledWith('d1', 'media', 32);
    expect(screen.queryByRole('button', { name: 'Tải thêm' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại thông tin' }));
    expect(screen.getByText('Tin nhắn đã ghim')).toBeTruthy();
  });

  it('a new message with files shows at the top; a revoke removes it; other conversations are ignored', async () => {
    answer({ media: [{ items: [file(3, 'image', 'a.jpg')], hasMore: false, oldestSeq: 3 }] });
    panel();
    await screen.findByRole('button', { name: 'Xem ảnh a.jpg' });
    const message = {
      _id: 'm9',
      conversationId: 'd1',
      senderId: 'bob',
      seq: 9,
      createdAt: '2026-12-24T10:00:00.000Z',
      attachments: [
        { kind: 'image', url: 'https://res.cloudinary.com/demo/new.jpg', name: 'new.jpg', bytes: 1 },
        { kind: 'file', url: 'https://res.cloudinary.com/demo/new.pdf', name: 'new.pdf', bytes: 1 },
      ],
    };
    emit('message:new', { message });
    emit('message:new', { message: { ...message, _id: 'x1', conversationId: 'other' } });
    const grid = screen.getByRole('list', { name: 'Ảnh và video' });
    expect(within(grid).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Xem ảnh new.jpg',
      'Xem ảnh a.jpg',
    ]);
    expect(screen.getByRole('link', { name: /new\.pdf/ })).toBeTruthy();
    // The same message again (another tab, a re-read): once
    emit('message:new', { message });
    expect(within(grid).getAllByRole('button')).toHaveLength(2);
    emit('message:revoked', { messageId: 'm9', conversationId: 'd1', content: 'Tin nhắn đã thu hồi', isRevoked: true });
    expect(screen.queryByRole('button', { name: 'Xem ảnh new.jpg' })).toBeNull();
    expect(screen.queryByRole('link', { name: /new\.pdf/ })).toBeNull();
  });

  it('a failed read shows the error and "Thử lại" reads again', async () => {
    listAttachments.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ items: [], hasMore: false });
    panel();
    expect(await screen.findByText('Không thể tải danh sách tệp')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('Chưa có ảnh hoặc video nào.')).toBeTruthy();
  });

  it('a reconnect reads the first page again (a file revoked while offline drops out)', async () => {
    answer({
      media: [
        { items: [file(5, 'image', 'gone.jpg'), file(3, 'image', 'a.jpg')], hasMore: false, oldestSeq: 3 },
        { items: [file(3, 'image', 'a.jpg')], hasMore: false, oldestSeq: 3 },
      ],
    });
    panel();
    await screen.findByRole('button', { name: 'Xem ảnh gone.jpg' });
    emit('connect', undefined);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Xem ảnh gone.jpg' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Xem ảnh a.jpg' })).toBeTruthy();
  });

  it('ChatWindow: a video in the sheet jumps in the chat and closes the sheet', async () => {
    wide = false;
    answer({ media: [{ items: [file(5, 'video', 'clip.mp4')], hasMore: false, oldestSeq: 5 }] });
    render(
      <ChatWindow
        conversation={{ ...direct, pins: [] }}
        conversationName="Bob"
        partner={direct.participants[1]}
        messages={[]}
        loadingMessages={false}
        onSendMessage={vi.fn()}
        onBackMobile={vi.fn()}
        currentUserId="me"
        messagesError={null}
        onRefreshMessages={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin hội thoại' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở video clip.mp4' }));
    expect(jumpTo).toHaveBeenCalledWith('m5', 5, 'Không tìm thấy tin nhắn');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('ChatWindow: the friend picker request', () => {
  it('closing the panel drops it: the next opening shows the panel without the picker', async () => {
    render(
      <ChatWindow
        conversation={group()}
        conversationName="Nhóm 7"
        partner={null}
        messages={[]}
        loadingMessages={false}
        onSendMessage={vi.fn()}
        onBackMobile={vi.fn()}
        currentUserId="me"
        messagesError={null}
        onRefreshMessages={vi.fn()}
        groupActions={groupActions()}
      />
    );
    const header = within(screen.getByRole('banner'));
    fireEvent.click(header.getByRole('button', { name: 'Thêm thành viên' }));
    expect(await screen.findByText('Chọn bạn bè')).toBeTruthy();
    fireEvent.click(header.getByRole('button', { name: 'Thông tin nhóm' }));
    fireEvent.click(header.getByRole('button', { name: 'Thông tin nhóm' }));
    expect(screen.getByRole('complementary', { name: 'Thông tin nhóm' })).toBeTruthy();
    expect(screen.queryByText('Chọn bạn bè')).toBeNull();
  });
});
