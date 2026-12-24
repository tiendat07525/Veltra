import { useCallback, useEffect, useRef, useState } from 'react';
import { conversationService } from '@/services/api/conversation.service';
import { socketService } from '@/services/socket/socket.service';
import type { AttachmentGroup, ConversationFile } from '@/types/conversation';
import type { Message } from '@/types/message';
import { addMessageFiles, dropMessageFiles, filesOfMessage, mergeFirstPage } from '@/lib/conversation-files';

interface FilesState {
  items: ConversationFile[];
  hasMore: boolean;
  // beforeSeq of the next page (smallest message seq loaded)
  oldestSeq?: number;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
}

type FirstPage = { items: ConversationFile[]; hasMore: boolean; oldestSeq?: number };

const INITIAL: FilesState = { items: [], hasMore: false, loading: true, loadingMore: false, error: null };
const LOAD_ERROR = 'Không thể tải danh sách tệp';

/**
 * Files of one conversation for the info panel (`media` or `file`), newest message first.
 * Reads the first page when mounted (the panel is keyed by conversation, so a switch starts
 * fresh), adds files of `message:new`, drops revoked messages, and reads the first page again
 * on every socket reconnect (events missed while offline). Pages: `loadMore`.
 */
export function useConversationFiles(conversationId: string, group: AttachmentGroup) {
  const [state, setState] = useState<FilesState>(INITIAL);
  // Answers of an older request (retry, reconnect) never overwrite a newer one
  const generation = useRef(0);
  // loadMore reads the newest state without being re-created on every change
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Applies the answer for the first page (stale answers dropped by the caller)
  const applyFirstPage = useCallback((mode: 'initial' | 'refresh', page: FirstPage | null) => {
    setState((prev) => {
      // A failed background refresh keeps what is shown
      if (!page) return mode === 'initial' || prev.loading ? { ...prev, loading: false, error: LOAD_ERROR } : prev;
      if (mode === 'initial' || prev.error) {
        return { items: page.items, hasMore: page.hasMore, oldestSeq: page.oldestSeq, loading: false, loadingMore: false, error: null };
      }
      // Older pages already loaded stay; the next page starts where they end
      const keptOlder = prev.oldestSeq !== undefined && page.oldestSeq !== undefined && prev.oldestSeq < page.oldestSeq;
      return {
        ...prev,
        items: mergeFirstPage(prev.items, page.items, page.oldestSeq),
        hasMore: keptOlder ? prev.hasMore : page.hasMore,
        oldestSeq: keptOlder ? prev.oldestSeq : page.oldestSeq,
        loading: false,
      };
    });
  }, []);

  const readFirstPage = useCallback(
    (mode: 'initial' | 'refresh') => {
      const gen = ++generation.current;
      conversationService
        .listAttachments(conversationId, group)
        .then((page) => gen === generation.current && applyFirstPage(mode, page))
        .catch(() => gen === generation.current && applyFirstPage(mode, null));
    },
    [conversationId, group, applyFirstPage]
  );

  // Mount (the state is INITIAL already)
  useEffect(() => {
    const gen = ++generation.current;
    conversationService
      .listAttachments(conversationId, group)
      .then((page) => gen === generation.current && applyFirstPage('initial', page))
      .catch(() => gen === generation.current && applyFirstPage('initial', null));
  }, [conversationId, group, applyFirstPage]);

  useEffect(() => {
    const onNew = (payload: { message?: Message }) => {
      const message = payload?.message;
      if (!message || String(message.conversationId) !== conversationId) return;
      const added = filesOfMessage(message, group);
      if (added.length) setState((prev) => ({ ...prev, items: addMessageFiles(prev.items, added) }));
    };
    const onRevoked = (payload: { messageId?: string; conversationId?: string }) => {
      if (!payload?.messageId || String(payload.conversationId) !== conversationId) return;
      setState((prev) => ({ ...prev, items: dropMessageFiles(prev.items, String(payload.messageId)) }));
    };
    const onConnect = () => readFirstPage('refresh');
    socketService.on('message:new', onNew);
    socketService.on('message:revoked', onRevoked);
    socketService.on('connect', onConnect);
    return () => {
      socketService.off('message:new', onNew);
      socketService.off('message:revoked', onRevoked);
      socketService.off('connect', onConnect);
    };
  }, [conversationId, group, readFirstPage]);

  const loadMore = useCallback(async () => {
    const { hasMore, loadingMore, oldestSeq } = stateRef.current;
    if (!hasMore || loadingMore || oldestSeq === undefined) return;
    const gen = generation.current;
    setState((prev) => ({ ...prev, loadingMore: true, error: null }));
    try {
      const page = await conversationService.listAttachments(conversationId, group, oldestSeq);
      if (gen !== generation.current) return;
      setState((prev) => ({
        ...prev,
        // A message already listed (it arrived live meanwhile) is not added twice
        items: [...prev.items, ...page.items.filter((i) => !prev.items.some((p) => p.messageId === i.messageId))],
        hasMore: page.hasMore,
        oldestSeq: page.oldestSeq ?? prev.oldestSeq,
        loadingMore: false,
      }));
    } catch {
      if (gen !== generation.current) return;
      setState((prev) => ({ ...prev, loadingMore: false, error: LOAD_ERROR }));
    }
  }, [conversationId, group]);

  const retry = useCallback(() => {
    setState(INITIAL);
    readFirstPage('initial');
  }, [readFirstPage]);

  return { ...state, loadMore, retry };
}
