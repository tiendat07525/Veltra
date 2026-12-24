import { randomUUID } from 'crypto';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Connection, Model, Types } from 'mongoose';
import { MessageService } from '../src/messages/message.service';
import {
  Attachment,
  AttachmentKind,
  Message,
  MessageSchema,
} from '../src/messages/schemas/message.schema';
import {
  ATTACHMENTS_PAGE_SIZE,
  ConversationService,
} from '../src/conversation/conversation.service';
import { ConversationGroupService } from '../src/conversation/conversation-group.service';
import {
  Conversation,
  ConversationSchema,
} from '../src/conversation/schemas/conversation.schema';
import { User, UserSchema } from '../src/users/schemas/user.schema';
import { Friend, FriendSchema } from '../src/friend/schema/friend.schema';
import { connectTestDatabase } from './helpers/mongo-e2e';

/**
 * Files of a conversation for the info panel, against a real replica set: grouped by kind,
 * newest first and paged by seq, members only, revoked messages gone, and served by the partial
 * `{ conversationId, attachments.kind, seq }` index.
 */
describe('Conversation attachments (Real MongoDB replica set)', () => {
  let connection: Connection;
  let conversationModel: Model<Conversation>;
  let messageModel: Model<Message>;
  let userModel: Model<User>;
  let friendModel: Model<Friend>;
  let messageService: MessageService;
  let conversationService: ConversationService;

  const realtime = { emitToUser: jest.fn() };
  const notifications = { notify: jest.fn().mockResolvedValue(undefined) };
  // Cloudinary is not under test: resolve returns the stored shape of what was "uploaded"
  const attachments = {
    resolve: jest.fn().mockResolvedValue([]),
    destroy: jest.fn(),
  };

  beforeAll(async () => {
    connection = await connectTestDatabase('test_veltra_attachments');
    conversationModel = connection.model<Conversation>(
      Conversation.name,
      ConversationSchema,
    );
    messageModel = connection.model<Message>(Message.name, MessageSchema);
    userModel = connection.model<User>(User.name, UserSchema);
    friendModel = connection.model<Friend>(Friend.name, FriendSchema);
    await Promise.all([
      conversationModel.init(),
      messageModel.init(),
      userModel.init(),
      friendModel.init(),
    ]);

    const groupService = new ConversationGroupService(
      conversationModel as any,
      messageModel as any,
      userModel as any,
      friendModel as any,
      realtime as any,
      notifications as any,
      connection,
    );
    conversationService = new ConversationService(
      conversationModel as any,
      messageModel as any,
      userModel as any,
      realtime as any,
      groupService,
      notifications as any,
    );
    messageService = new MessageService(
      messageModel as any,
      conversationModel as any,
      realtime as any,
      conversationService,
      connection,
      attachments as any,
    );
  }, 30000);

  afterAll(async () => {
    if (!connection) return;
    await connection.dropDatabase();
    await connection.close();
  }, 30000);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all([
      conversationModel.deleteMany({}),
      messageModel.deleteMany({}),
      userModel.deleteMany({}),
      friendModel.deleteMany({}),
    ]);
  });

  const createUser = async (name: string) => {
    const user = await userModel.create({
      username: name,
      email: `${name}@example.com`,
      password: 'not-a-real-hash',
      displayName: name,
    });
    return user._id;
  };

  const createConversation = async (...userIds: Types.ObjectId[]) => {
    const conversation = await conversationModel.create({
      type: 'group',
      group: { name: 'Nhóm', createdBy: userIds[0] },
      participants: userIds.map((userId) => ({ userId, joinedAt: new Date() })),
      lastMessageAt: new Date(),
    });
    return conversation._id;
  };

  const RESOURCE: Record<AttachmentKind, Attachment['resourceType']> = {
    image: 'image',
    video: 'video',
    audio: 'video',
    file: 'raw',
  };

  // Sends a message with these files (kind + name each) and optional caption; returns its seq
  const sendFiles = async (
    conversationId: Types.ObjectId,
    senderId: Types.ObjectId,
    files: { kind: AttachmentKind; name: string }[],
    content?: string,
  ) => {
    const refs = files.map((f) => ({
      publicId: `veltra/${conversationId.toString()}/${senderId.toString()}/${randomUUID()}`,
      kind: f.kind,
      name: f.name,
    }));
    attachments.resolve.mockResolvedValueOnce(
      refs.map((r) => ({
        kind: r.kind,
        url: `https://res.cloudinary.com/demo/${r.publicId}`,
        publicId: r.publicId,
        resourceType: RESOURCE[r.kind],
        format: 'bin',
        bytes: 1234,
        name: r.name,
      })),
    );
    const res = await messageService.sendDirectMessage(
      {
        conversationId: conversationId.toString(),
        ...(content ? { content } : {}),
        attachments: refs,
        clientMsgId: randomUUID(),
      },
      senderId.toString(),
    );
    return res.data as unknown as { _id: string; seq: number };
  };

  const sendText = async (
    conversationId: Types.ObjectId,
    senderId: Types.ObjectId,
    content: string,
  ) =>
    messageService.sendDirectMessage(
      {
        conversationId: conversationId.toString(),
        content,
        clientMsgId: randomUUID(),
      },
      senderId.toString(),
    );

  it('groups images / videos and documents / audio, newest first, one item per file', async () => {
    const alice = await createUser('alice');
    const bob = await createUser('bob');
    const conv = await createConversation(alice, bob);

    const first = await sendFiles(conv, alice, [
      { kind: 'image', name: 'a.jpg' },
      { kind: 'file', name: 'report.pdf' },
    ]);
    await sendText(conv, bob, 'không có file');
    const second = await sendFiles(
      conv,
      bob,
      [
        { kind: 'video', name: 'clip.mp4' },
        { kind: 'image', name: 'b.jpg' },
        { kind: 'audio', name: 'voice.mp3' },
      ],
      'chú thích',
    );

    const media = await conversationService.listAttachments(
      conv.toString(),
      alice.toString(),
      'media',
    );
    expect(media.hasMore).toBe(false);
    expect(media.oldestSeq).toBe(first.seq);
    expect(
      media.items.map((i) => [i.seq, i.attachment.kind, i.attachment.name]),
    ).toEqual([
      [second.seq, 'video', 'clip.mp4'],
      [second.seq, 'image', 'b.jpg'],
      [first.seq, 'image', 'a.jpg'],
    ]);
    // What the client needs, never the Cloudinary publicId / resourceType
    expect(media.items[0]).toEqual({
      messageId: second._id.toString(),
      seq: second.seq,
      senderId: bob.toString(),
      createdAt: expect.any(Date),
      attachment: {
        kind: 'video',
        url: expect.stringMatching(/^https:\/\/res\.cloudinary\.com\//),
        name: 'clip.mp4',
        format: 'bin',
        bytes: 1234,
      },
    });

    const files = await conversationService.listAttachments(
      conv.toString(),
      bob.toString(),
      'file',
    );
    expect(files.items.map((i) => i.attachment.name)).toEqual([
      'voice.mp3',
      'report.pdf',
    ]);
  });

  it(`pages by message: ${ATTACHMENTS_PAGE_SIZE} messages, then beforeSeq = oldestSeq`, async () => {
    const alice = await createUser('alice');
    const conv = await createConversation(alice);
    const seqs: number[] = [];
    for (let i = 0; i < ATTACHMENTS_PAGE_SIZE + 2; i++) {
      seqs.push(
        (await sendFiles(conv, alice, [{ kind: 'image', name: `${i}.jpg` }]))
          .seq,
      );
    }

    const page1 = await conversationService.listAttachments(
      conv.toString(),
      alice.toString(),
      'media',
    );
    expect(page1.items).toHaveLength(ATTACHMENTS_PAGE_SIZE);
    expect(page1.hasMore).toBe(true);
    expect(page1.items[0].seq).toBe(seqs[seqs.length - 1]);
    expect(page1.oldestSeq).toBe(seqs[2]);

    const page2 = await conversationService.listAttachments(
      conv.toString(),
      alice.toString(),
      'media',
      page1.oldestSeq,
    );
    expect(page2.items.map((i) => i.seq)).toEqual([seqs[1], seqs[0]]);
    expect(page2.hasMore).toBe(false);

    // Nothing older: empty, no oldestSeq
    const empty = await conversationService.listAttachments(
      conv.toString(),
      alice.toString(),
      'media',
      seqs[0],
    );
    expect(empty).toEqual({ items: [], hasMore: false });
  });

  it('a revoked message drops out with its files', async () => {
    const alice = await createUser('alice');
    const conv = await createConversation(alice);
    const kept = await sendFiles(conv, alice, [
      { kind: 'image', name: 'kept.jpg' },
    ]);
    const revoked = await sendFiles(conv, alice, [
      { kind: 'image', name: 'gone.jpg' },
    ]);
    await messageService.revokeMessage(
      revoked._id.toString(),
      alice.toString(),
    );

    const media = await conversationService.listAttachments(
      conv.toString(),
      alice.toString(),
      'media',
    );
    expect(media.items.map((i) => i.messageId)).toEqual([kept._id.toString()]);
  });

  it('members only; other conversations never leak in', async () => {
    const alice = await createUser('alice');
    const bob = await createUser('bob');
    const eve = await createUser('eve');
    const conv = await createConversation(alice, bob);
    const other = await createConversation(eve);
    await sendFiles(conv, alice, [{ kind: 'image', name: 'ours.jpg' }]);
    await sendFiles(other, eve, [{ kind: 'image', name: 'theirs.jpg' }]);

    await expect(
      conversationService.listAttachments(
        conv.toString(),
        eve.toString(),
        'media',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    const mine = await conversationService.listAttachments(
      conv.toString(),
      bob.toString(),
      'media',
    );
    expect(mine.items.map((i) => i.attachment.name)).toEqual(['ours.jpg']);
  });

  it('refuses bad ids, kinds and beforeSeq', async () => {
    const alice = await createUser('alice');
    const conv = await createConversation(alice);
    const call = (conversationId: string, kind: unknown, beforeSeq?: number) =>
      conversationService.listAttachments(
        conversationId,
        alice.toString(),
        kind as 'media',
        beforeSeq,
      );
    await expect(call('nope', 'media')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(call(conv.toString(), 'image')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(call(conv.toString(), 'media', 0)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(call(conv.toString(), 'media', 1.5)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('is served by the partial attachments index, not a scan of every message', async () => {
    const alice = await createUser('alice');
    const conv = await createConversation(alice);
    for (let i = 0; i < 5; i++) await sendText(conv, alice, `tin ${i}`);
    await sendFiles(conv, alice, [{ kind: 'image', name: 'a.jpg' }]);

    const indexes = await messageModel.collection.indexes();
    const index = indexes.find(
      (i) => i.name === 'conversationId_1_attachments.kind_1_seq_-1',
    );
    expect(index?.partialFilterExpression).toEqual({
      'attachments.kind': { $exists: true },
    });

    const plan = await messageModel
      .find({
        conversationId: conv,
        'attachments.kind': { $in: ['image', 'video'] },
      })
      .sort({ seq: -1 })
      .limit(ATTACHMENTS_PAGE_SIZE + 1)
      .explain('executionStats');
    const stats =
      (plan as any).executionStats ?? (plan as any)[0]?.executionStats;
    const winning = JSON.stringify(
      (plan as any).queryPlanner?.winningPlan ??
        (plan as any)[0]?.queryPlanner?.winningPlan,
    );
    expect(winning).toContain('conversationId_1_attachments.kind_1_seq_-1');
    expect(winning).not.toContain('"SORT"');
    // Only the one message with files is looked at
    expect(stats.totalDocsExamined).toBe(1);
  });
});
