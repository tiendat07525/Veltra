import { describe, expect, it } from 'vitest';
import type { ConversationFile } from '@/types/conversation';
import type { Message } from '@/types/message';
import { addMessageFiles, dropMessageFiles, filesOfMessage, mergeFirstPage } from '@/lib/conversation-files';

const item = (seq: number, name = `${seq}.jpg`): ConversationFile => ({
  messageId: `m${seq}`,
  seq,
  senderId: 'bob',
  createdAt: '2026-12-24T09:00:00.000Z',
  attachment: { kind: 'image', url: `https://res.cloudinary.com/demo/${name}`, name, bytes: 1 },
});
const seqs = (list: ConversationFile[]) => list.map((i) => i.seq);
const message = (over: Partial<Message> = {}): Message => ({
  _id: 'm7',
  conversationId: 'c1',
  senderId: 'bob',
  seq: 7,
  createdAt: '2026-12-24T09:00:00.000Z',
  attachments: [
    { kind: 'image', url: 'https://res.cloudinary.com/demo/a.jpg', name: 'a.jpg', bytes: 1 },
    { kind: 'audio', url: 'https://res.cloudinary.com/demo/v.mp3', name: 'v.mp3', bytes: 1 },
    { kind: 'video', url: 'https://res.cloudinary.com/demo/c.mp4', name: 'c.mp4', bytes: 1 },
    { kind: 'file', url: 'https://res.cloudinary.com/demo/r.pdf', name: 'r.pdf', bytes: 1 },
  ],
  ...over,
});

describe('filesOfMessage', () => {
  it('splits a message into media (image, video) and files (document, audio), in file order', () => {
    expect(filesOfMessage(message(), 'media').map((i) => i.attachment.name)).toEqual(['a.jpg', 'c.mp4']);
    expect(filesOfMessage(message(), 'file').map((i) => i.attachment.name)).toEqual(['v.mp3', 'r.pdf']);
    expect(filesOfMessage(message(), 'media')[0]).toMatchObject({ messageId: 'm7', seq: 7, senderId: 'bob' });
  });

  it('nothing for revoked, unsent (no seq) or file-less messages, nor local blob: previews', () => {
    expect(filesOfMessage(message({ isRevoked: true }), 'media')).toEqual([]);
    expect(filesOfMessage(message({ seq: undefined }), 'media')).toEqual([]);
    expect(filesOfMessage(message({ attachments: undefined }), 'media')).toEqual([]);
    expect(
      filesOfMessage(message({ attachments: [{ kind: 'image', url: 'blob:http://x/1', name: 'a', bytes: 1 }] }), 'media')
    ).toEqual([]);
  });
});

describe('addMessageFiles / dropMessageFiles', () => {
  it('places a message by seq (never by time) and only once', () => {
    const list = [item(9), item(5), item(2)];
    expect(seqs(addMessageFiles(list, [item(12)]))).toEqual([12, 9, 5, 2]);
    expect(seqs(addMessageFiles(list, [item(6)]))).toEqual([9, 6, 5, 2]);
    expect(seqs(addMessageFiles(list, [item(1)]))).toEqual([9, 5, 2, 1]);
    expect(addMessageFiles(list, [item(5)])).toBe(list);
    expect(addMessageFiles(list, [])).toBe(list);
  });

  it('a revoke drops every file of that message', () => {
    const list = [item(9), { ...item(5), attachment: { ...item(5).attachment, name: 'b' } }, item(5), item(2)];
    expect(seqs(dropMessageFiles(list, 'm5'))).toEqual([9, 2]);
    expect(dropMessageFiles(list, 'nope')).toBe(list);
  });
});

describe('mergeFirstPage', () => {
  it('replaces what the page covers and keeps older pages after it', () => {
    const shown = [item(9), item(7), item(5), item(2)];
    // m7 was revoked while offline, m11 arrived
    expect(seqs(mergeFirstPage(shown, [item(11), item(9), item(5)], 5))).toEqual([11, 9, 5, 2]);
  });

  it('an empty page (everything gone) empties the list', () => {
    expect(mergeFirstPage([item(3)], [], undefined)).toEqual([]);
  });
});
