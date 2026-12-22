import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Connection, Model, Types } from 'mongoose';
import { MessageService } from '../src/messages/message.service';
import { Message, MessageSchema } from '../src/messages/schemas/message.schema';
import { ConversationService } from '../src/conversation/conversation.service';
import { ConversationGroupService } from '../src/conversation/conversation-group.service';
import {
  Conversation,
  ConversationSchema,
  MAX_PINS,
} from '../src/conversation/schemas/conversation.schema';
import { User, UserSchema } from '../src/users/schemas/user.schema';
import { Friend, FriendSchema } from '../src/friend/schema/friend.schema';
import { connectTestDatabase } from './helpers/mongo-e2e';

/**
 * Pins and message search against a real replica set: a pin is stored with its system message
 * in one transaction (seq stays gap-free), the limit holds under concurrency, a revoke unpins,
 * and search ignores accents, revoked and system messages.
 */
describe('Pins and message search (Real MongoDB replica set)', () => {
  let connection: Connection;
  let conversationModel: Model<Conversation>;
  let messageModel: Model<Message>;
  let userModel: Model<User>;
  let friendModel: Model<Friend>;
  let messageService: MessageService;
  let groupService: ConversationGroupService;
  let conversationService: ConversationService;

  const realtime = { emitToUser: jest.fn() };
  const notifications = { notify: jest.fn().mockResolvedValue(undefined) };
  const attachments = {
    resolve: jest.fn().mockResolvedValue([]),
    destroy: jest.fn(),
  };

  beforeAll(async () => {
    connection = await connectTestDatabase('test_veltra_pins');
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

    groupService = new ConversationGroupService(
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

  const createConversation = async (
    type: 'direct' | 'group',
    ...userIds: Types.ObjectId[]
  ) => {
    const conversation = await conversationModel.create({
      type,
      ...(type === 'group'
        ? { group: { name: 'Nhóm', createdBy: userIds[0] } }
        : {}),
      participants: userIds.map((userId) => ({ userId, joinedAt: new Date() })),
      lastMessageAt: new Date(),
    });
    return conversation._id;
  };

  const send = async (
    conversationId: Types.ObjectId,
    senderId: Types.ObjectId,
    content: string,
  ) => {
    const res = await messageService.sendDirectMessage(
      {
        conversationId: conversationId.toString(),
        content,
        clientMsgId: randomUUID(),
      },
      senderId.toString(),
    );
    return res.data as unknown as { _id: string; seq: number };
  };

  const seqsOf = async (conversationId: Types.ObjectId) =>
    (await messageModel.find({ conversationId }).sort({ seq: 1 }).lean()).map(
      (m) => m.seq,
    );

  describe('pins', () => {
    it('stores the pin with a system message in one transaction and tells every member', async () => {
      const [a, b] = await Promise.all(['pinA', 'pinB'].map(createUser));
      const conversationId = await createConversation('direct', a, b);
      const first = await send(conversationId, b, 'ghim tin này nhé');
      realtime.emitToUser.mockClear();

      const result = await groupService.pinMessage(
        conversationId.toString(),
        first._id,
        a.toString(),
      );

      expect(result.pins).toEqual([
        expect.objectContaining({
          messageId: first._id,
          seq: first.seq,
          senderId: b.toString(),
          preview: 'ghim tin này nhé',
          pinnedBy: a.toString(),
        }),
      ]);
      const system = await messageModel
        .findOne({ conversationId, type: 'system' })
        .lean();
      expect(system).toMatchObject({
        seq: 2,
        content: 'pinA đã ghim một tin nhắn',
        system: { action: 'message_pinned' },
      });
      expect(await seqsOf(conversationId)).toEqual([1, 2]);
      const events = realtime.emitToUser.mock.calls.map((c) => [c[0], c[1]]);
      expect(events).toEqual(
        expect.arrayContaining([
          [a.toString(), 'conversation:updated'],
          [b.toString(), 'conversation:updated'],
          [a.toString(), 'message:new'],
          [b.toString(), 'message:new'],
        ]),
      );

      // Pinning it again changes nothing
      realtime.emitToUser.mockClear();
      const again = await groupService.pinMessage(
        conversationId.toString(),
        first._id,
        b.toString(),
      );
      expect(again.pins).toHaveLength(1);
      expect(await seqsOf(conversationId)).toEqual([1, 2]);
      expect(realtime.emitToUser).not.toHaveBeenCalled();
    });

    it('refuses system and revoked messages, other conversations and non-members', async () => {
      const [a, b, c] = await Promise.all(
        ['refA', 'refB', 'refC'].map(createUser),
      );
      const conversationId = await createConversation('group', a, b);
      const other = await createConversation('direct', a, c);
      const msg = await send(conversationId, a, 'một');
      const foreign = await send(other, c, 'khác');
      await groupService.pinMessage(
        conversationId.toString(),
        msg._id,
        a.toString(),
      );
      const system = await messageModel
        .findOne({ conversationId, type: 'system' })
        .lean();

      await expect(
        groupService.pinMessage(
          conversationId.toString(),
          system!._id.toString(),
          a.toString(),
        ),
      ).rejects.toThrow('Không thể ghim tin hệ thống');
      await expect(
        groupService.pinMessage(
          conversationId.toString(),
          foreign._id,
          a.toString(),
        ),
      ).rejects.toThrow(NotFoundException);
      await expect(
        groupService.pinMessage(
          conversationId.toString(),
          msg._id,
          c.toString(),
        ),
      ).rejects.toThrow(NotFoundException);
      await expect(
        groupService.unpinMessage(
          conversationId.toString(),
          msg._id,
          c.toString(),
        ),
      ).rejects.toThrow(NotFoundException);

      const toRevoke = await send(conversationId, b, 'sẽ thu hồi');
      await messageService.revokeMessage(toRevoke._id, b.toString());
      await expect(
        groupService.pinMessage(
          conversationId.toString(),
          toRevoke._id,
          a.toString(),
        ),
      ).rejects.toThrow('Tin nhắn này đã bị thu hồi');
    });

    it(`allows ${MAX_PINS} pins, also when more are pinned at once, and seq stays gap-free`, async () => {
      const [a, b] = await Promise.all(['maxA', 'maxB'].map(createUser));
      const conversationId = await createConversation('group', a, b);
      const sent: { _id: string }[] = [];
      for (let i = 0; i < MAX_PINS + 3; i++)
        sent.push(await send(conversationId, a, `m${i}`));

      // MAX_PINS − 1 first, then 4 at once: exactly one more fits
      for (const msg of sent.slice(0, MAX_PINS - 1)) {
        await groupService.pinMessage(
          conversationId.toString(),
          msg._id,
          a.toString(),
        );
      }
      const results = await Promise.allSettled(
        sent
          .slice(MAX_PINS - 1)
          .map((msg) =>
            groupService.pinMessage(
              conversationId.toString(),
              msg._id,
              b.toString(),
            ),
          ),
      );
      const ok = results.filter((r) => r.status === 'fulfilled');
      expect(ok).toHaveLength(1);
      for (const r of results) {
        if (r.status === 'rejected') {
          expect(
            r.reason instanceof BadRequestException ||
              r.reason instanceof ConflictException,
          ).toBe(true);
        }
      }

      const stored = await conversationModel.findById(conversationId).lean();
      expect(stored?.pins).toHaveLength(MAX_PINS);
      // MAX_PINS + 3 messages + MAX_PINS system messages, 1..n with no gap
      const n = MAX_PINS + 3 + MAX_PINS;
      expect(await seqsOf(conversationId)).toEqual(
        Array.from({ length: n }, (_, i) => i + 1),
      );
      expect(stored?.lastSeq).toBe(n);

      // Full: a message that is not pinned yet is refused with a clear reason
      // (sent[last] may be the concurrent winner, and re-pinning is a no-op)
      const notPinned = sent
        .slice(MAX_PINS - 1)
        .find((_, i) => results[i].status === 'rejected')!;
      await expect(
        groupService.pinMessage(
          conversationId.toString(),
          notPinned._id,
          a.toString(),
        ),
      ).rejects.toThrow(`tối đa ${MAX_PINS}`);
    });

    it('unpin (any member) and a revoke both remove the pin and tell the members after the write', async () => {
      const [a, b] = await Promise.all(['unA', 'unB'].map(createUser));
      const conversationId = await createConversation('direct', a, b);
      const one = await send(conversationId, a, 'một');
      const two = await send(conversationId, a, 'hai');
      await groupService.pinMessage(
        conversationId.toString(),
        one._id,
        a.toString(),
      );
      await groupService.pinMessage(
        conversationId.toString(),
        two._id,
        b.toString(),
      );
      const seqBefore = (
        await conversationModel.findById(conversationId).lean()
      )?.lastSeq;

      realtime.emitToUser.mockImplementation(async () => {
        // The event is sent after the write: the stored conversation already has no such pin
        const stored = await conversationModel.findById(conversationId).lean();
        expect(stored?.pins?.map((p) => p.messageId.toString())).not.toContain(
          one._id,
        );
      });
      const afterUnpin = await groupService.unpinMessage(
        conversationId.toString(),
        one._id,
        b.toString(),
      );
      expect(afterUnpin.pins.map((p) => p.messageId)).toEqual([two._id]);
      expect(realtime.emitToUser).toHaveBeenCalledWith(
        a.toString(),
        'conversation:updated',
        expect.anything(),
      );
      // No system message for an unpin
      expect(
        (await conversationModel.findById(conversationId).lean())?.lastSeq,
      ).toBe(seqBefore);

      // Unpinning what is not pinned changes nothing
      realtime.emitToUser.mockReset();
      await groupService.unpinMessage(
        conversationId.toString(),
        one._id,
        a.toString(),
      );
      expect(realtime.emitToUser).not.toHaveBeenCalled();

      await messageService.revokeMessage(two._id, a.toString());
      expect(
        (await conversationModel.findById(conversationId).lean())?.pins,
      ).toEqual([]);
      expect(realtime.emitToUser).toHaveBeenCalledWith(
        b.toString(),
        'conversation:updated',
        expect.anything(),
      );
    });
  });

  describe('search', () => {
    it('finds text and captions ignoring case and accents, never revoked or system messages, newest first and paged', async () => {
      const [a, b] = await Promise.all(['seA', 'seB'].map(createUser));
      const conversationId = await createConversation('group', a, b);
      const other = await createConversation('direct', a, b);
      await send(conversationId, a, 'Hẹn gặp ở Đà Nẵng nhé');
      await send(conversationId, b, 'không liên quan');
      const revoked = await send(conversationId, b, 'đà nẵng bị thu hồi');
      await messageService.revokeMessage(revoked._id, b.toString());
      await send(other, a, 'Đà Nẵng ở cuộc khác');
      for (let i = 0; i < 22; i++)
        await send(conversationId, a, `da nang lần ${i}`);
      // A system message whose text matches
      await groupService.update(
        conversationId.toString(),
        { groupName: 'Đà Nẵng' },
        a.toString(),
      );

      const first = await conversationService.searchMessages(
        conversationId.toString(),
        b.toString(),
        '  ĐÀ nang ',
      );
      expect(first.hasMore).toBe(true);
      expect(first.messages).toHaveLength(20);
      expect(first.messages[0].content).toBe('da nang lần 21');
      const seqs = first.messages.map((m) => m.seq);
      expect([...seqs].sort((x, y) => y - x)).toEqual(seqs);

      const second = await conversationService.searchMessages(
        conversationId.toString(),
        b.toString(),
        'đà nẵng',
        seqs[seqs.length - 1],
      );
      expect(second.hasMore).toBe(false);
      expect(second.messages.map((m) => m.content)).toEqual([
        'da nang lần 1',
        'da nang lần 0',
        'Hẹn gặp ở Đà Nẵng nhé',
      ]);

      // A revoked message keeps only the revoke text: it is never a result
      expect(
        (
          await conversationService.searchMessages(
            conversationId.toString(),
            b.toString(),
            'thu hồi',
          )
        ).messages,
      ).toEqual([]);
    });

    it('members only; refuses empty, too long and non-string queries', async () => {
      const [a, b, c] = await Promise.all(
        ['sqA', 'sqB', 'sqC'].map(createUser),
      );
      const conversationId = await createConversation('direct', a, b);
      await send(conversationId, a, 'bí mật');

      await expect(
        conversationService.searchMessages(
          conversationId.toString(),
          c.toString(),
          'bí',
        ),
      ).rejects.toThrow(NotFoundException);
      for (const q of [
        '',
        '   ',
        'x'.repeat(101),
        ['bí'],
        { $ne: null },
        undefined,
      ]) {
        await expect(
          conversationService.searchMessages(
            conversationId.toString(),
            a.toString(),
            q,
          ),
        ).rejects.toThrow(BadRequestException);
      }
      // Regex characters are taken literally
      expect(
        (
          await conversationService.searchMessages(
            conversationId.toString(),
            a.toString(),
            '.*',
          )
        ).messages,
      ).toEqual([]);
    });
  });
});
