import { UserBasicInfo } from './user';
import type { MessageAttachment } from './message';

export type ConversationType = 'direct' | 'group';

export type ConversationFilter = 'all' | 'direct' | 'groups' | 'unread';

export interface ConversationParticipant extends UserBasicInfo {
  joinedAt?: string;
  // Highest seq this member has read (server, only goes up): "Đã xem"
  lastReadSeq?: number;
}

// `receipt:updated`: a member's read position went up
export interface ReceiptUpdate {
  conversationId: string;
  userId: string;
  readSeq: number;
}

export interface ConversationLastMessage {
  _id?: string;
  content?: string;
  senderId?: string | UserBasicInfo;
  createdAt?: string;
  seq?: number;
}

// A pinned message (copied when pinned): the pin bar shows it without reading the message
export interface PinnedMessage {
  messageId: string;
  seq?: number;
  senderId: string;
  preview: string;
  pinnedBy: string;
  pinnedAt: string;
}

export interface ConversationGroup {
  name?: string;
  createdBy?: string;
}

export interface Conversation {
  _id: string;
  id?: string;
  name?: string;
  avatar?: string;
  description?: string;
  isMuted?: boolean;
  isPinned?: boolean;
  type: ConversationType;
  participants: ConversationParticipant[];
  group?: ConversationGroup;
  lastMessage?: ConversationLastMessage | null;
  lastMessageAt?: string;
  // Computed by the server (members who have read the newest message); not used by the UI
  seenBy?: UserBasicInfo[];
  // seq of the newest message (server-assigned)
  lastSeq?: number;
  // Computed by the server from lastSeq − lastReadSeq; never incremented or zeroed on the client
  unreadCounts?: Record<string, number>;
  // Oldest pin first (≤ 5); from the server only (conversation:updated, pin / unpin responses)
  pins?: PinnedMessage[];
  createdAt?: string;
  updatedAt?: string;
}

// Info panel file lists: media = images and videos, file = documents and audio
export type AttachmentGroup = 'media' | 'file';

// One file of a message (GET /conversation/:id/attachments), newest message first
export interface ConversationFile {
  messageId: string;
  seq: number;
  senderId: string;
  createdAt: string;
  attachment: MessageAttachment;
}
