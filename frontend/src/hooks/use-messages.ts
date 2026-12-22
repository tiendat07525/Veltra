import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Message, MessageEdit, MessagesResponse, ReactionEmoji, ReactionUpdate } from '@/types/message';
import { messageService } from '@/services/api/message.service';
import { conversationService } from '@/services/api/conversation.service';
import { socketService } from '@/services/socket/socket.service';
import {
  applyRevokes,
  contiguousTop,
  failedConversationIds,
  hasGap,
  mergeBySeq,
  mergeNewestPage,
  prependOlderPage,
  upsertMessage,
  withOutbox,
} from '@/lib/message-list';
import { applyReactions, KnownReactions, rememberReactions } from '@/lib/reactions';
import { applyEdits, KnownEdits, quoteOf, rememberEdit } from '@/lib/message-edit';
import { useOutbox } from './use-outbox';

// Stored messages of one conversation. Replaced as a whole when another conversation is opened.
interface History {
  conversationId: string;
  // Ascending seq; also collects socket messages while the first page is loading
  messages: Message[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  // Message id -> text shown instead; applied to every response that arrives later
  revoked: ReadonlyMap<string, string>;
  // Newest reactions per message id (events / own changes); a later response only wins if it is newer
  reactions: KnownReactions;
  // Newest edit per message id (events / own changes); a later response only wins if it is newer
  edited: KnownEdits;
}

// What every response or event that brings messages must go through before it is shown.
// Revokes after edits: a revoked message never shows an edited text.
const withKnown = (list: Message[], h: History) =>
  applyReactions(applyRevokes(applyEdits(list, h.edited), h.revoked), h.reactions);

const NO_MESSAGES: Message[] = [];
const PAGE_SIZE = 50;
// Gap fill reads at most this many pages of GAP_PAGE_SIZE forward (afterSeq); further behind, the
// newest page is read instead, like opening the conversation again
const GAP_MAX_PAGES = 5;
const GAP_PAGE_SIZE = 100;
// A gap is filled only if it is still there after this long (events may arrive out of order)
const GAP_WAIT_MS = 500;
// A response that no longer belongs to the open conversation
const STALE = new Error('stale');
const REVOKED_TEXT = 'Tin nhắn đã thu hồi';

export function useMessages(
  conversationId: string | null,
  onMarkAsSeen?: (convId: string, upToSeq?: number) => void,
  enabled: boolean = true,
  currentUserId: string | null = null,
  // The user can see the open conversation (chat tab shown, page visible): only then is it marked seen
  viewing: boolean = true
) {
  const [history, setHistory] = useState<History | null>(null);
  // Same value, readable by async steps and socket handlers between renders
  const historyRef = useRef<History | null>(null);
  // Grows with every load and every switch; a response of an older generation is dropped
  const generationRef = useRef(0);
  const nextGeneration = useCallback(() => ++generationRef.current, []);

  const onMarkAsSeenRef = useRef(onMarkAsSeen);
  useEffect(() => {
    onMarkAsSeenRef.current = onMarkAsSeen;
  }, [onMarkAsSeen]);

  const replaceHistory = useCallback((next: History | null) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  // Change the loaded history, only if it is the one of this conversation
  const updateHistory = useCallback(
    (convId: string, change: (h: History) => Partial<History>) => {
      const held = historyRef.current;
      if (held && held.conversationId === convId) replaceHistory({ ...held, ...change(held) });
    },
    [replaceHistory]
  );

  const addStored = useCallback(
    (message: Message) =>
      updateHistory(String(message.conversationId), (h) => ({
        messages: withKnown(upsertMessage(h.messages, message), h),
      })),
    [updateHistory]
  );

  // Event or own PUT / DELETE response: kept only if newer than what is held (both arrive for own changes)
  const applyReactionUpdate = useCallback(
    (update: ReactionUpdate) =>
      updateHistory(String(update.conversationId), (h) => {
        const reactions = rememberReactions(h.reactions, update);
        return reactions === h.reactions ? {} : { reactions, messages: withKnown(h.messages, { ...h, reactions }) };
      }),
    [updateHistory]
  );

  // Event or own PATCH response: kept only if newer than what is held (both arrive for own edits)
  const applyEdit = useCallback(
    (edit: MessageEdit) =>
      updateHistory(String(edit.conversationId), (h) => {
        const edited = rememberEdit(h.edited, edit);
        return edited === h.edited ? {} : { edited, messages: withKnown(h.messages, { ...h, edited }) };
      }),
    [updateHistory]
  );

  // Optimistic messages of every conversation
  const { outbox, send, retry, discard, settle, dropConversation, resume } = useOutbox(addStored, currentUserId);

  const viewingRef = useRef(viewing);
  // Not seen yet because nobody was looking: the highest seq to mark once the user looks again
  const unseenRef = useRef<{ convId: string; upToSeq?: number } | null>(null);

  const markSeen = useCallback((convId: string, upToSeq?: number) => {
    if (!viewingRef.current) {
      const held = unseenRef.current?.convId === convId ? unseenRef.current.upToSeq : undefined;
      unseenRef.current = {
        convId,
        upToSeq: held === undefined || upToSeq === undefined ? (upToSeq ?? held) : Math.max(held, upToSeq),
      };
      return;
    }
    if (onMarkAsSeenRef.current) {
      onMarkAsSeenRef.current(convId, upToSeq);
    } else {
      void conversationService.markAsSeen(convId, upToSeq).catch(() => undefined);
    }
  }, []);

  // Back in view: mark what arrived meanwhile, if it is still the open conversation
  useEffect(() => {
    viewingRef.current = viewing;
    const unseen = unseenRef.current;
    if (!viewing || !unseen) return;
    unseenRef.current = null;
    if (unseen.convId === conversationId) markSeen(unseen.convId, unseen.upToSeq);
  }, [viewing, conversationId, markSeen]);

  // Missed while disconnected ('reconnect') or on the way ('gap'): the messages after the last one held
  // without a gap are read forward (afterSeq, up to 5 pages of 100). After a reconnect the newest page is
  // read first as well, for revokes / edits / reactions of recent messages missed meanwhile. Too far
  // behind: only the newest page is kept, like opening the conversation again. No loading state, and
  // nothing is lost on failure. One run at a time; a call during one (or during the first load) runs it
  // once more afterwards.
  const resyncRef = useRef<{ running: boolean; again: 'reconnect' | 'gap' | null }>({ running: false, again: null });
  // `conversation:seq` after which the server itself has nothing: do not ask again for every message
  const knownGapRef = useRef('');
  const resync = useCallback(
    async (reason: 'reconnect' | 'gap') => {
      const state = resyncRef.current;
      let next: 'reconnect' | 'gap' | null = reason;
      while (next) {
        const history = historyRef.current;
        if (!history) return;
        if (state.running || history.loading) {
          if (state.again !== 'reconnect') state.again = next;
          return;
        }
        const convId = history.conversationId;
        const held = history.messages;
        const top = contiguousTop(held) ?? 0;
        const lastHeld = held[held.length - 1]?.seq ?? 0;
        const generation = generationRef.current;
        const current = () => {
          // Another conversation was opened, or this one reloaded: that load is enough
          if (generation !== generationRef.current) throw STALE;
        };

        state.running = true;
        state.again = null;
        try {
          let newest: MessagesResponse | null = null;
          if (next === 'reconnect') {
            newest = await messageService.getMessages(convId, PAGE_SIZE);
            current();
          }

          // Forward from the last message held without a gap, until it meets the newest page (or the end)
          let forward: Message[] = [];
          // Nothing was held: the newest page is all there is, like a first load
          let behind = held.length === 0;
          const meets = () => {
            const reached = forward[forward.length - 1]?.seq ?? top;
            return newest !== null && reached + 1 >= (newest.messages[0]?.seq ?? 1);
          };
          if (!behind && !meets()) {
            let after = top;
            let more = true;
            for (let pages = 0; more; pages++) {
              if (pages === GAP_MAX_PAGES) {
                behind = true;
                break;
              }
              const data = await messageService.getMessagesAfter(convId, after, GAP_PAGE_SIZE);
              current();
              forward = [...forward, ...data.messages];
              after = forward[forward.length - 1]?.seq ?? after;
              more = data.hasMore && data.messages.length > 0;
              if (meets()) break;
            }
          }

          if (behind) {
            // Too far behind: keep only the newest page, like opening the conversation again.
            // Older messages still on the way no longer fit in front of it.
            const page = newest ?? (await messageService.getMessages(convId, PAGE_SIZE));
            current();
            settle(page.messages);
            nextGeneration();
            updateHistory(convId, (h) => ({
              messages: withKnown(mergeNewestPage(h.messages, page.messages), h),
              hasMore: page.hasMore,
              loadingMore: false,
            }));
          } else {
            const fresh = [...forward, ...(newest?.messages ?? NO_MESSAGES)];
            settle(fresh);
            updateHistory(convId, (h) => ({
              messages: withKnown(mergeBySeq(h.messages, fresh), h),
            }));
          }

          const shown = historyRef.current?.messages ?? NO_MESSAGES;
          if (hasGap(shown)) knownGapRef.current = `${convId}:${contiguousTop(shown)}`;
          const newestSeq = shown[shown.length - 1]?.seq ?? 0;
          if (newestSeq > lastHeld) markSeen(convId, newestSeq);
        } catch (err: unknown) {
          // The next reconnect or message retries
          if (err !== STALE) console.error('Lỗi khi đồng bộ tin nhắn:', err);
        } finally {
          state.running = false;
        }
        next = state.again;
      }
    },
    [nextGeneration, updateHistory, settle, markSeen]
  );

  // A message never arrived (e.g. 7 after 5): ask for it, unless it comes by itself in a moment
  useEffect(() => {
    if (!history || history.loading || history.error || !hasGap(history.messages)) return;
    const gap = `${history.conversationId}:${contiguousTop(history.messages)}`;
    if (gap === knownGapRef.current) return;
    const timer = setTimeout(() => void resync('gap'), GAP_WAIT_MS);
    return () => clearTimeout(timer);
  }, [history, resync]);

  const fetchMessages = useCallback(async () => {
    const generation = nextGeneration();
    if (!enabled || !conversationId) {
      replaceHistory(null);
      return;
    }

    const held = historyRef.current?.conversationId === conversationId ? historyRef.current : null;
    replaceHistory({
      conversationId,
      messages: held?.messages ?? NO_MESSAGES,
      loading: true,
      error: null,
      hasMore: false,
      loadingMore: false,
      revoked: held?.revoked ?? new Map(),
      reactions: held?.reactions ?? new Map(),
      edited: held?.edited ?? new Map(),
    });
    try {
      const data = await messageService.getMessages(conversationId);
      if (generation !== generationRef.current) return;
      settle(data.messages);
      updateHistory(conversationId, (h) => ({
        messages: withKnown(mergeNewestPage(h.messages, data.messages), h),
        hasMore: data.hasMore,
        loading: false,
      }));
    } catch (err: unknown) {
      if (generation !== generationRef.current) return;
      console.error('Lỗi khi lấy tin nhắn:', err);
      const apiErr = err as { response?: { data?: { message?: string } } };
      updateHistory(conversationId, () => ({
        loading: false,
        error: apiErr?.response?.data?.message || 'Không thể tải tin nhắn',
      }));
      return;
    }

    // Read up to the newest message now on screen
    const shown = historyRef.current?.messages ?? NO_MESSAGES;
    markSeen(conversationId, shown[shown.length - 1]?.seq);

    // Reconnected while this page was on the way: it may have been read before the socket was back
    if (resyncRef.current.again) void resync(resyncRef.current.again);
  }, [conversationId, enabled, nextGeneration, replaceHistory, updateHistory, settle, markSeen, resync]);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) void fetchMessages();
    });
    return () => {
      cancelled = true;
      // Responses still on the way belong to the conversation being left
      nextGeneration();
    };
  }, [fetchMessages, nextGeneration]);

  useEffect(() => {
    const handleNewMessage = (payload: { message: Message; conversation?: unknown }) => {
      const newMsg = payload?.message;
      if (!newMsg) return;

      // Own message, of any conversation: the optimistic copy is done
      settle([newMsg]);

      const held = historyRef.current;
      if (!held || String(newMsg.conversationId) !== held.conversationId) return;
      addStored(newMsg);
      // Not on screen yet while loading / on error: marked when the page is shown
      if (!held.loading && !held.error) markSeen(held.conversationId, newMsg.seq);
    };

    const handleRevoked = (payload: { messageId: string; conversationId: string; content: string; isRevoked: boolean }) => {
      updateHistory(String(payload.conversationId), (h) => {
        const revoked = new Map(h.revoked).set(String(payload.messageId), payload.content || REVOKED_TEXT);
        return { revoked, messages: applyRevokes(h.messages, revoked) };
      });
    };

    const handleReaction = (payload: ReactionUpdate) => applyReactionUpdate(payload);

    const handleEdited = (payload: MessageEdit) => {
      if (!payload?.messageId || !payload.conversationId) return;
      applyEdit(payload);
    };

    const handleRemoved = (payload: { conversationId: string }) => dropConversation(String(payload.conversationId));

    const handleConnect = () => {
      // Unsent messages first: what failed while offline goes out now
      resume();
      if (historyRef.current?.error) void fetchMessages();
      else void resync('reconnect');
    };

    socketService.on('connect', handleConnect);
    socketService.on('message:new', handleNewMessage);
    socketService.on('message:revoked', handleRevoked);
    socketService.on('message:reaction', handleReaction);
    socketService.on('message:edited', handleEdited);
    socketService.on('conversation:removed', handleRemoved);
    return () => {
      socketService.off('connect', handleConnect);
      socketService.off('message:new', handleNewMessage);
      socketService.off('message:revoked', handleRevoked);
      socketService.off('message:reaction', handleReaction);
      socketService.off('message:edited', handleEdited);
      socketService.off('conversation:removed', handleRemoved);
    };
  }, [addStored, updateHistory, settle, dropConversation, resume, markSeen, fetchMessages, resync, applyReactionUpdate, applyEdit]);

  const loadMore = useCallback(async () => {
    const held = historyRef.current;
    if (!held || held.conversationId !== conversationId) return;
    // The list is in ascending seq, so the first message with a seq is the oldest held
    const beforeSeq = held.messages.find((m) => m.seq !== undefined)?.seq;
    if (!held.hasMore || held.loading || held.loadingMore || beforeSeq === undefined) return;

    const generation = generationRef.current;
    updateHistory(conversationId, () => ({ loadingMore: true }));
    try {
      const data = await messageService.getMessages(conversationId, PAGE_SIZE, beforeSeq);
      if (generation !== generationRef.current) return;
      settle(data.messages);
      updateHistory(conversationId, (h) => ({
        messages: withKnown(prependOlderPage(h.messages, data.messages), h),
        hasMore: data.hasMore,
        loadingMore: false,
      }));
    } catch (err: unknown) {
      if (generation !== generationRef.current) return;
      console.error('Lỗi khi tải thêm tin nhắn:', err);
      updateHistory(conversationId, () => ({ loadingMore: false }));
    }
  }, [conversationId, updateHistory, settle]);

  // replyTo: the stored message this one replies to (its quote is shown until the server's arrives)
  const sendMessage = useCallback(
    (content: string, files: File[] = [], replyTo?: Message) => {
      if (!conversationId || !currentUserId) return;
      send(conversationId, currentUserId, content, files, replyTo ? quoteOf(replyTo) : undefined);
    },
    [conversationId, currentUserId, send]
  );

  const revokeMessage = useCallback(
    async (messageId: string) => {
      const convId = historyRef.current?.conversationId;
      try {
        await messageService.revokeMessage(messageId);
      } catch (err: unknown) {
        console.error('Lỗi khi thu hồi tin nhắn:', err);
        throw err;
      }
      if (!convId) return;
      updateHistory(convId, (h) => {
        const revoked = new Map(h.revoked).set(messageId, REVOKED_TEXT);
        return { revoked, messages: applyRevokes(h.messages, revoked) };
      });
    },
    [updateHistory]
  );

  // New text of my message. Not optimistic: shown once the server answers. Rejects with the request error.
  const editMessage = useCallback(
    async (messageId: string, content: string) => {
      try {
        applyEdit(await messageService.editMessage(messageId, content));
      } catch (err: unknown) {
        console.error('Lỗi khi sửa tin nhắn:', err);
        throw err;
      }
    },
    [applyEdit]
  );

  // Set (emoji) or remove (null) my reaction. Not optimistic: shown once the server answers.
  // Rejects with the request error (the bubble shows it).
  const reactToMessage = useCallback(
    async (messageId: string, emoji: ReactionEmoji | null) => {
      try {
        const update = emoji
          ? await messageService.setReaction(messageId, emoji)
          : await messageService.removeReaction(messageId);
        applyReactionUpdate(update);
      } catch (err: unknown) {
        console.error('Lỗi khi thả cảm xúc:', err);
        throw err;
      }
    },
    [applyReactionUpdate]
  );

  // Never the history of another conversation: after a switch it counts as loading until its own arrives
  const open = history && history.conversationId === conversationId ? history : null;
  const loading = enabled && !!conversationId && (!open || open.loading);
  const stored = open?.messages ?? NO_MESSAGES;
  const messages = useMemo(
    // Empty until the first page is there, so the list opens once, at its newest message
    () => (conversationId && !loading ? withOutbox(stored, outbox, conversationId) : NO_MESSAGES),
    [conversationId, loading, stored, outbox]
  );

  // Every conversation, not only the open one (the outbox keeps them all)
  const failedIds = useMemo(() => failedConversationIds(outbox), [outbox]);

  return {
    messages,
    failedConversationIds: failedIds,
    loading,
    error: open?.error ?? null,
    hasMore: open?.hasMore ?? false,
    loadingMore: open?.loadingMore ?? false,
    sendMessage,
    retryMessage: retry,
    discardMessage: discard,
    loadMore,
    refetch: fetchMessages,
    revokeMessage,
    editMessage,
    reactToMessage,
  };
}
