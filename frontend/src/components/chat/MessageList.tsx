'use client';

import type { CallMedia } from '@/types/call';
import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Loader2, MessageSquare, RefreshCw } from 'lucide-react';
import { Conversation } from '@/types/conversation';
import { Message, ReactionEmoji } from '@/types/message';
import { formatDate } from '@/lib/utils';
import { computeReceipts } from '@/lib/receipts';
import { MessageBubble } from './MessageBubble';
import { DirectReceipt, GroupReaders } from './ReadReceipt';

interface MessageListProps {
  conversation: Conversation;
  messages: Message[];
  currentUserId: string;
  loadingMessages: boolean;
  messagesError: string | null;
  onRefreshMessages: () => void;
  hasMoreMessages: boolean;
  loadingMore: boolean;
  onLoadMore?: () => void;
  onRevokeMessage?: (id: string) => Promise<void>;
  onReactMessage?: (id: string, emoji: ReactionEmoji | null) => Promise<void>;
  onRetryMessage?: (clientMsgId: string) => void;
  onDiscardMessage?: (clientMsgId: string) => void;
  onOpenImage: (url: string, name: string) => void;
  // Direct conversations: "Gọi lại" on call records
  onCallAgain?: (media: CallMedia) => void;
  onReplyMessage?: (msg: Message) => void;
  onEditMessage?: (msg: Message) => void;
  // Ids of the pinned messages, and pin / unpin (undefined: no pin actions)
  pinnedIds?: ReadonlySet<string>;
  onTogglePin?: (msg: Message, pinned: boolean) => Promise<void>;
  // Lets the chat window show a message picked in search or the pin bar
  handleRef?: React.Ref<MessageListHandle>;
}

export interface MessageListHandle {
  // Scrolls to the message (reading older pages while needed); notFoundText is shown if it is not found
  jumpTo: (messageId: string, seq?: number, notFoundText?: string) => void;
}

// A quoted message older than what is held: at most this many older pages are read to find it
const JUMP_MAX_PAGES = 20;
const HIGHLIGHT_MS = 1600;
const NOTICE_MS = 3000;

/**
 * Scrollable history: loading / error / empty states, older pages when scrolled to the top
 * (keeping the same message in view), date separators, and scrolling to the newest message.
 * The list arrives ordered by seq (useMessages); it is never re-sorted here.
 */
export const MessageList: React.FC<MessageListProps> = ({
  conversation,
  messages,
  currentUserId,
  loadingMessages,
  messagesError,
  onRefreshMessages,
  hasMoreMessages,
  loadingMore,
  onLoadMore,
  onRevokeMessage,
  onReactMessage,
  onRetryMessage,
  onDiscardMessage,
  onOpenImage,
  onCallAgain,
  onReplyMessage,
  onEditMessage,
  pinnedIds,
  onTogglePin,
  handleRef,
}) => {
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Distance from the bottom when older messages were requested. Prepending keeps it constant,
  // so restoring it is correct whether or not the browser's scroll anchoring already moved us.
  const restoreFromBottomRef = useRef<number | null>(null);
  const firstKeyRef = useRef<string | undefined>(undefined);
  const lastKeyRef = useRef<string | undefined>(undefined);

  const requestOlder = () => {
    const el = scrollRef.current;
    if (!el || !onLoadMore || !hasMoreMessages || loadingMore || loadingMessages) return;
    restoreFromBottomRef.current = el.scrollHeight - el.scrollTop;
    onLoadMore();
  };

  const handleScroll = () => {
    if ((scrollRef.current?.scrollTop ?? Infinity) <= 80) requestOlder();
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;

    // Older messages were prepended (or the request ended): keep the same message in view
    if (restoreFromBottomRef.current !== null && !loadingMore) {
      if (el) el.scrollTop = el.scrollHeight - restoreFromBottomRef.current;
      restoreFromBottomRef.current = null;
    }

    // Scroll to the bottom only when the newest message changes, not on prepend or revoke
    const keyOf = (m?: Message) => (m ? m.clientMsgId || m._id : undefined);
    const firstKey = keyOf(messages[0]);
    const lastKey = keyOf(messages[messages.length - 1]);
    if (lastKey !== lastKeyRef.current) {
      // Whole list replaced (opened / switched conversation): jump, so a smooth scroll
      // passing the top does not trigger loading older messages
      const replaced = firstKey !== firstKeyRef.current;
      messagesEndRef.current?.scrollIntoView({ behavior: replaced ? 'auto' : 'smooth' });
    }
    firstKeyRef.current = firstKey;
    lastKeyRef.current = lastKey;
  }, [messages, loadingMore]);

  // Clicked quote: scroll to the original, reading older pages until it is held (or give up with a notice)
  const jumpRef = useRef<{ messageId: string; seq?: number; pages: number; notFoundText: string } | null>(null);
  const [highlight, setHighlight] = useState<{ conversationId: string; messageId: string } | null>(null);
  const [notice, setNotice] = useState<{ conversationId: string; text: string } | null>(null);
  const highlightedId = highlight?.conversationId === conversation._id ? highlight.messageId : null;
  const noticeText = notice?.conversationId === conversation._id ? notice.text : null;

  const continueJump = useCallback(() => {
    const target = jumpRef.current;
    const el = scrollRef.current;
    if (!target || !el) return;
    const found = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]')).find(
      (node) => node.dataset.messageId === target.messageId
    );
    if (found) {
      jumpRef.current = null;
      // Found after reading older pages: far away, and the list was just moved to keep its place,
      // so a smooth scroll would still be travelling when the highlight ends
      found.scrollIntoView({ behavior: target.pages > 0 ? 'instant' : 'smooth', block: 'center' });
      setHighlight({ conversationId: conversation._id, messageId: target.messageId });
      return;
    }
    const oldest = messages.find((m) => m.seq !== undefined)?.seq;
    const older = target.seq === undefined || oldest === undefined || target.seq < oldest;
    if (older && hasMoreMessages && target.pages < JUMP_MAX_PAGES) {
      if (loadingMore || loadingMessages) return;
      target.pages++;
      requestOlder();
      return;
    }
    jumpRef.current = null;
    setNotice({ conversationId: conversation._id, text: target.notFoundText });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, hasMoreMessages, loadingMore, loadingMessages, conversation._id]);

  const jumpTo = (messageId: string, seq?: number, notFoundText = 'Không tìm thấy tin nhắn gốc') => {
    jumpRef.current = { messageId, seq, pages: 0, notFoundText };
    setNotice(null);
    continueJump();
  };

  useImperativeHandle(handleRef, () => ({ jumpTo }));

  // Another page arrived (or the request ended): look again
  useEffect(() => {
    if (jumpRef.current) continueJump();
  }, [continueJump]);

  // Switching conversation drops a jump still looking
  useEffect(() => {
    jumpRef.current = null;
  }, [conversation._id]);

  useEffect(() => {
    if (!highlight) return;
    const timer = setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlight]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // "Đã gửi" / "Đã xem" (direct) or reader avatars (group) under the messages
  const receipts = useMemo(
    () => computeReceipts(messages, conversation, currentUserId),
    [messages, conversation, currentUserId]
  );
  // A receipt appearing under the newest message: stay at the bottom if the user was there
  const receiptsKey = `${receipts.direct?.messageId}:${receipts.direct?.seen}:${Object.entries(receipts.readers)
    .map(([id, list]) => `${id}=${list.length}`)
    .join(',')}`;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight;
  }, [receiptsKey]);

  // History shorter than the viewport has no scrollbar to pull: keep loading while it fits
  useEffect(() => {
    const el = scrollRef.current;
    if (el && messages.length > 0 && el.scrollHeight <= el.clientHeight) requestOlder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, hasMoreMessages, loadingMore, loadingMessages]);

  // Group messages by date for display
  const groupedMessages: { date: string; messages: Message[] }[] = [];
  let currentDate = '';
  messages.forEach((msg) => {
    const msgDate = formatDate(msg.createdAt);
    if (msgDate !== currentDate) {
      currentDate = msgDate;
      groupedMessages.push({ date: msgDate, messages: [msg] });
    } else {
      groupedMessages[groupedMessages.length - 1].messages.push(msg);
    }
  });

  return (
    <div ref={scrollRef} onScroll={handleScroll} className="relative flex-1 overflow-y-auto px-4 py-3">
      {noticeText && (
        <p
          role="status"
          className="sticky top-0 z-10 mx-auto mb-2 w-fit px-3 py-1.5 rounded-full bg-surface-2 border border-line text-[11px] text-fg-muted shadow-xs"
        >
          {noticeText}
        </p>
      )}
      {loadingMessages ? (
        <div className="flex items-center justify-center h-full">
          <Loader2 className="w-6 h-6 animate-spin text-primary" aria-hidden="true" />
          <span className="ml-2 text-xs text-fg-muted">Đang tải tin nhắn...</span>
        </div>
      ) : messagesError ? (
        <div className="flex flex-col items-center justify-center h-full text-center" role="alert">
          <AlertCircle className="w-8 h-8 text-danger mb-2" aria-hidden="true" />
          <p className="text-xs text-danger mb-2">{messagesError}</p>
          <button
            onClick={onRefreshMessages}
            className="flex items-center gap-1 min-h-9 px-3 rounded-xl text-xs font-semibold text-accent hover:bg-accent-soft"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Thử lại
          </button>
        </div>
      ) : messages.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-full text-center text-fg-muted">
          <MessageSquare className="w-8 h-8 opacity-50 mb-2" aria-hidden="true" />
          <p className="text-xs">Chưa có tin nhắn nào. Hãy gửi tin nhắn đầu tiên!</p>
        </div>
      ) : (
        <>
          {loadingMore ? (
            <div className="flex items-center justify-center py-2 text-xs text-fg-muted">
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              <span className="ml-2">Đang tải tin cũ…</span>
            </div>
          ) : !hasMoreMessages ? (
            <p className="py-2 text-center text-[11px] text-fg-muted select-none">Đầu cuộc trò chuyện</p>
          ) : null}
          {groupedMessages.map((group) => (
            <div key={group.date}>
              {/* Date separator */}
              <div className="flex items-center justify-center my-4">
                <span className="px-3 py-1 rounded-full bg-surface-2 text-[11px] font-medium text-fg-muted">
                  {group.date}
                </span>
              </div>

              {group.messages.map((msg) => (
                // clientMsgId keeps the bubble mounted when the stored copy replaces the optimistic one
                <React.Fragment key={msg.type === 'system' ? msg._id : msg.clientMsgId || msg._id || msg.id}>
                  <MessageBubble
                    msg={msg}
                    conversation={conversation}
                    currentUserId={currentUserId}
                    onRevokeMessage={onRevokeMessage}
                    onReactMessage={onReactMessage}
                    onRetryMessage={onRetryMessage}
                    onDiscardMessage={onDiscardMessage}
                    onOpenImage={onOpenImage}
                    onCallAgain={conversation.type === 'direct' ? onCallAgain : undefined}
                    onReply={onReplyMessage}
                    onEdit={onEditMessage}
                    onJumpToMessage={jumpTo}
                    pinned={!!msg._id && !!pinnedIds?.has(msg._id)}
                    onTogglePin={onTogglePin}
                    highlighted={highlightedId === msg._id}
                  />
                  {receipts.direct?.messageId === msg._id && <DirectReceipt seen={receipts.direct.seen} />}
                  {receipts.readers[msg._id] && <GroupReaders readers={receipts.readers[msg._id]} />}
                </React.Fragment>
              ))}
            </div>
          ))}
          <div ref={messagesEndRef} />
        </>
      )}
    </div>
  );
};
