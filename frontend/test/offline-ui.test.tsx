// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '@/types/conversation';
import type { Message } from '@/types/message';

const { post, setToken, clear } = vi.hoisted(() => ({
  post: vi.fn<(url: string) => Promise<unknown>>(),
  setToken: vi.fn(),
  clear: vi.fn<() => Promise<void>>(),
}));
vi.mock('@/services/api/api', () => ({ api: { post }, setToken, refreshToken: vi.fn() }));
vi.mock('@/lib/outbox-store', () => ({ outboxStore: { clear } }));

import { MessageBubble } from '@/components/chat/MessageBubble';
import { OfflineNotice } from '@/components/chat/OfflineNotice';
import { authService } from '@/services/api/auth.service';

const conversation: Conversation = { _id: 'c1', type: 'direct', participants: [{ _id: 'me', username: 'me' }] };
const failed: Message = {
  _id: 'pending:k1',
  clientMsgId: 'k1',
  conversationId: 'c1',
  senderId: 'me',
  content: 'chưa gửi',
  createdAt: new Date().toISOString(),
  status: 'failed',
};
const setOnline = (online: boolean) => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
};

beforeEach(() => {
  vi.clearAllMocks();
  setOnline(true);
});
afterEach(cleanup);

describe('failed message', () => {
  it('"Gửi lại" and "Xóa" act on that message', () => {
    const onRetryMessage = vi.fn();
    const onDiscardMessage = vi.fn();
    render(
      <MessageBubble
        msg={failed}
        conversation={conversation}
        currentUserId="me"
        onOpenImage={vi.fn()}
        onRetryMessage={onRetryMessage}
        onDiscardMessage={onDiscardMessage}
      />
    );
    fireEvent.click(screen.getByText('Gửi lại'));
    expect(onRetryMessage).toHaveBeenCalledWith('k1');
    fireEvent.click(screen.getByRole('button', { name: 'Xóa tin nhắn chưa gửi' }));
    expect(onDiscardMessage).toHaveBeenCalledWith('k1');
  });

  it('no "Xóa" while it is still sending', () => {
    render(
      <MessageBubble
        msg={{ ...failed, status: 'sending' }}
        conversation={conversation}
        currentUserId="me"
        onOpenImage={vi.fn()}
        onDiscardMessage={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Xóa tin nhắn chưa gửi' })).toBeNull();
  });
});

describe('OfflineNotice', () => {
  it('shows while the browser is offline, and goes away when it is back', () => {
    render(<OfflineNotice />);
    expect(screen.queryByRole('status')).toBeNull();
    act(() => setOnline(false));
    expect(screen.getByRole('status').textContent).toContain('Đang ngoại tuyến');
    act(() => setOnline(true));
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('sign-out', () => {
  it('clears the unsent messages of this browser, also when the request fails', async () => {
    const replace = vi.fn();
    vi.stubGlobal('location', { ...window.location, replace });
    post.mockRejectedValueOnce(new Error('Network Error'));
    await authService.logout();
    expect(setToken).toHaveBeenCalledWith(null);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith('/auth/login');
    vi.unstubAllGlobals();
  });
});
