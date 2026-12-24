import api from './api';
import { AttachmentGroup, Conversation, ConversationFile } from '@/types/conversation';

// One result of searchMessages: enough to show it and jump to it
export interface MessageSearchHit {
  _id: string;
  seq?: number;
  senderId: string;
  content?: string;
  type?: string;
  attachmentCount: number;
  createdAt: string;
}

export const conversationService = {

  async getConversations(): Promise<Conversation[]> {
    const res = await api.get('/conversation');
    return res.data.conversations || [];
  },

  async createConversation(params: {
    type: 'direct' | 'group';
    participants: string[];
    groupName?: string;
  }): Promise<Conversation> {
    const res = await api.post('/conversation', params);
    return res.data.conversation;
  },

  // upToSeq = highest seq on screen; the server never reads past it (or past lastSeq)
  async markAsSeen(
    conversationId: string,
    upToSeq?: number
  ): Promise<{ message?: string; myUnreadCount?: number; lastSeq?: number; lastReadSeq?: number }> {
    const res = await api.patch(
      `/conversation/${conversationId}/seen`,
      upToSeq !== undefined ? { upToSeq } : {}
    );
    return res.data;
  },

  async updateConversation(conversationId: string, dto: { groupName: string }): Promise<Conversation> {
    const res = await api.patch(`/conversation/${conversationId}`, dto);
    return res.data;
  },
  async addParticipants(conversationId: string, userIds: string[]): Promise<Conversation> {
    const res = await api.post(`/conversation/${conversationId}/participants`, { userIds });
    return res.data;
  },
  async deleteConversation(conversationId: string): Promise<void> {
    await api.delete(`/conversation/${conversationId}`);
  },
  // An owner must transfer ownership first (400) unless they are the last member (group deleted)
  async leaveGroup(conversationId: string): Promise<void> {
    await api.post(`/conversation/${conversationId}/leave`);
  },
  async removeParticipant(conversationId: string, userId: string): Promise<Conversation> {
    const res = await api.delete(`/conversation/${conversationId}/participants/${userId}`);
    return res.data;
  },
  async transferOwnership(conversationId: string, userId: string): Promise<Conversation> {
    const res = await api.patch(`/conversation/${conversationId}/owner`, { userId });
    return res.data;
  },

  // Text / captions of this conversation containing q (case and accents ignored), newest first, 20 a page;
  // the next page: beforeSeq = seq of the last hit
  async searchMessages(
    conversationId: string,
    q: string,
    beforeSeq?: number
  ): Promise<{ messages: MessageSearchHit[]; hasMore: boolean }> {
    const params: Record<string, string> = { q };
    if (beforeSeq !== undefined) params.beforeSeq = String(beforeSeq);
    const res = await api.get(`/conversation/${conversationId}/messages/search`, { params });
    return res.data;
  },

  // Files of this conversation for the info panel, newest message first, 30 messages a page;
  // the next page: beforeSeq = oldestSeq (absent when nothing was found)
  async listAttachments(
    conversationId: string,
    kind: AttachmentGroup,
    beforeSeq?: number
  ): Promise<{ items: ConversationFile[]; hasMore: boolean; oldestSeq?: number }> {
    const params: Record<string, string> = { kind };
    if (beforeSeq !== undefined) params.beforeSeq = String(beforeSeq);
    const res = await api.get(`/conversation/${conversationId}/attachments`, { params });
    return res.data;
  },

  // Both answer the stored conversation (pins included), applied like conversation:updated
  async pinMessage(conversationId: string, messageId: string): Promise<Conversation> {
    const res = await api.put(`/conversation/${conversationId}/pins/${messageId}`);
    return res.data;
  },
  async unpinMessage(conversationId: string, messageId: string): Promise<Conversation> {
    const res = await api.delete(`/conversation/${conversationId}/pins/${messageId}`);
    return res.data;
  },
};
