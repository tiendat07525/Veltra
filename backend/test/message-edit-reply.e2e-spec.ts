import { randomUUID } from 'crypto';
import { Connection, Model, Types } from 'mongoose';
import { MessageService } from '../src/messages/message.service';
import { ConversationService } from '../src/conversation/conversation.service';
import { Message, MessageSchema } from '../src/messages/schemas/message.schema';
import {
  Conversation,
  ConversationSchema,
} from '../src/conversation/schemas/conversation.schema';
import { EDIT_WINDOW_MS } from '../src/messages/message.rules';
import { connectTestDatabase } from './helpers/mongo-e2e';

/**
 * Edit and reply against a real replica set: an edit keeps seq and the conversation order,
 * a reply's quote is read inside the send transaction (a refused reply leaves no seq gap),
 * and a revoke of the original replaces every quote of it, also when it races the reply.
 */
describe('Message edit and reply (Real MongoDB replica set)', () => {
  let connection: Connection;
  let conversationModel: Model<Conversation>;
  let messageModel: Model<Message>;
  let messageService: MessageService;
  let conversationService: ConversationService;

  const realtime = { emitToUser: jest.fn() };
  const attachments = {
    resolve: jest.fn().mockResolvedValue([]),
    destroy: jest.fn(),
  };

  beforeAll(async () => {
    connection = await connectTestDatabase('test_veltra_edit_reply');
    conversationModel = connection.model<Conversation>(
      Conversation.name,
      ConversationSchema,
    );
    messageModel = connection.model<Message>(Message.name, MessageSchema);
    await Promise.all([conversationModel.init(), messageModel.init()]);

    messageService = new MessageService(
      messageModel as any,
      conversationModel as any,
      realtime as any,
      // revokeMessage drops a pin of the message (none in these tests)
      { dropPin: () => Promise.resolve(null) } as any,
      connection,
      attachments as any,
    );
    // getMessages only reads conversations and messages
    conversationService = new ConversationService(
      conversationModel as any,
      messageModel as any,
      {} as any,
      realtime as any,
      {} as any,
      {} as any,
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
    ]);
  });

  const alice = new Types.ObjectId();
  const bob = new Types.ObjectId();

  const group = async () => {
    const conversation = await conversationModel.create({
      type: 'group',
      group: { name: 'Nhóm', createdBy: alice },
      participants: [alice, bob].map((userId) => ({
        userId,
        joinedAt: new Date(),
      })),
      lastSeq: 0,
    });
    return conversation._id.toString();
  };

  const send = async (
    conversationId: string,
    from: Types.ObjectId,
    content: string,
    replyToMessageId?: string,
  ) => {
    const res = await messageService.sendDirectMessage(
      {
        conversationId,
        content,
        clientMsgId: randomUUID(),
        ...(replyToMessageId ? { replyToMessageId } : {}),
      },
      from.toString(),
    );
    return res.data;
  };

  const oid = (id: string) => new Types.ObjectId(id);

  const emitted = (event: string) =>
    realtime.emitToUser.mock.calls.filter(([, name]) => name === event);

  it('an edit changes the text and editedAt only: same seq, same order, newer preview', async () => {
    const conversationId = await group();
    const first = await send(conversationId, alice, 'một');
    const second = await send(conversationId, alice, 'hai');
    const before = await conversationModel.findById(oid(conversationId)).lean();
    realtime.emitToUser.mockClear();

    await messageService.editMessage(second._id, alice.toString(), 'hai (sửa)');
    // Not the newest message: the list preview stays
    await messageService.editMessage(first._id, alice.toString(), 'một (sửa)');

    const after = await conversationModel.findById(oid(conversationId)).lean();
    expect(after!.lastSeq).toBe(2);
    expect(after!.lastMessageAt).toEqual(before!.lastMessageAt);
    expect(after!.lastMessage!.content).toBe('hai (sửa)');
    expect(after!.lastMessage!._id!.toString()).toBe(second._id);

    const { messages } = await conversationService.getMessages(
      conversationId,
      bob.toString(),
    );
    expect(messages.map((m) => [m.seq, m.content])).toEqual([
      [1, 'một (sửa)'],
      [2, 'hai (sửa)'],
    ]);
    expect(messages[1].editedAt).toBeInstanceOf(Date);
    expect(emitted('message:edited')).toHaveLength(4);
    expect(emitted('message:new')).toHaveLength(0);
  });

  it('the window and the revoke are part of the write', async () => {
    const conversationId = await group();
    const old = await send(conversationId, alice, 'cũ');
    // createdAt is immutable through the model
    await messageModel.collection.updateOne(
      { _id: oid(old._id) },
      { $set: { createdAt: new Date(Date.now() - EDIT_WINDOW_MS - 1000) } },
    );
    await expect(
      messageService.editMessage(old._id, alice.toString(), 'mới'),
    ).rejects.toThrow('Chỉ sửa được tin nhắn trong 15 phút sau khi gửi');

    const fresh = await send(conversationId, alice, 'mới gửi');
    await messageService.revokeMessage(fresh._id, alice.toString());
    await expect(
      messageService.editMessage(fresh._id, alice.toString(), 'x'),
    ).rejects.toThrow('Tin nhắn này đã bị thu hồi');
    await expect(
      messageService.editMessage(old._id, bob.toString(), 'x'),
    ).rejects.toThrow('Bạn không có quyền sửa tin nhắn này');
    expect(emitted('message:edited')).toHaveLength(0);
  });

  it('a non-member cannot edit (404) even their own message', async () => {
    const conversationId = await group();
    const mine = await send(conversationId, bob, 'của bob');
    await conversationModel.updateOne(
      { _id: oid(conversationId) },
      { $pull: { participants: { userId: bob } } },
    );
    await expect(
      messageService.editMessage(mine._id, bob.toString(), 'x'),
    ).rejects.toThrow('Tin nhắn không tồn tại');
    const stored = await messageModel.findById(oid(mine._id)).lean();
    expect(stored!.content).toBe('của bob');
  });

  it('a reply stores the quote at reply time; a later edit of the original does not change it', async () => {
    const conversationId = await group();
    const original = await send(conversationId, alice, 'câu hỏi?');
    const reply = await send(conversationId, bob, 'trả lời', original._id);

    expect(reply.replyTo).toEqual({
      messageId: original._id,
      seq: 1,
      senderId: alice.toString(),
      preview: 'câu hỏi?',
    });
    // The event carries the same quote
    expect(emitted('message:new').at(-1)![2].message.replyTo).toEqual(
      reply.replyTo,
    );

    await messageService.editMessage(
      original._id,
      alice.toString(),
      'câu hỏi khác',
    );
    const { messages } = await conversationService.getMessages(
      conversationId,
      alice.toString(),
    );
    expect(messages[1].replyTo).toEqual(reply.replyTo);
  });

  it('a refused reply (other conversation, system, revoked) leaves no seq behind', async () => {
    const conversationId = await group();
    const elsewhere = await group();
    const foreign = await send(elsewhere, alice, 'nhóm khác');
    const system = await messageModel.create({
      conversationId: oid(conversationId),
      senderId: alice,
      content: 'Alice đã đổi tên nhóm',
      type: 'system',
      system: { action: 'group_renamed' },
      seq: 1,
    });
    await conversationModel.updateOne(
      { _id: oid(conversationId) },
      { lastSeq: 1 },
    );
    const gone = await send(conversationId, alice, 'sẽ thu hồi');
    await messageService.revokeMessage(gone._id, alice.toString());

    await expect(send(conversationId, bob, 'x', foreign._id)).rejects.toThrow(
      'Tin nhắn được trả lời không tồn tại',
    );
    await expect(
      send(conversationId, bob, 'x', system._id.toString()),
    ).rejects.toThrow('Không thể trả lời tin hệ thống');
    await expect(send(conversationId, bob, 'x', gone._id)).rejects.toThrow(
      'Tin nhắn này đã bị thu hồi',
    );

    const ok = await send(conversationId, bob, 'được');
    expect(ok.seq).toBe(3);
    expect(
      await messageModel.countDocuments({
        conversationId: oid(conversationId),
      }),
    ).toBe(3);
  });

  it('a revoke replaces every quote of the message, also of replies racing it', async () => {
    const conversationId = await group();
    const original = await send(conversationId, alice, 'bí mật');
    const before = await send(conversationId, bob, 'trước', original._id);

    // Replies being sent while the original is revoked: each one is either refused
    // or ends up with the revoked quote, never with the text
    const racing = Array.from({ length: 8 }, (_, i) =>
      send(conversationId, bob, `đua ${i}`, original._id).then(
        (m) => m,
        () => null,
      ),
    );
    await messageService.revokeMessage(original._id, alice.toString());
    const raced = await Promise.all(racing);

    const replies = await messageModel
      .find({
        conversationId: oid(conversationId),
        'replyTo.messageId': oid(original._id),
      })
      .lean();
    expect(replies).toHaveLength(1 + raced.filter(Boolean).length);
    for (const r of replies) {
      expect(r.replyTo).toMatchObject({
        preview: 'Tin nhắn đã thu hồi',
        revoked: true,
      });
    }
    // What was emitted for a stored racing reply never holds the text either
    for (const [, , payload] of emitted('message:new')) {
      if (payload.message.seq > 2) {
        expect(payload.message.replyTo?.preview).not.toBe('bí mật');
      }
    }
    const { messages } = await conversationService.getMessages(
      conversationId,
      bob.toString(),
    );
    const shown = messages.find((m) => m._id === before._id);
    expect(shown!.replyTo).toMatchObject({
      preview: 'Tin nhắn đã thu hồi',
      revoked: true,
    });
    expect(JSON.stringify(messages)).not.toContain('bí mật');
  });
});
