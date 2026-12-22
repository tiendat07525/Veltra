// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '@/types/conversation';

const { getConversations, pinMessage, unpinMessage, handlers } = vi.hoisted(() => ({
  getConversations: vi.fn<() => Promise<Conversation[]>>(),
  pinMessage: vi.fn<(c: string, m: string) => Promise<Conversation>>(),
  unpinMessage: vi.fn<(c: string, m: string) => Promise<Conversation>>(),
  handlers: new Map<string, (payload?: unknown) => void>(),
}));
vi.mock('@/services/api/conversation.service', () => ({
  conversationService: { getConversations, pinMessage, unpinMessage },
}));
vi.mock('@/services/socket/socket.service', () => ({
  socketService: {
    on: (event: string, handler: (payload?: unknown) => void) => handlers.set(event, handler),
    off: (event: string) => handlers.delete(event),
  },
}));

import { useConversations } from '@/hooks/use-conversations';

const pinOf = (messageId: string) => ({
  messageId,
  seq: 3,
  senderId: 'bob',
  preview: 'hẹn 7 giờ',
  pinnedBy: 'me',
  pinnedAt: '2026-12-22T09:00:00.000Z',
});
const conv = (pins?: ReturnType<typeof pinOf>[], lastSeq = 3): Conversation => ({
  _id: 'c1',
  type: 'group',
  participants: [],
  lastSeq,
  ...(pins ? { pins } : {}),
});

beforeEach(() => {
  vi.clearAllMocks();
  handlers.clear();
});
afterEach(cleanup);

describe('useConversations: pin / unpin', () => {
  it('applies the conversation the server answers with', async () => {
    getConversations.mockResolvedValueOnce([conv()]);
    const { result } = renderHook(() => useConversations(true, 'me'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    pinMessage.mockResolvedValueOnce(conv([pinOf('m3')], 4));
    await act(() => result.current.pinMessage('c1', 'm3'));
    expect(pinMessage).toHaveBeenCalledWith('c1', 'm3');
    expect(result.current.allConversations[0].pins).toEqual([pinOf('m3')]);

    unpinMessage.mockResolvedValueOnce(conv([], 4));
    await act(() => result.current.unpinMessage('c1', 'm3'));
    expect(unpinMessage).toHaveBeenCalledWith('c1', 'm3');
    expect(result.current.allConversations[0].pins).toEqual([]);
  });

  it('a refusal rejects and changes nothing', async () => {
    getConversations.mockResolvedValueOnce([conv([pinOf('m1')])]);
    const { result } = renderHook(() => useConversations(true, 'me'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    const before = result.current.allConversations;
    pinMessage.mockRejectedValueOnce({ response: { status: 400 } });
    await expect(act(() => result.current.pinMessage('c1', 'm2'))).rejects.toEqual({ response: { status: 400 } });
    expect(result.current.allConversations).toBe(before);
  });

  it('a conversation:updated from another member brings the new pins', async () => {
    getConversations.mockResolvedValueOnce([conv()]);
    const { result } = renderHook(() => useConversations(true, 'me'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => handlers.get('conversation:updated')!({ conversation: conv([pinOf('m3')], 4) }));
    expect(result.current.allConversations[0].pins).toEqual([pinOf('m3')]);
  });
});
