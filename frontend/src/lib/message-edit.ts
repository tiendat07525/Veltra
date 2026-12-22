import type { AttachmentKind, Message, MessageAttachment, MessageEdit, ReplyRef } from '@/types/message';

// Same as the server (message.rules.ts EDIT_WINDOW_MS). Only hides "Sửa": the server decides.
export const EDIT_WINDOW_MS = 15 * 60 * 1000;
// Same as the server (message.rules.ts REPLY_PREVIEW_LENGTH)
export const REPLY_PREVIEW_LENGTH = 100;

const isStored = (m: Message) => !m.status && !String(m._id).startsWith('pending:');

// "Sửa" on my own stored text / file message, not revoked, within the window by this device's clock
export function canEditMessage(m: Message, currentUserId: string | null, now: number = Date.now()): boolean {
  if (!currentUserId || String(m.senderId) !== String(currentUserId)) return false;
  if (m.type === 'system' || m.type === 'call' || m.isRevoked || !isStored(m)) return false;
  const sentAt = Date.parse(m.createdAt);
  return Number.isFinite(sentAt) && now - sentAt <= EDIT_WINDOW_MS;
}

// "Trả lời" on any stored message except system messages and revoked ones (call records included)
export function canReplyTo(m: Message): boolean {
  return m.type !== 'system' && !m.isRevoked && isStored(m);
}

const KIND_LABELS: Record<AttachmentKind, string> = { image: 'ảnh', video: 'video', audio: 'âm thanh', file: 'tệp' };

// Same text as the server's attachmentPreview (attachment.rules.ts)
export function attachmentPreview(attachments: Pick<MessageAttachment, 'kind' | 'name'>[] | undefined): string {
  if (!attachments?.length) return '';
  if (attachments.length === 1) {
    const [only] = attachments;
    if (only.kind === 'file') return `[Tệp] ${only.name}`;
    const label = KIND_LABELS[only.kind];
    return `[${label[0].toUpperCase()}${label.slice(1)}]`;
  }
  const kinds = new Set(attachments.map((a) => a.kind));
  return kinds.size === 1
    ? `[${attachments.length} ${KIND_LABELS[attachments[0].kind]}]`
    : `[${attachments.length} tệp đính kèm]`;
}

// The quote of a message, built like the server does (message.rules.ts replyPreview); shown on the
// optimistic reply until the stored one, with the server's quote, replaces it
export function quoteOf(m: Message): ReplyRef {
  const text = m.content?.trim() ?? '';
  const chars = Array.from(text);
  const preview = text
    ? chars.length > REPLY_PREVIEW_LENGTH
      ? `${chars.slice(0, REPLY_PREVIEW_LENGTH).join('')}…`
      : text
    : attachmentPreview(m.attachments) || (m.type === 'call' ? 'Cuộc gọi' : 'Tin nhắn');
  return {
    messageId: String(m._id),
    ...(m.seq !== undefined ? { seq: m.seq } : {}),
    senderId: String(m.senderId),
    preview,
  };
}

// Newest edit known per message id (events / own PATCH responses)
export type KnownEdits = ReadonlyMap<string, { content: string; editedAt: string }>;

const isNewer = (a: string | undefined, b: string | undefined) =>
  !!a && (!b || Date.parse(a) > Date.parse(b));

// Keeps an edit only if it is newer than what is known for that message
export function rememberEdit(known: KnownEdits, edit: MessageEdit): KnownEdits {
  if (!edit.editedAt) return known;
  const id = String(edit.messageId);
  if (!isNewer(edit.editedAt, known.get(id)?.editedAt)) return known;
  return new Map(known).set(id, { content: edit.content, editedAt: edit.editedAt });
}

// A response built before an edit must not bring the old text back; a newer one wins
export function applyEdits(list: Message[], known: KnownEdits): Message[] {
  if (known.size === 0) return list;
  return list.map((m) => {
    const edit = known.get(String(m._id));
    if (!edit || !isNewer(edit.editedAt, m.editedAt)) return m;
    return { ...m, content: edit.content || undefined, editedAt: edit.editedAt };
  });
}
