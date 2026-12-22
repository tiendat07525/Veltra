// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@/types/message';

type SendResult = { success: boolean; message: string; data?: Message };

const { sendMessage, upload, classifyFile } = vi.hoisted(() => ({
  sendMessage: vi.fn<(p: { clientMsgId: string; content?: string; conversationId?: string; replyToMessageId?: string }) => Promise<SendResult>>(),
  upload: vi.fn<() => Promise<{ publicId: string }>>(),
  classifyFile: vi.fn<() => { ok: boolean; kind?: string }>(() => ({ ok: false })),
}));
vi.mock('@/services/api/message.service', () => ({ messageService: { sendMessage } }));
vi.mock('@/services/api/attachment.service', () => ({ attachmentService: { upload }, classifyFile }));

import { useOutbox } from '@/hooks/use-outbox';
import { outboxStore, PENDING_TTL_MS, resetOutboxStoreForTests, StoredPending } from '@/lib/outbox-store';

const MIN = 60 * 1000;
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });
const networkError = () => new Error('Network Error');
const stored = (clientMsgId: string, over: Partial<Message> = {}): SendResult => ({
  success: true,
  message: 'ok',
  data: { _id: `s-${clientMsgId}`, clientMsgId, conversationId: 'c1', senderId: 'me', seq: 9, createdAt: '2026-12-22T00:00:00.000Z', ...over },
});
const record = (over: Partial<StoredPending> = {}): StoredPending => ({
  clientMsgId: '0190a000-0000-7000-8000-000000000001',
  userId: 'me',
  conversationId: 'c1',
  content: 'còn chờ',
  files: [],
  createdAt: '2026-12-22T00:00:00.000Z',
  queuedAt: Date.now(),
  ...over,
});
const setOnline = (online: boolean) => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  if (online) window.dispatchEvent(new Event('online'));
};

const onStored = vi.fn();
const render = (userId: string | null = 'me') =>
  renderHook(({ user }) => useOutbox(onStored, user), { initialProps: { user: userId } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  // A fresh, empty database for every test
  globalThis.indexedDB = new IDBFactory();
  resetOutboxStoreForTests();
  setOnline(true);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('outboxStore', () => {
  it('keeps records per user, oldest first, and removes / clears them', async () => {
    await outboxStore.put(record({ clientMsgId: 'b', queuedAt: 2 }));
    await outboxStore.put(record({ clientMsgId: 'a', queuedAt: 1 }));
    await outboxStore.put(record({ clientMsgId: 'x', userId: 'other' }));
    expect((await outboxStore.list('me')).map((r) => r.clientMsgId)).toEqual(['a', 'b']);
    await outboxStore.remove('a');
    expect((await outboxStore.list('me')).map((r) => r.clientMsgId)).toEqual(['b']);
    await outboxStore.clear();
    expect(await outboxStore.list('me')).toEqual([]);
    expect(await outboxStore.list('other')).toEqual([]);
  });

  it('does nothing (and never throws) without IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);
    resetOutboxStoreForTests();
    await expect(outboxStore.put(record())).resolves.toBeUndefined();
    await expect(outboxStore.list('me')).resolves.toEqual([]);
    await expect(outboxStore.clear()).resolves.toBeUndefined();
  });
});

describe('useOutbox: kept across reloads', () => {
  it('writes a sent message to IndexedDB and removes it once it is stored', async () => {
    let answer!: (r: SendResult) => void;
    sendMessage.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { result } = render();
    act(() => result.current.send('c1', 'me', '  xin chào ', [], { messageId: 'q1', senderId: 'u2', preview: 'gốc' }));
    const id = result.current.outbox[0].clientMsgId!;

    await waitFor(async () => expect(await outboxStore.list('me')).toHaveLength(1));
    expect((await outboxStore.list('me'))[0]).toMatchObject({
      clientMsgId: id,
      userId: 'me',
      conversationId: 'c1',
      content: 'xin chào',
      replyTo: { messageId: 'q1', preview: 'gốc' },
    });

    await act(async () => answer(stored(id)));
    expect(result.current.outbox).toEqual([]);
    expect(await outboxStore.list('me')).toEqual([]);
    expect(onStored).toHaveBeenCalledWith(expect.objectContaining({ clientMsgId: id }));
  });

  it('sends what this user left unsent again after a reload, with the same clientMsgId', async () => {
    const row = record();
    await outboxStore.put(row);
    await outboxStore.put(record({ clientMsgId: 'someone-else', userId: 'other' }));
    sendMessage.mockResolvedValueOnce(stored(row.clientMsgId));

    const { result } = render();

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ clientMsgId: row.clientMsgId, conversationId: 'c1', content: 'còn chờ' })
    );
    await waitFor(() => expect(result.current.outbox).toEqual([]));
    expect(await outboxStore.list('me')).toEqual([]);
    // Another account's message on this browser is never shown or sent
    expect(await outboxStore.list('other')).toHaveLength(1);
  });

  it('shows a message older than 15 minutes as failed and does not send it by itself', async () => {
    const row = record({ queuedAt: Date.now() - PENDING_TTL_MS - MIN });
    await outboxStore.put(row);
    const { result } = render();

    await waitFor(() => expect(result.current.outbox).toHaveLength(1));
    expect(result.current.outbox[0]).toMatchObject({ clientMsgId: row.clientMsgId, status: 'failed', content: 'còn chờ' });
    expect(sendMessage).not.toHaveBeenCalled();

    // "Gửi lại" sends it, for another 15 minutes
    sendMessage.mockResolvedValueOnce(stored(row.clientMsgId));
    act(() => result.current.retry(row.clientMsgId));
    await waitFor(() => expect(result.current.outbox).toEqual([]));
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('restores nothing without a signed-in user', async () => {
    await outboxStore.put(record());
    const { result } = render(null);
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.outbox).toEqual([]);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('leaves a message another tab is sending to that tab (Web Lock held)', async () => {
    await outboxStore.put(record());
    vi.stubGlobal('navigator', {
      onLine: true,
      locks: { request: (_name: string, _opts: unknown, cb: (lock: null) => unknown) => Promise.resolve(cb(null)) },
    });
    const { result } = render();
    await new Promise((r) => setTimeout(r, 20));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(result.current.outbox).toEqual([]);
    // Still kept for the tab that sends it
    expect(await outboxStore.list('me')).toHaveLength(1);
  });

  it('closing the app keeps the messages in IndexedDB', async () => {
    sendMessage.mockReturnValue(new Promise(() => undefined));
    const { result, unmount } = render();
    act(() => result.current.send('c1', 'me', 'đang gửi'));
    await waitFor(async () => expect(await outboxStore.list('me')).toHaveLength(1));
    unmount();
    expect(await outboxStore.list('me')).toHaveLength(1);
  });
});

describe('useOutbox: offline', () => {
  it('waits while offline and sends as soon as the browser is online again', async () => {
    setOnline(false);
    const { result } = render();
    act(() => result.current.send('c1', 'me', 'ngoại tuyến'));
    const id = result.current.outbox[0].clientMsgId!;
    await new Promise((r) => setTimeout(r, 30));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(result.current.outbox[0].status).toBe('sending');

    sendMessage.mockResolvedValueOnce(stored(id));
    act(() => setOnline(true));
    await waitFor(() => expect(result.current.outbox).toEqual([]));
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('gives up after 15 minutes offline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    setOnline(false);
    const { result } = render();
    act(() => result.current.send('c1', 'me', 'quá lâu'));
    await act(() => vi.advanceTimersByTimeAsync(PENDING_TTL_MS + MIN));
    expect(result.current.outbox[0].status).toBe('failed');
    expect(sendMessage).not.toHaveBeenCalled();
    // Back online later: not sent by itself any more
    act(() => setOnline(true));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('a message that gave up on network errors goes out again when the connection is back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    sendMessage.mockRejectedValue(networkError());
    const { result } = render();
    act(() => result.current.send('c1', 'me', 'mạng chập chờn'));
    const id = result.current.outbox[0].clientMsgId!;
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(result.current.outbox[0].status).toBe('failed');
    expect(sendMessage).toHaveBeenCalledTimes(6);

    sendMessage.mockReset();
    sendMessage.mockResolvedValueOnce(stored(id));
    act(() => result.current.resume());
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(result.current.outbox).toEqual([]);
  });

  it('the connection coming back ends the wait between retries early', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    sendMessage.mockRejectedValueOnce(networkError()).mockRejectedValueOnce(networkError());
    const { result } = render();
    act(() => result.current.send('c1', 'me', 'thử lại'));
    const id = result.current.outbox[0].clientMsgId!;
    // 1st fails, waits 1 s; 2nd fails, waits 2 s
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(sendMessage).toHaveBeenCalledTimes(2);
    sendMessage.mockResolvedValueOnce(stored(id));
    act(() => result.current.resume());
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(result.current.outbox).toEqual([]);
  });

  it('a refused message (4xx) is not sent again by itself', async () => {
    sendMessage.mockRejectedValueOnce(httpError(400));
    const { result } = render();
    act(() => result.current.send('c1', 'me', 'bị từ chối'));
    await waitFor(() => expect(result.current.outbox[0].status).toBe('failed'));
    act(() => result.current.resume());
    await new Promise((r) => setTimeout(r, 20));
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});

describe('useOutbox: discard', () => {
  it('"Xóa" drops a failed message here and in IndexedDB; a message still sending is kept', async () => {
    sendMessage.mockRejectedValueOnce(httpError(400));
    const { result } = render();
    act(() => result.current.send('c1', 'me', 'bỏ'));
    const id = result.current.outbox[0].clientMsgId!;
    await waitFor(() => expect(result.current.outbox[0].status).toBe('failed'));

    sendMessage.mockReturnValueOnce(new Promise(() => undefined));
    act(() => result.current.send('c1', 'me', 'đang gửi'));
    const sendingId = result.current.outbox[1].clientMsgId!;
    act(() => result.current.discard(sendingId));
    expect(result.current.outbox).toHaveLength(2);

    act(() => result.current.discard(id));
    expect(result.current.outbox.map((m) => m.clientMsgId)).toEqual([sendingId]);
    await waitFor(async () => expect((await outboxStore.list('me')).map((r) => r.clientMsgId)).toEqual([sendingId]));
  });
});
