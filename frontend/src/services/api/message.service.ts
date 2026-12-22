import api from './api';
import {
  AttachmentKind,
  Message,
  MessageEdit,
  MessagesResponse,
  ReactionEmoji,
  ReactionUpdate,
} from '@/types/message';

// `api` has no default timeout; without one a hung send would never be retried
const SEND_TIMEOUT_MS = 15_000;

export const messageService = {

  async getMessages(conversationId: string, limit = 50, beforeSeq?: number): Promise<MessagesResponse> {
    const params: Record<string, string> = { limit: String(limit) };
    if (beforeSeq !== undefined) params.beforeSeq = String(beforeSeq);
    const res = await api.get(`/conversation/${conversationId}/messages`, { params });
    return res.data;
  },

  // Gap fill: the messages right after afterSeq, oldest first; hasMore = newer ones exist
  async getMessagesAfter(conversationId: string, afterSeq: number, limit = 100): Promise<MessagesResponse> {
    const params = { limit: String(limit), afterSeq: String(afterSeq) };
    const res = await api.get(`/conversation/${conversationId}/messages`, { params });
    return res.data;
  },

  async sendMessage(params: {
    conversationId?: string;
    receiverId?: string;
    // Optional caption when attachments are present
    content?: string;
    clientMsgId: string;
    attachments?: { publicId: string; kind: AttachmentKind; name: string }[];
    // The message this one replies to
    replyToMessageId?: string;
  }): Promise<{ success: boolean; message: string; data?: Message }> {
    const res = await api.post('/message/direct', params, { timeout: SEND_TIMEOUT_MS });
    return res.data;
  },

  // New text of my message ('' removes the caption of a message with files)
  async editMessage(messageId: string, content: string): Promise<MessageEdit> {
    const res = await api.patch(`/message/${messageId}`, { content });
    return res.data.data;
  },

  async revokeMessage(messageId: string): Promise<{ success: boolean; message: string; data?: { messageId: string; conversationId: string } }> {
    const res = await api.patch(`/message/${messageId}/revoke`);
    return res.data;
  },

  async setReaction(messageId: string, emoji: ReactionEmoji): Promise<ReactionUpdate> {
    const res = await api.put(`/message/${messageId}/reaction`, { emoji });
    return res.data;
  },

  async removeReaction(messageId: string): Promise<ReactionUpdate> {
    const res = await api.delete(`/message/${messageId}/reaction`);
    return res.data;
  },
};
