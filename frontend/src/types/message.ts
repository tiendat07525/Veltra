import type { CallRecord } from './call';

export type MessageType = 'text' | 'image' | 'file' | 'audio' | 'video' | 'system' | 'call';
// The fixed set the server accepts (lib/reactions.ts REACTION_EMOJIS)
export type ReactionEmoji = '👍' | '❤️' | '😂' | '😮' | '😢';

// One user's reaction; a user has at most one per message
export interface MessageReaction {
  userId: string;
  emoji: ReactionEmoji;
}

// `message:reaction` event and the PUT / DELETE /message/:id/reaction response
export interface ReactionUpdate {
  messageId: string;
  conversationId: string;
  // In reaction order; [] = none
  reactions: MessageReaction[];
  // +1 per change on the server: the highest one is the current state
  reactionsVersion: number;
}

// The message a reply quotes (stored with the reply, message_logic.md §4)
export interface ReplyRef {
  messageId: string;
  // Absent only on a quote of a legacy message without seq
  seq?: number;
  senderId: string;
  // Text (at most 100 characters + "…"), files summary or call text; "Tin nhắn đã thu hồi" once revoked
  preview: string;
  revoked?: boolean;
}

// `message:edited` event and the PATCH /message/:id response data
export interface MessageEdit {
  messageId: string;
  conversationId: string;
  seq?: number;
  // '' = the caption of a message with files was removed
  content: string;
  // What the conversation list shows when it is the newest message
  preview: string;
  // Absent only when nothing changed (same text sent again)
  editedAt?: string;
}

// Group change recorded as a system message; the actor is senderId
export type SystemAction =
  | 'member_left'
  | 'member_removed'
  | 'owner_transferred'
  | 'members_added'
  | 'group_renamed'
  | 'message_pinned';

export type AttachmentKind = 'image' | 'video' | 'audio' | 'file';

// A file on a message (stored in Cloudinary). The server never sends its storage id.
export interface MessageAttachment {
  kind: AttachmentKind;
  // https://res.cloudinary.com/… for stored files; blob: preview (or '') while an optimistic upload runs
  url: string;
  name: string;
  bytes: number;
  format?: string;
  width?: number;
  height?: number;
  duration?: number;
  // Client-only, optimistic messages: upload progress 0..1
  progress?: number;
}

export interface Message {
  _id: string;
  id?: string;
  // Client-generated UUIDv7; links an optimistic message to its stored copy. Absent on legacy messages
  clientMsgId?: string;
  // Server-assigned order within the conversation; absent only on optimistic (unsent) messages
  seq?: number;
  conversationId: string;
  senderId: string;
  content?: string;
  imgUrl?: string;
  mediaUrl?: string;
  fileName?: string;
  fileSize?: string;
  duration?: number;
  // Absent = text. 'system' messages are rendered as a centered note from `content` (server-built text),
  // 'call' messages as a call card from `call`
  type?: MessageType;
  system?: { action: SystemAction; targetIds: string[] };
  // Absent = no files. Cleared when the message is revoked (the files are deleted)
  attachments?: MessageAttachment[];
  status?: 'sending' | 'sent' | 'delivered' | 'read' | 'failed';
  // Only on type 'call': a finished call (content holds the server's text for old clients)
  call?: CallRecord;
  // Only on replies: the quoted message as it was at reply time (a revoke of it replaces preview)
  replyTo?: ReplyRef;
  // Last edit of the text by the sender (UTC ISO); absent = never edited
  editedAt?: string;
  // Absent = none (also on revoked messages)
  reactions?: MessageReaction[];
  reactionsVersion?: number;
  isPinned?: boolean;
  isDeleted?: boolean;
  isRevoked?: boolean;
  createdAt: string;
  updatedAt?: string;
}

// Response from GET /conversation/:id/messages
export interface MessagesResponse {
  // Oldest -> newest (ascending seq)
  messages: Message[];
  // Older messages exist; fetch them with beforeSeq = seq of the oldest message held
  hasMore: boolean;
}
