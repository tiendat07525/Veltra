import { attachmentPreview } from './attachment.rules';
import type { Attachment, Message } from './schemas/message.schema';

// Text shown instead of a revoked message (and of a quote of one)
export const REVOKED_TEXT = 'Tin nhắn đã thu hồi';

// The sender can change the text of a message this long after sending it (frontend lib/message-edit.ts)
export const EDIT_WINDOW_MS = 15 * 60 * 1000;

// Characters of the original kept in a reply's quote
export const REPLY_PREVIEW_LENGTH = 100;

// The quote of a message at reply time: its text (cut), else its files, else the call text
export function replyPreview(
  original: Pick<Message, 'content' | 'type'> & {
    attachments?: Pick<Attachment, 'kind' | 'name'>[];
  },
): string {
  const text = original.content?.trim() ?? '';
  if (text) {
    // Code points, so an emoji is never cut in half
    const chars = Array.from(text);
    return chars.length > REPLY_PREVIEW_LENGTH
      ? `${chars.slice(0, REPLY_PREVIEW_LENGTH).join('')}…`
      : text;
  }
  const files = attachmentPreview(original.attachments ?? []);
  if (files) return files;
  return original.type === 'call' ? 'Cuộc gọi' : 'Tin nhắn';
}
