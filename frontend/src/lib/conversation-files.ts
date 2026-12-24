import type { AttachmentGroup, ConversationFile } from '@/types/conversation';
import type { AttachmentKind, Message } from '@/types/message';

// Same split as the server (ATTACHMENT_GROUP_KINDS)
export const GROUP_KINDS: Record<AttachmentGroup, AttachmentKind[]> = {
  media: ['image', 'video'],
  file: ['file', 'audio'],
};

// Only server-built Cloudinary URLs are shown or linked in the panel
export const isStoredFileUrl = (url: string) => url.startsWith('https://res.cloudinary.com/');

/**
 * The files of a stored message (message:new) that belong to `group`, as panel items.
 * Nothing for revoked messages or messages not stored yet (no seq, local blob: previews).
 */
export function filesOfMessage(message: Message, group: AttachmentGroup): ConversationFile[] {
  if (message.isRevoked || typeof message.seq !== 'number' || !message.attachments?.length) return [];
  const kinds = GROUP_KINDS[group];
  return message.attachments
    .filter((a) => kinds.includes(a.kind) && isStoredFileUrl(a.url))
    .map((attachment) => ({
      messageId: String(message._id),
      seq: message.seq as number,
      senderId: String(message.senderId),
      createdAt: message.createdAt,
      attachment,
    }));
}

/**
 * Adds the items of one message to a list kept newest message first. A message already in the
 * list is not added twice (the socket and a re-read can both bring it). Items are placed by seq,
 * never by time, so a late event lands where its message belongs.
 */
export function addMessageFiles(list: ConversationFile[], added: ConversationFile[]): ConversationFile[] {
  if (added.length === 0) return list;
  const messageId = added[0].messageId;
  if (list.some((item) => item.messageId === messageId)) return list;
  const seq = added[0].seq;
  const at = list.findIndex((item) => item.seq < seq);
  return at === -1 ? [...list, ...added] : [...list.slice(0, at), ...added, ...list.slice(at)];
}

// A revoked message takes its files with it
export function dropMessageFiles(list: ConversationFile[], messageId: string): ConversationFile[] {
  return list.some((item) => item.messageId === messageId)
    ? list.filter((item) => item.messageId !== messageId)
    : list;
}

/**
 * The first page read again (socket reconnect): it replaces what it covers (seq ≥ its oldest
 * message, so revokes missed meanwhile drop out) and older pages already loaded stay after it.
 */
export function mergeFirstPage(
  list: ConversationFile[],
  page: ConversationFile[],
  pageOldestSeq: number | undefined
): ConversationFile[] {
  if (pageOldestSeq === undefined) return page;
  return [...page, ...list.filter((item) => item.seq < pageOldestSeq)];
}
