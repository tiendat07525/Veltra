import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Message, ReplyRef } from '@/types/message';
import { messageService } from '@/services/api/message.service';
import { uuidv7 } from '@/lib/utils';
import { isRetryableSendError } from '@/lib/message-list';
import { isExpired, outboxStore, StoredPending } from '@/lib/outbox-store';
import { useAttachmentUploads } from './use-attachment-uploads';

const SEND_MAX_RETRIES = 5;
const SEND_RETRY_BASE_MS = 1000; // waits 1, 2, 4, 8, 16 s between attempts

// Per unsent message, besides what is shown
interface Meta {
  // Date.now() when it was queued (or sent again by hand): sent by itself only for PENDING_TTL_MS
  queuedAt: number;
  files: File[];
  // Gave up on a network error / 5xx: tried again by itself when the connection comes back
  retryable: boolean;
}

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

// One tab sends a message at a time (two tabs restore the same stored message): the lock is held while
// it is being sent. Without Web Locks every tab sends; the server stores it once (same clientMsgId).
async function withSendLock(clientMsgId: string, work: () => Promise<void>): Promise<boolean> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks?.request) {
    await work();
    return true;
  }
  return locks.request(`veltra-outbox:${clientMsgId}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await work();
    return true;
  });
}

/**
 * Optimistic messages (`sending` / `failed`) of every conversation, kept until each one is stored:
 * opening another conversation, reloading the history or the page, or going offline does not lose them
 * (also kept in IndexedDB, `lib/outbox-store.ts`, and sent again after a reload for 15 minutes).
 * `onStored` gets the stored copy from the send response. `userId` is the signed-in user (null: none).
 */
export function useOutbox(onStored: (saved: Message) => void, userId: string | null = null) {
  const [outbox, setOutbox] = useState<Message[]>([]);
  // Same list, readable by the async send steps between renders
  const outboxRef = useRef<Message[]>([]);
  const metaRef = useRef(new Map<string, Meta>());
  // Waits (backoff, offline) end early when the connection comes back or a message is dropped
  const wakersRef = useRef(new Set<() => void>());

  const onStoredRef = useRef(onStored);
  useEffect(() => {
    onStoredRef.current = onStored;
  }, [onStored]);

  const updateOutbox = useCallback((change: (list: Message[]) => Message[]) => {
    outboxRef.current = change(outboxRef.current);
    setOutbox(outboxRef.current);
  }, []);

  // Files of the messages in the outbox
  const uploads = useAttachmentUploads(updateOutbox);

  const wakeAll = useCallback(() => {
    const wakers = [...wakersRef.current];
    wakersRef.current.clear();
    wakers.forEach((wake) => wake());
  }, []);

  // Resolves after `ms`, or earlier on wakeAll; with `untilOnline`, only once the browser is online
  // (or at `ms`, when the message expires)
  const pause = useCallback(
    (ms: number, untilOnline = false) =>
      new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wakersRef.current.delete(done);
          resolve();
        };
        const timer = setTimeout(done, Math.max(0, ms));
        wakersRef.current.add(done);
        if (untilOnline && !isOffline()) done();
      }),
    []
  );

  // Leave the outbox in this tab only (no IndexedDB change)
  const forget = useCallback(
    (match: (m: Message) => boolean) => {
      const removed = outboxRef.current.filter(match);
      if (removed.length === 0) return [];
      updateOutbox((list) => list.filter((m) => !match(m)));
      removed.forEach((m) => {
        if (!m.clientMsgId) return;
        uploads.release(m.clientMsgId);
        metaRef.current.delete(m.clientMsgId);
      });
      // Loops still waiting see the message is gone and stop
      wakeAll();
      return removed;
    },
    [updateOutbox, uploads, wakeAll]
  );

  // Gone for good (stored, dropped by the user, conversation gone): also from IndexedDB
  const remove = useCallback(
    (match: (m: Message) => boolean) => {
      forget(match).forEach((m) => m.clientMsgId && void outboxStore.remove(m.clientMsgId));
    },
    [forget]
  );

  // These stored messages are on the server: their optimistic copies go away
  const settle = useCallback(
    (stored: Message[]) => {
      const ids = new Set(stored.map((m) => m.clientMsgId).filter(Boolean));
      if (ids.size) remove((m) => ids.has(m.clientMsgId));
    },
    [remove]
  );

  // The conversation is gone (left, removed, deleted): nothing can be sent to it any more
  const dropConversation = useCallback(
    (conversationId: string) => remove((m) => m.conversationId === conversationId),
    [remove]
  );

  // The app goes away (sign-out, page closed): stop sending and free the previews. IndexedDB keeps the
  // messages for the next start (sign-out clears it, auth.service).
  useEffect(() => () => void forget(() => true), [forget]);

  const isWaiting = useCallback(
    (clientMsgId: string) => outboxRef.current.some((m) => m.clientMsgId === clientMsgId),
    []
  );

  const setStatus = useCallback(
    (clientMsgId: string, status: 'sending' | 'failed') =>
      updateOutbox((list) => list.map((m) => (m.clientMsgId === clientMsgId ? { ...m, status } : m))),
    [updateOutbox]
  );

  const fail = useCallback(
    (clientMsgId: string, retryable: boolean) => {
      const meta = metaRef.current.get(clientMsgId);
      if (meta) meta.retryable = retryable;
      setStatus(clientMsgId, 'failed');
    },
    [setStatus]
  );

  // Send one message, retrying with the same clientMsgId so the server stores it once. Waits while the
  // browser is offline. Stops when the message left the outbox meanwhile (stored copy arrived, dropped),
  // and gives up 15 minutes after it was queued.
  const deliver = useCallback(
    async (pending: Message, clientMsgId: string) => {
      const expiredNow = () => isExpired(metaRef.current.get(clientMsgId)?.queuedAt ?? 0);
      const waitOnline = async () => {
        while (isOffline() && isWaiting(clientMsgId) && !expiredNow()) await pause(60_000, true);
      };

      await waitOnline();
      if (!isWaiting(clientMsgId)) return;
      let attachments: Awaited<ReturnType<typeof uploads.uploadAll>>;
      try {
        attachments = await uploads.uploadAll(clientMsgId, pending.conversationId);
      } catch (err: unknown) {
        console.error('Lỗi khi tải file lên:', err);
        fail(clientMsgId, isRetryableSendError(err) && !expiredNow());
        return;
      }

      for (let attempt = 0; isWaiting(clientMsgId); attempt++) {
        await waitOnline();
        if (!isWaiting(clientMsgId)) return;
        if (expiredNow()) {
          fail(clientMsgId, false);
          return;
        }
        try {
          const res = await messageService.sendMessage({
            conversationId: pending.conversationId,
            content: pending.content || undefined,
            clientMsgId,
            ...(attachments.length ? { attachments } : {}),
            ...(pending.replyTo ? { replyToMessageId: pending.replyTo.messageId } : {}),
          });
          remove((m) => m.clientMsgId === clientMsgId);
          if (res.data) onStoredRef.current(res.data);
          return;
        } catch (err: unknown) {
          const retryable = isRetryableSendError(err);
          if (!retryable || attempt >= SEND_MAX_RETRIES) {
            console.error('Lỗi khi gửi tin nhắn:', err);
            fail(clientMsgId, retryable && !expiredNow());
            return;
          }
          await pause(SEND_RETRY_BASE_MS * 2 ** attempt);
        }
      }
    },
    [uploads, isWaiting, remove, fail, pause]
  );

  const start = useCallback(
    async (pending: Message, clientMsgId: string) => {
      const sent = await withSendLock(clientMsgId, () => deliver(pending, clientMsgId));
      // Another tab is sending it right now: that tab shows it; the stored copy reaches this one by socket
      if (!sent) forget((m) => m.clientMsgId === clientMsgId);
    },
    [deliver, forget]
  );

  const persist = useCallback((pending: Message, meta: Meta) => {
    if (!pending.clientMsgId || !userId) return;
    const record: StoredPending = {
      clientMsgId: pending.clientMsgId,
      userId,
      conversationId: pending.conversationId,
      ...(pending.content ? { content: pending.content } : {}),
      files: meta.files,
      ...(pending.replyTo ? { replyTo: pending.replyTo } : {}),
      createdAt: pending.createdAt,
      queuedAt: meta.queuedAt,
    };
    void outboxStore.put(record);
  }, [userId]);

  const send = useCallback(
    (conversationId: string, senderId: string, content: string, files: File[] = [], replyTo?: ReplyRef) => {
      const text = content.trim();
      const clientMsgId = uuidv7();
      const attachments = uploads.prepare(clientMsgId, files);
      if (!text && attachments.length === 0) return;

      const pending: Message = {
        _id: `pending:${clientMsgId}`,
        clientMsgId,
        conversationId,
        senderId,
        content: text || undefined,
        ...(attachments.length ? { attachments } : {}),
        // Built here for display; the stored copy brings the server's quote
        ...(replyTo ? { replyTo } : {}),
        // Display only (date separator); the list is never sorted by this
        createdAt: new Date().toISOString(),
        status: 'sending',
      };
      const meta: Meta = { queuedAt: Date.now(), files, retryable: false };
      metaRef.current.set(clientMsgId, meta);
      updateOutbox((list) => [...list, pending]);
      persist(pending, meta);
      void start(pending, clientMsgId);
    },
    [uploads, updateOutbox, persist, start]
  );

  // "Gửi lại": sent again for another 15 minutes
  const retry = useCallback(
    (clientMsgId: string) => {
      const failed = outboxRef.current.find((m) => m.clientMsgId === clientMsgId && m.status === 'failed');
      const meta = metaRef.current.get(clientMsgId);
      if (!failed || !meta) return;
      meta.queuedAt = Date.now();
      meta.retryable = false;
      persist(failed, meta);
      setStatus(clientMsgId, 'sending');
      void start(failed, clientMsgId);
    },
    [persist, setStatus, start]
  );

  // "Xóa": a failed message is given up
  const discard = useCallback(
    (clientMsgId: string) => remove((m) => m.clientMsgId === clientMsgId && m.status === 'failed'),
    [remove]
  );

  // Connection back (browser online here, socket connected: `resume` from useMessages): waits end now,
  // and messages that gave up on a network error are sent again while they are less than 15 minutes old
  const resume = useCallback(() => {
      wakeAll();
      for (const m of outboxRef.current) {
        const meta = m.clientMsgId ? metaRef.current.get(m.clientMsgId) : undefined;
        if (m.status !== 'failed' || !meta?.retryable || !m.clientMsgId) continue;
        if (isExpired(meta.queuedAt)) {
          meta.retryable = false;
          continue;
        }
        meta.retryable = false;
        setStatus(m.clientMsgId, 'sending');
        void start(m, m.clientMsgId);
      }
  }, [wakeAll, setStatus, start]);

  useEffect(() => {
    window.addEventListener('online', resume);
    return () => window.removeEventListener('online', resume);
  }, [resume]);

  // Signed in: bring back what this user left unsent (reload, closed tab). Sent again if less than
  // 15 minutes old, else shown as failed.
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void outboxStore.list(userId).then((rows) => {
      if (cancelled) return;
      for (const row of rows) {
        if (isWaiting(row.clientMsgId)) continue;
        const expired = isExpired(row.queuedAt);
        const attachments = uploads.prepare(row.clientMsgId, row.files ?? []);
        const pending: Message = {
          _id: `pending:${row.clientMsgId}`,
          clientMsgId: row.clientMsgId,
          conversationId: row.conversationId,
          senderId: userId,
          content: row.content,
          ...(attachments.length ? { attachments } : {}),
          ...(row.replyTo ? { replyTo: row.replyTo } : {}),
          createdAt: row.createdAt,
          status: expired ? 'failed' : 'sending',
        };
        metaRef.current.set(row.clientMsgId, { queuedAt: row.queuedAt, files: row.files ?? [], retryable: false });
        updateOutbox((list) => [...list, pending]);
        if (!expired) void start(pending, row.clientMsgId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [userId, isWaiting, uploads, updateOutbox, start]);

  return useMemo(
    () => ({ outbox, send, retry, discard, settle, dropConversation, resume }),
    [outbox, send, retry, discard, settle, dropConversation, resume]
  );
}
