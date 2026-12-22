import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Conversation, ConversationFilter, ReceiptUpdate } from '@/types/conversation';
import { Message, MessageEdit } from '@/types/message';
import { UserBasicInfo, UserUpdatedEvent } from '@/types/user';
import { conversationService } from '@/services/api/conversation.service';
import { socketService } from '@/services/socket/socket.service';
import { mergeConversationList, updateParticipant, upsertConversation } from '@/lib/conversation-list';
import { foldText } from '@/lib/fold-text';
import { applyReceipt, withReadSeq } from '@/lib/receipts';
import { userNameMatches } from '@/lib/user-search';

export function useConversations(enabled: boolean = true, currentUserId: string | null = null) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filter, setFilter] = useState<ConversationFilter>('all');

  // Latest list / user for the async reload
  const conversationsRef = useRef(conversations);
  const currentUserIdRef = useRef(currentUserId);
  useEffect(() => {
    conversationsRef.current = conversations;
    currentUserIdRef.current = currentUserId;
  }, [conversations, currentUserId]);

  // Re-read the list without a loading state, keeping what changed here meanwhile.
  // One request at a time; a call during one runs it once more afterwards.
  const reloadRef = useRef({ running: false, again: false });
  // Profiles changed while the list is read: its answer may hold the old name / avatar
  const updatedUsersRef = useRef<UserBasicInfo[]>([]);
  const reload = useCallback(async () => {
    const state = reloadRef.current;
    if (state.running) {
      state.again = true;
      return;
    }
    state.running = true;
    do {
      state.again = false;
      const before = conversationsRef.current;
      updatedUsersRef.current = [];
      try {
        const incoming = await conversationService.getConversations();
        const fresh = updatedUsersRef.current.reduce(updateParticipant, incoming);
        setConversations((current) =>
          mergeConversationList(before, current, fresh, currentUserIdRef.current)
        );
        setError(null);
      } catch (err: unknown) {
        // The current list stays; the next reconnect retries
        console.error('Lỗi khi lấy danh sách hội thoại:', err);
        const apiErr = err as { response?: { data?: { message?: string } } };
        setError(apiErr?.response?.data?.message || 'Không thể tải danh sách hội thoại');
      }
    } while (state.again);
    state.running = false;
  }, []);

  const fetchConversations = useCallback(async () => {
    setLoading(true);
    setError(null);
    await reload();
    setLoading(false);
  }, [reload]);

  useEffect(() => {
    if (enabled) {
      void Promise.resolve().then(() => {
        fetchConversations();
      });
    }
  }, [fetchConversations, enabled]);

  useEffect(() => {
    const handleNewMessage = (payload: { message: Message; conversation?: Partial<Conversation> }) => {
      const newMsg = payload?.message;
      if (!newMsg) return;

      setConversations((prev) => {
        const convIndex = prev.findIndex((c) => String(c._id) === String(newMsg.conversationId));

        if (convIndex === -1) {
          void reload();
          return prev;
        }

        // The sender has read up to their own message (the server raised it in the send)
        const targetConv =
          newMsg.seq !== undefined
            ? withReadSeq(prev[convIndex], String(newMsg.senderId), newMsg.seq)
            : prev[convIndex];
        const updatedConv: Conversation = {
          ...targetConv,
          lastMessage: {
            _id: newMsg._id,
            content: newMsg.content,
            senderId: newMsg.senderId,
            createdAt: newMsg.createdAt,
            seq: newMsg.seq,
          },
          lastMessageAt: newMsg.createdAt,
          lastSeq: payload.conversation?.lastSeq ?? targetConv.lastSeq,
          unreadCounts: payload.conversation?.unreadCounts || targetConv.unreadCounts,
        };

        // Move the updated conversation to the top
        const rest = prev.filter((_, idx) => idx !== convIndex);
        return [updatedConv, ...rest];
      });
    };

    const handleRevokeMessageEvent = (payload: { messageId: string; conversationId: string; content: string; isRevoked: boolean }) => {
      setConversations((prev) =>
        prev.map((c) => {
          if (String(c._id) === String(payload.conversationId)) {
            if (c.lastMessage && String(c.lastMessage._id) === String(payload.messageId)) {
              return {
                ...c,
                lastMessage: {
                  ...c.lastMessage,
                  content: payload.content || 'Tin nhắn đã thu hồi',
                }
              };
            }
          }
          return c;
        })
      );
    };

    // The newest message was edited: the list shows its new text (the order does not change)
    const handleMessageEdited = (payload: MessageEdit) => {
      if (!payload?.conversationId || !payload.messageId) return;
      setConversations((prev) =>
        prev.map((c) =>
          String(c._id) === String(payload.conversationId) &&
          c.lastMessage &&
          String(c.lastMessage._id) === String(payload.messageId)
            ? { ...c, lastMessage: { ...c.lastMessage, content: payload.preview } }
            : c
        )
      );
    };

    // Members, owner or name changed (also how a newly added member learns about the group)
    const handleConversationUpdated = (payload: { conversation?: Conversation }) => {
      const incoming = payload?.conversation;
      if (!incoming?._id) return;
      setConversations((prev) => upsertConversation(prev, incoming));
    };

    // I left, was removed, or the conversation was deleted
    const handleConversationRemoved = (payload: { conversationId?: string }) => {
      const removedId = payload?.conversationId;
      if (!removedId) return;
      setConversations((prev) => prev.filter((c) => c._id !== removedId));
    };

    // A friend, co-member or I (any tab) changed name or avatar
    const handleUserUpdated = (payload: UserUpdatedEvent) => {
      const user = payload?.user;
      if (!user?._id) return;
      if (reloadRef.current.running) updatedUsersRef.current.push(user);
      setConversations((prev) => updateParticipant(prev, user));
    };

    // A member read further (another tab of mine too: my unread count goes down)
    const handleReceipt = (payload: ReceiptUpdate) => {
      if (!payload?.conversationId || !payload.userId || typeof payload.readSeq !== 'number') return;
      setConversations((prev) => applyReceipt(prev, payload, currentUserIdRef.current));
    };

    // Events missed while disconnected
    const handleConnect = () => void reload();

    socketService.on('connect', handleConnect);
    socketService.on('message:new', handleNewMessage);
    socketService.on('message:revoked', handleRevokeMessageEvent);
    socketService.on('message:edited', handleMessageEdited);
    socketService.on('conversation:updated', handleConversationUpdated);
    socketService.on('conversation:removed', handleConversationRemoved);
    socketService.on('user:updated', handleUserUpdated);
    socketService.on('receipt:updated', handleReceipt);
    return () => {
      socketService.off('connect', handleConnect);
      socketService.off('message:new', handleNewMessage);
      socketService.off('message:revoked', handleRevokeMessageEvent);
      socketService.off('message:edited', handleMessageEdited);
      socketService.off('conversation:updated', handleConversationUpdated);
      socketService.off('conversation:removed', handleConversationRemoved);
      socketService.off('user:updated', handleUserUpdated);
      socketService.off('receipt:updated', handleReceipt);
    };
  }, [reload]);

  const handleMarkAsSeen = useCallback(async (conversationId: string, currentUserId?: string, upToSeq?: number) => {
    try {
      const res = await conversationService.markAsSeen(conversationId, upToSeq);
      // Use the count the server computed; skip it when it is older than what the list already holds
      const myUnreadCount = res.myUnreadCount;
      if (currentUserId && typeof myUnreadCount === 'number') {
        setConversations((prev) =>
          prev.map((c) => {
            if (c._id !== conversationId) return c;
            if (res.lastSeq !== undefined && c.lastSeq !== undefined && res.lastSeq < c.lastSeq) return c;
            return { ...c, unreadCounts: { ...c.unreadCounts, [currentUserId]: myUnreadCount } };
          })
        );
      }
    } catch (err) {
      console.error('Lỗi đánh dấu đã xem:', err);
    }
  }, []);

  const createNewConversation = async (params: {
    type: 'direct' | 'group';
    participants: string[];
    groupName?: string;
  }) => {
    const newConv = await conversationService.createConversation(params);
    setConversations((prev) => {
      if (prev.some((c) => c._id === newConv._id)) {
        return prev;
      }
      return [newConv, ...prev];
    });
    return newConv;
  };

  const deleteConversation = async (conversationId: string) => {
    await conversationService.deleteConversation(conversationId);
    setConversations((prev) => prev.filter((c) => c._id !== conversationId));
  };

  // Group management: each response is the stored group, applied the same way as conversation:updated
  const applyGroup = (conversation: Conversation) =>
    setConversations((prev) => upsertConversation(prev, conversation));

  const renameGroup = async (conversationId: string, groupName: string) =>
    applyGroup(await conversationService.updateConversation(conversationId, { groupName }));

  const addMembers = async (conversationId: string, userIds: string[]) =>
    applyGroup(await conversationService.addParticipants(conversationId, userIds));

  const removeMember = async (conversationId: string, userId: string) =>
    applyGroup(await conversationService.removeParticipant(conversationId, userId));

  const transferOwner = async (conversationId: string, userId: string) =>
    applyGroup(await conversationService.transferOwnership(conversationId, userId));

  // Any member, direct or group; the response is the stored conversation (pins included)
  const pinMessage = async (conversationId: string, messageId: string) =>
    applyGroup(await conversationService.pinMessage(conversationId, messageId));

  const unpinMessage = async (conversationId: string, messageId: string) =>
    applyGroup(await conversationService.unpinMessage(conversationId, messageId));

  const leaveGroup = async (conversationId: string) => {
    await conversationService.leaveGroup(conversationId);
    setConversations((prev) => prev.filter((c) => c._id !== conversationId));
  };

  // Helper to get display name for a conversation
  const getConversationDisplayName = useCallback(
    (conv: Conversation, currentUserId: string): string => {
      if (conv.type === 'group') {
        return conv.group?.name || 'Nhóm';
      }
      // Direct: find the other participant
      const other = conv.participants.find((p) => p._id !== currentUserId);
      return other?.displayName || other?.username || 'Người dùng';
    },
    []
  );

  const filteredConversations = useMemo(() => {
    return conversations.filter((conv) => {
      const query = foldText(searchQuery.trim());
      if (query) {
        const name = conv.group?.name || '';
        const lastMsg = conv.lastMessage?.content || '';
        const matchesSearch =
          foldText(name).includes(query) ||
          // Not my own name: it would match every conversation
          conv.participants.some((p) => p._id !== currentUserId && userNameMatches(p, query)) ||
          foldText(lastMsg).includes(query);
        if (!matchesSearch) return false;
      }

      if (filter === 'direct') return conv.type === 'direct';
      if (filter === 'groups') return conv.type === 'group';
      if (filter === 'unread') {
        // Only my own unread count (unreadCounts holds every member's)
        return !!currentUserId && (conv.unreadCounts?.[currentUserId] ?? 0) > 0;
      }
      return true;
    });
  }, [conversations, searchQuery, filter, currentUserId]);

  return {
    conversations: filteredConversations,
    allConversations: conversations,
    loading,
    error,
    searchQuery,
    setSearchQuery,
    filter,
    setFilter,
    refetch: fetchConversations,
    markAsSeen: handleMarkAsSeen,
    createNewConversation,
    deleteConversation,
    renameGroup,
    addMembers,
    removeMember,
    transferOwner,
    pinMessage,
    unpinMessage,
    leaveGroup,
    getConversationDisplayName,
    setConversations,
  };
}
