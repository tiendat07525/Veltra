'use client';

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { ArrowLeft, MessageSquare } from 'lucide-react';
import { Conversation, ConversationParticipant } from '@/types/conversation';
import { Message, ReactionEmoji } from '@/types/message';
import { ImageViewerModal } from './ImageViewerModal';
import { ChatHeader } from './ChatHeader';
import { MessageList, MessageListHandle } from './MessageList';
import { MessageSearch } from './MessageSearch';
import { PinBar } from './PinBar';
import { ChatInput } from './ChatInput';
import { OfflineNotice } from './OfflineNotice';
import { InlineError } from '@/components/ui/InlineError';
import type { CallMedia } from '@/types/call';
import { ConversationInfoPanel } from '@/components/conversation/ConversationInfoPanel';
import type { GroupActions } from '@/components/conversation/GroupInfoPanel';
import { useMediaQuery } from '@/hooks/use-media-query';

// Wide enough to show the info panel next to the chat (list + chat + panel)
const DOCK_QUERY = '(min-width: 1280px)';

interface ChatWindowProps {
  conversation: Conversation | null;
  conversationName: string;
  partner: ConversationParticipant | null;
  messages: Message[];
  loadingMessages: boolean;
  hasMoreMessages?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  // files: already checked with classifyFile; replyTo: the message "Trả lời" was picked on
  onSendMessage: (content: string, files: File[], replyTo?: Message) => void;
  // New text of my message; rejects with an Error shown above the composer
  onEditMessage?: (id: string, content: string) => Promise<void>;
  onRetryMessage?: (clientMsgId: string) => void;
  onDiscardMessage?: (clientMsgId: string) => void;
  onBackMobile: () => void;
  currentUserId: string;
  messagesError: string | null;
  onRefreshMessages: () => void;
  // Rejects with an Error shown under the message
  onRevokeMessage?: (id: string) => Promise<void>;
  // Set (emoji) / remove (null) my reaction; rejects with an Error shown under the message
  onReactMessage?: (id: string, emoji: ReactionEmoji | null) => Promise<void>;
  // Groups only: rename, add / remove members, transfer ownership, leave (info panel)
  groupActions?: GroupActions;
  // Presence / typing (usePresence)
  onlineIds?: Set<string>;
  typingUserIds?: string[];
  onTyping?: (conversationId: string) => void;
  onStopTyping?: () => void;
  enterToSend?: boolean;
  isMuted?: boolean;
  onToggleMute?: () => void;
  // Failed mute / unmute of this conversation, shown under the header
  muteError?: string | null;
  onDismissMuteError?: () => void;
  // Direct conversations: start a call (header button, "Gọi lại" on call records)
  onStartCall?: (media: CallMedia) => void;
  callBusy?: boolean;
  // Pin / unpin a message; reject with an Error shown where it was asked
  onPinMessage?: (messageId: string) => Promise<void>;
  onUnpinMessage?: (messageId: string) => Promise<void>;
  // Offline times heard over the socket (usePresence)
  lastSeenById?: Record<string, string>;
}

// The open conversation: header, history, composer, and the image viewer they share
export const ChatWindow: React.FC<ChatWindowProps> = ({
  conversation,
  conversationName,
  partner,
  messages,
  loadingMessages,
  hasMoreMessages = false,
  loadingMore = false,
  onLoadMore,
  onSendMessage,
  onEditMessage,
  onRetryMessage,
  onDiscardMessage,
  onBackMobile,
  currentUserId,
  messagesError,
  onRefreshMessages,
  onRevokeMessage,
  onReactMessage,
  groupActions,
  onlineIds,
  typingUserIds,
  onTyping,
  onStopTyping,
  enterToSend,
  isMuted,
  onToggleMute,
  muteError,
  onDismissMuteError,
  onStartCall,
  callBusy = false,
  onPinMessage,
  onUnpinMessage,
  lastSeenById,
}) => {
  const [viewer, setViewer] = useState<{ url: string; name: string } | null>(null);
  // "Trả lời" / "Sửa" picked on a message of this conversation (switching conversation drops it)
  const [compose, setCompose] = useState<{ conversationId: string; mode: 'reply' | 'edit'; message: Message } | null>(
    null
  );
  const active = compose && conversation && compose.conversationId === conversation._id ? compose : null;
  // Dropped once the message is revoked (no reply to it, no edit of it)
  const live = active ? messages.find((m) => m._id === active.message._id) : undefined;
  const composing = active && live && !live.isRevoked ? { ...active, message: live } : null;
  // Search panel of this conversation (switching conversation closes it)
  const [searchFor, setSearchFor] = useState<string | null>(null);
  const searchOpen = !!conversation && searchFor === conversation._id;
  const listRef = useRef<MessageListHandle>(null);
  // Info panel: docked next to the chat on wide screens (open at start, kept while the page lives;
  // not stored: theme is the only localStorage use), otherwise a sheet over it for one conversation
  const docked = useMediaQuery(DOCK_QUERY);
  const [dockOpen, setDockOpen] = useState(true);
  const [sheetFor, setSheetFor] = useState<string | null>(null);
  // A sheet left open when the window became wide does not come back when it narrows again
  if (docked && sheetFor !== null) setSheetFor(null);
  const infoOpen = !!conversation && (docked ? dockOpen : sheetFor === conversation._id);
  // Raised by "Thêm thành viên": the panel opens at the friend picker (this conversation only)
  const [addRequest, setAddRequest] = useState<{ conversationId: string; n: number } | null>(null);
  const requestAdd = (conversationId: string) =>
    setAddRequest((prev) => ({
      conversationId,
      n: prev?.conversationId === conversationId ? prev.n + 1 : 1,
    }));
  const closeInfo = useCallback(() => {
    // The next opening starts without the friend picker
    setAddRequest(null);
    if (docked) {
      setDockOpen(false);
    } else {
      setSheetFor(null);
    }
  }, [docked]);
  const openInfo = (conversationId: string) => {
    if (docked) {
      setDockOpen(true);
    } else {
      setSheetFor(conversationId);
    }
  };
  // A sheet covers the chat: close it before showing something there
  const closeSheet = () => {
    if (docked) return;
    setAddRequest(null);
    setSheetFor(null);
  };
  const pins = conversation?.pins;
  const pinnedIds = useMemo(() => new Set((pins ?? []).map((p) => p.messageId)), [pins]);

  const nameOf = (userId: string) => {
    if (String(userId) === String(currentUserId)) return 'Bạn';
    const p = conversation?.participants.find((x) => String(x._id) === String(userId));
    return p?.displayName || p?.username || 'Người dùng';
  };

  // Empty state
  if (!conversation) {
    return (
      <div className="flex-1 h-full flex flex-col bg-app">
        <header className="h-16 px-2 border-b border-line bg-surface flex items-center shrink-0 md:hidden">
          <button
            type="button"
            onClick={onBackMobile}
            className="p-2.5 text-fg-muted hover:text-fg hover:bg-surface-2 rounded-xl transition-colors"
            aria-label="Quay lại danh sách"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <span className="ml-1 font-bold text-fg">Tin nhắn</span>
        </header>
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <div className="w-16 h-16 rounded-3xl bg-accent-soft text-accent flex items-center justify-center mb-4">
            <MessageSquare className="w-8 h-8 stroke-[1.75]" aria-hidden="true" />
          </div>
          <h3 className="text-lg font-bold text-fg mb-1">
            Chưa chọn cuộc trò chuyện nào
          </h3>
          <p className="text-xs max-w-sm text-fg-muted leading-relaxed">
            Chọn một cuộc trò chuyện từ danh sách hoặc bắt đầu tin nhắn mới.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 h-full flex min-w-0">
      <div className="flex-1 h-full flex flex-col min-w-0 bg-surface">
        <ChatHeader
          conversation={conversation}
          conversationName={conversationName}
          partner={partner}
          currentUserId={currentUserId}
          onlineIds={onlineIds}
          onBackMobile={onBackMobile}
          onToggleInfo={() => (infoOpen ? closeInfo() : openInfo(conversation._id))}
          infoOpen={infoOpen}
          onAddMembers={
            groupActions && conversation.group?.createdBy === currentUserId
              ? () => {
                  openInfo(conversation._id);
                  requestAdd(conversation._id);
                }
              : undefined
          }
          onStartCall={onStartCall}
          callDisabled={callBusy}
          lastSeenById={lastSeenById}
          onToggleSearch={() => setSearchFor(searchOpen ? null : conversation._id)}
          searchOpen={searchOpen}
        />
        <InlineError message={muteError} onDismiss={onDismissMuteError} className="mx-4 mt-2 shrink-0" />
        {searchOpen && (
          <MessageSearch
            key={conversation._id}
            conversationId={conversation._id}
            nameOf={nameOf}
            onJump={(messageId, seq) => {
              setSearchFor(null);
              listRef.current?.jumpTo(messageId, seq, 'Không tìm thấy tin nhắn');
            }}
            onClose={() => setSearchFor(null)}
          />
        )}
        {!!pins?.length && onUnpinMessage && (
          <PinBar
            pins={pins}
            nameOf={nameOf}
            onJump={(pin) => listRef.current?.jumpTo(pin.messageId, pin.seq, 'Không tìm thấy tin nhắn')}
            onUnpin={onUnpinMessage}
          />
        )}

        <MessageList
          conversation={conversation}
          messages={messages}
          currentUserId={currentUserId}
          loadingMessages={loadingMessages}
          messagesError={messagesError}
          onRefreshMessages={onRefreshMessages}
          hasMoreMessages={hasMoreMessages}
          loadingMore={loadingMore}
          onLoadMore={onLoadMore}
          onRevokeMessage={onRevokeMessage}
          onReactMessage={onReactMessage}
          onRetryMessage={onRetryMessage}
          onDiscardMessage={onDiscardMessage}
          onOpenImage={(url, name) => setViewer({ url, name })}
          onCallAgain={callBusy ? undefined : onStartCall}
          onReplyMessage={(message) => setCompose({ conversationId: conversation._id, mode: 'reply', message })}
          onEditMessage={
            onEditMessage
              ? (message) => setCompose({ conversationId: conversation._id, mode: 'edit', message })
              : undefined
          }
          pinnedIds={pinnedIds}
          onTogglePin={
            onPinMessage && onUnpinMessage
              ? (message, pinned) => (pinned ? onUnpinMessage(message._id) : onPinMessage(message._id))
              : undefined
          }
          handleRef={listRef}
        />

        <OfflineNotice />

        <ChatInput
          conversation={conversation}
          conversationName={conversationName}
          onSendMessage={onSendMessage}
          typingUserIds={typingUserIds}
          onTyping={onTyping}
          onStopTyping={onStopTyping}
          enterToSend={enterToSend}
          replyTo={composing?.mode === 'reply' ? composing.message : null}
          editing={composing?.mode === 'edit' ? composing.message : null}
          onCancelCompose={() => setCompose(null)}
          onSaveEdit={onEditMessage}
          nameOf={nameOf}
        />

        <ImageViewerModal
          isOpen={!!viewer}
          imageUrl={viewer?.url ?? null}
          caption={viewer?.name}
          onClose={() => setViewer(null)}
        />
      </div>

      {infoOpen && (
        <ConversationInfoPanel
          key={conversation._id}
          conversation={conversation}
          conversationName={conversationName}
          partner={partner}
          currentUserId={currentUserId}
          onlineIds={onlineIds}
          lastSeenById={lastSeenById}
          layout={docked ? 'docked' : 'overlay'}
          onClose={closeInfo}
          isMuted={isMuted}
          onToggleMute={onToggleMute}
          onOpenSearch={() => {
            closeSheet();
            setSearchFor(conversation._id);
          }}
          onStartVideoCall={onStartCall ? () => onStartCall('video') : undefined}
          callDisabled={callBusy}
          nameOf={nameOf}
          onJumpToPin={(pin) => {
            closeSheet();
            listRef.current?.jumpTo(pin.messageId, pin.seq, 'Không tìm thấy tin nhắn');
          }}
          onUnpin={onUnpinMessage}
          groupActions={conversation.type === 'group' ? groupActions : undefined}
          addRequest={addRequest?.conversationId === conversation._id ? addRequest.n : 0}
          onRequestAdd={() => requestAdd(conversation._id)}
          onOpenImage={(url, name) => setViewer({ url, name })}
          onJumpToMessage={(messageId, seq) => {
            closeSheet();
            listRef.current?.jumpTo(messageId, seq, 'Không tìm thấy tin nhắn');
          }}
        />
      )}
    </div>
  );
};
