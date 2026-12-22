import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { model, Schema, Types } from 'mongoose';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConversationService } from '../src/conversation/conversation.service';
import { AttachmentService } from '../src/messages/attachment.service';
import { MessageService } from '../src/messages/message.service';
import {
  Conversation,
  ConversationSchema,
  getDirectKey,
} from '../src/conversation/schemas/conversation.schema';
import { Message, MessageSchema } from '../src/messages/schemas/message.schema';
import { CreateMessageDto } from '../src/messages/dto/create-message.dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RealtimeService } from '../src/realtime/realtime.service';
import {
  allowAllGroupLookups,
  groupLookupProviders,
} from './helpers/group-lookup-mocks';

describe('FULLAUDIT-010: Direct Conversation Deduplication & Concurrency Protection', () => {
  let conversationService: ConversationService;
  let messageService: MessageService;

  const userAId = new Types.ObjectId('670000000000000000000001');
  const userBId = new Types.ObjectId('670000000000000000000002');
  const userCId = new Types.ObjectId('670000000000000000000003');

  const mockConversationModel: any = {
    findOne: jest.fn(),
    findById: jest.fn(),
    create: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    findOneAndUpdate: jest.fn(),
    exists: jest.fn(),
  };

  const mockMessageModel: any = {
    create: jest.fn(),
    findOne: jest.fn(),
  };

  // userModel.exists answers "does the receiver exist" (default: yes)
  let lookups: ReturnType<typeof allowAllGroupLookups>;

  const mockRealtimeService = {
    emitToUser: jest.fn(),
  };

  // Runs the send callback directly; a thrown error stands for an aborted transaction
  const session = { id: 'test-session' };
  const mockConnection = {
    transaction: jest.fn((fn: (s: typeof session) => Promise<unknown>) =>
      fn(session),
    ),
  };

  // conversationModel.findOneAndUpdate inside the send transaction: the $inc call
  // and the $set call both see lastSeq = nextSeq (the seq given to the new message)
  const sendUpdates =
    (conversation: Record<string, unknown>, nextSeq = 1) =>
    () =>
      Promise.resolve({ ...conversation, lastSeq: nextSeq });

  // The arguments of messageModel.create([doc], { session })
  const createdDoc = (call = 0) => {
    const [docs, options] = mockMessageModel.create.mock.calls[call] as [
      Record<string, unknown>[],
      unknown,
    ];
    expect(options).toEqual({ session });
    return docs[0];
  };

  beforeEach(async () => {
    lookups = allowAllGroupLookups();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ConversationService,
        MessageService,
        {
          provide: getModelToken(Conversation.name),
          useValue: mockConversationModel,
        },
        {
          provide: getModelToken(Message.name),
          useValue: mockMessageModel,
        },
        ...groupLookupProviders(lookups),
        { provide: getConnectionToken(), useValue: mockConnection },
        {
          provide: RealtimeService,
          useValue: mockRealtimeService,
        },
        // Text-only sends: no files to resolve
        {
          provide: AttachmentService,
          useValue: {
            resolve: jest.fn().mockResolvedValue([]),
            destroy: jest.fn(),
          },
        },
      ],
    }).compile();

    conversationService = module.get<ConversationService>(ConversationService);
    messageService = module.get<MessageService>(MessageService);

    jest.clearAllMocks();
  });

  describe('1. Canonical Key Function (getDirectKey)', () => {
    it('should generate identical canonical keys regardless of argument order (symmetry)', () => {
      const keyAB = getDirectKey(userAId, userBId);
      const keyBA = getDirectKey(userBId, userAId);

      expect(keyAB).toBe(`${userAId.toString()}:${userBId.toString()}`);
      expect(keyBA).toBe(`${userAId.toString()}:${userBId.toString()}`);
      expect(keyAB).toBe(keyBA);
    });

    it('should generate different canonical keys for different user pairs', () => {
      const keyAB = getDirectKey(userAId, userBId);
      const keyAC = getDirectKey(userAId, userCId);

      expect(keyAB).not.toBe(keyAC);
    });
  });

  describe('2. Schema Index Definition', () => {
    it('should define a partial unique index on directKey ensuring group chats are unaffected', () => {
      const indexes = ConversationSchema.indexes();
      const directKeyIndex = indexes.find(
        ([fields]) => (fields as any).directKey === 1,
      );

      expect(directKeyIndex).toBeDefined();
      const options = directKeyIndex![1] as any;
      expect(options.unique).toBe(true);
      expect(options.partialFilterExpression).toEqual({
        directKey: { $type: 'string' },
      });
    });
  });

  describe('3. ConversationService.create (Direct Conversations)', () => {
    const mockPopulatedConversation = (
      id: Types.ObjectId,
      directKey: string,
    ) => ({
      _id: id,
      type: 'direct',
      directKey,
      participants: [
        {
          userId: { _id: userAId, displayName: 'User A', avatarUrl: null },
          joinedAt: new Date(),
        },
        {
          userId: { _id: userBId, displayName: 'User B', avatarUrl: null },
          joinedAt: new Date(),
        },
      ],
      unreadCounts: new Map(),
      toObject: function () {
        return {
          _id: this._id,
          type: this.type,
          directKey: this.directKey,
          participants: this.participants,
          unreadCounts: {},
        };
      },
      populate: jest.fn().mockResolvedValue(true),
    });

    it('should create a new direct conversation with directKey when none exists', async () => {
      const convId = new Types.ObjectId();
      const expectedKey = getDirectKey(userAId, userBId);
      const createdConv = mockPopulatedConversation(convId, expectedKey);

      // findOne returns null -> none exists
      mockConversationModel.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue(null),
      });

      mockConversationModel.create.mockResolvedValue(createdConv);

      const result = await conversationService.create(
        {
          type: 'direct',
          participants: [userBId.toString()],
        },
        userAId.toString(),
      );

      expect(mockConversationModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'direct',
          directKey: expectedKey,
          participants: expect.arrayContaining([
            expect.objectContaining({ userId: userAId }),
            expect.objectContaining({ userId: userBId }),
          ]),
        }),
      );
      expect(result._id).toEqual(convId);
    });

    it('should return existing conversation when one already exists (repeated request)', async () => {
      const convId = new Types.ObjectId();
      const expectedKey = getDirectKey(userAId, userBId);
      const existingConv = mockPopulatedConversation(convId, expectedKey);

      // findOne finds existing conversation
      mockConversationModel.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue(existingConv),
      });

      const result = await conversationService.create(
        {
          type: 'direct',
          participants: [userBId.toString()],
        },
        userAId.toString(),
      );

      expect(mockConversationModel.create).not.toHaveBeenCalled();
      expect(result._id).toEqual(convId);
    });

    it('should return the existing conversation when participant order is reversed (B requests A)', async () => {
      const convId = new Types.ObjectId();
      const expectedKey = getDirectKey(userAId, userBId);
      const existingConv = mockPopulatedConversation(convId, expectedKey);

      mockConversationModel.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue(existingConv),
      });

      // User B creates with participant User A
      const result = await conversationService.create(
        {
          type: 'direct',
          participants: [userAId.toString()],
        },
        userBId.toString(),
      );

      // Verify the query checked for the symmetric canonical key
      expect(mockConversationModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'direct',
          $or: expect.arrayContaining([{ directKey: expectedKey }]),
        }),
      );
      expect(mockConversationModel.create).not.toHaveBeenCalled();
      expect(result._id).toEqual(convId);
    });

    it('should never match or reuse a group conversation as a direct chat', async () => {
      const convId = new Types.ObjectId();
      const expectedKey = getDirectKey(userAId, userBId);
      const createdConv = mockPopulatedConversation(convId, expectedKey);

      // findOne with type: 'direct' returns null because only group exists
      mockConversationModel.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue(null),
      });
      mockConversationModel.create.mockResolvedValue(createdConv);

      const result = await conversationService.create(
        {
          type: 'direct',
          participants: [userBId.toString()],
        },
        userAId.toString(),
      );

      // Verify findOne strictly queried with type: 'direct'
      expect(mockConversationModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'direct' }),
      );
      expect(mockConversationModel.create).toHaveBeenCalled();
      expect(result._id).toEqual(convId);
    });

    it('should reject creating a direct conversation with oneself (400 Bad Request)', async () => {
      await expect(
        conversationService.create(
          {
            type: 'direct',
            participants: [userAId.toString()],
          },
          userAId.toString(),
        ),
      ).rejects.toThrow(
        new BadRequestException('Không thể tự tạo hội thoại với chính mình'),
      );
    });

    it('should reject creating direct conversation with invalid participant count', async () => {
      await expect(
        conversationService.create(
          {
            type: 'direct',
            participants: [userBId.toString(), userCId.toString()],
          },
          userAId.toString(),
        ),
      ).rejects.toThrow(
        new BadRequestException('Hội thoại trực tiếp cần 2 người'),
      );
    });

    it('should reject a direct conversation with a user that does not exist (404) without creating one', async () => {
      lookups.userModel.exists.mockResolvedValue(null);
      const ghostId = new Types.ObjectId();

      await expect(
        conversationService.create(
          { type: 'direct', participants: [ghostId.toString()] },
          userAId.toString(),
        ),
      ).rejects.toThrow(new NotFoundException('Người nhận không tồn tại'));

      expect(lookups.userModel.exists).toHaveBeenCalledWith({ _id: ghostId });
      expect(mockConversationModel.findOne).not.toHaveBeenCalled();
      expect(mockConversationModel.create).not.toHaveBeenCalled();
    });

    it('should handle concurrency collision (E11000 duplicate key) and return winning conversation', async () => {
      const convId = new Types.ObjectId();
      const expectedKey = getDirectKey(userAId, userBId);
      const winningConv = mockPopulatedConversation(convId, expectedKey);

      // First findOne returns null (simulating concurrent gap)
      // Second findOne returns the winning conversation created by concurrent thread
      mockConversationModel.findOne
        .mockReturnValueOnce({
          sort: jest.fn().mockResolvedValue(null),
        })
        .mockResolvedValueOnce(winningConv);

      // create throws MongoServerError E11000
      const duplicateKeyError: any = new Error(
        'E11000 duplicate key error collection: veltra.conversations index: directKey_1 dup key',
      );
      duplicateKeyError.code = 11000;
      mockConversationModel.create.mockRejectedValue(duplicateKeyError);

      const result = await conversationService.create(
        {
          type: 'direct',
          participants: [userBId.toString()],
        },
        userAId.toString(),
      );

      expect(result._id).toEqual(convId);
    });
  });

  describe('4. MessageService.sendDirectMessage (Deduplication & Reuse)', () => {
    const mockExistingConversation = (convId: Types.ObjectId) => ({
      _id: convId,
      type: 'direct',
      participants: [
        { userId: userAId, joinedAt: new Date() },
        { userId: userBId, joinedAt: new Date() },
      ],
      lastMessage: null,
      lastMessageAt: new Date(),
      unreadCounts: new Map(),
    });

    const mockMessageDoc = (msgId: Types.ObjectId, convId: Types.ObjectId) => ({
      _id: msgId,
      conversationId: convId,
      senderId: userAId,
      content: 'Hello World',
      createdAt: new Date(),
      updatedAt: new Date(),
      toObject: function () {
        return {
          _id: this._id,
          conversationId: this.conversationId,
          senderId: this.senderId,
          content: this.content,
          createdAt: this.createdAt,
          updatedAt: this.updatedAt,
        };
      },
    });

    it('should find and reuse existing direct conversation when conversationId is omitted', async () => {
      const convId = new Types.ObjectId();
      const msgId = new Types.ObjectId();
      const existingConv = mockExistingConversation(convId);
      const savedMsg = mockMessageDoc(msgId, convId);

      mockConversationModel.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue(existingConv),
      });
      mockMessageModel.create.mockResolvedValue([savedMsg]);
      mockConversationModel.findOneAndUpdate.mockImplementation(
        sendUpdates(existingConv),
      );

      const result = await messageService.sendDirectMessage(
        {
          receiverId: userBId.toString(),
          content: 'Hello World',
        },
        userAId.toString(),
      );

      // Verify conversation was reused rather than creating a new one
      expect(mockConversationModel.create).not.toHaveBeenCalled();
      expect(createdDoc()).toEqual(
        expect.objectContaining({
          conversationId: convId,
          senderId: userAId,
          content: 'Hello World',
        }),
      );
      expect(result.success).toBe(true);
      expect(result.data.conversationId).toBe(convId.toString());
    });

    it('should reuse existing direct conversation when recipient replies without conversationId', async () => {
      const convId = new Types.ObjectId();
      const msgId = new Types.ObjectId();
      const existingConv = mockExistingConversation(convId);
      const replyMsg = {
        _id: msgId,
        conversationId: convId,
        senderId: userBId,
        content: 'Hi back',
        createdAt: new Date(),
        updatedAt: new Date(),
        toObject: () => ({
          _id: msgId,
          conversationId: convId,
          senderId: userBId,
          content: 'Hi back',
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      };

      mockConversationModel.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue(existingConv),
      });
      mockMessageModel.create.mockResolvedValue([replyMsg]);
      mockConversationModel.findOneAndUpdate.mockImplementation(
        sendUpdates(existingConv),
      );

      const result = await messageService.sendDirectMessage(
        {
          receiverId: userAId.toString(), // User B replies to User A
          content: 'Hi back',
        },
        userBId.toString(),
      );

      expect(mockConversationModel.create).not.toHaveBeenCalled();
      expect(result.data.conversationId).toBe(convId.toString());
    });

    it('should create new conversation with directKey when none exists for receiverId', async () => {
      const convId = new Types.ObjectId();
      const msgId = new Types.ObjectId();
      const newConv = mockExistingConversation(convId);
      const savedMsg = mockMessageDoc(msgId, convId);
      const expectedKey = getDirectKey(userAId, userBId);

      // findOne returns null -> none exists
      mockConversationModel.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue(null),
      });
      mockConversationModel.create.mockResolvedValue(newConv);
      mockMessageModel.create.mockResolvedValue([savedMsg]);
      mockConversationModel.findOneAndUpdate.mockImplementation(
        sendUpdates(newConv),
      );

      const result = await messageService.sendDirectMessage(
        {
          receiverId: userBId.toString(),
          content: 'Hello World',
        },
        userAId.toString(),
      );

      expect(mockConversationModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'direct',
          directKey: expectedKey,
        }),
      );
      expect(result.data.conversationId).toBe(convId.toString());
    });

    it('should handle concurrent sendDirectMessage race condition via E11000 duplicate key recovery', async () => {
      const convId = new Types.ObjectId();
      const msgId = new Types.ObjectId();
      const winningConv = mockExistingConversation(convId);
      const savedMsg = mockMessageDoc(msgId, convId);

      // First findOne returns null, second findOne (after E11000 catch) returns winning conversation
      mockConversationModel.findOne
        .mockReturnValueOnce({
          sort: jest.fn().mockResolvedValue(null),
        })
        .mockResolvedValueOnce(winningConv);

      const duplicateKeyError: any = new Error(
        'E11000 duplicate key error collection: veltra.conversations index: directKey_1 dup key',
      );
      duplicateKeyError.code = 11000;
      mockConversationModel.create.mockRejectedValue(duplicateKeyError);

      mockMessageModel.create.mockResolvedValue([savedMsg]);
      mockConversationModel.findOneAndUpdate.mockImplementation(
        sendUpdates(winningConv),
      );

      const result = await messageService.sendDirectMessage(
        {
          receiverId: userBId.toString(),
          content: 'Concurrent Hello',
        },
        userAId.toString(),
      );

      expect(result.success).toBe(true);
      expect(result.data.conversationId).toBe(convId.toString());
    });

    it('should reject self-messaging with 400 Bad Request', async () => {
      await expect(
        messageService.sendDirectMessage(
          {
            receiverId: userAId.toString(),
            content: 'Message to self',
          },
          userAId.toString(),
        ),
      ).rejects.toThrow(
        new BadRequestException('Không thể gửi tin nhắn cho chính mình'),
      );
    });

    it('should reject request when neither conversationId nor receiverId is provided', async () => {
      await expect(
        messageService.sendDirectMessage(
          {
            content: 'Orphan message',
          },
          userAId.toString(),
        ),
      ).rejects.toThrow(
        new BadRequestException('Cần cung cấp conversationId hoặc receiverId'),
      );
    });

    it('should reject message when receiver does not exist in database (404 Not Found)', async () => {
      lookups.userModel.exists.mockResolvedValue(null);

      await expect(
        messageService.sendDirectMessage(
          {
            receiverId: new Types.ObjectId().toString(),
            content: 'Message to phantom',
          },
          userAId.toString(),
        ),
      ).rejects.toThrow(new NotFoundException('Người nhận không tồn tại'));

      expect(mockConversationModel.create).not.toHaveBeenCalled();
      expect(mockMessageModel.create).not.toHaveBeenCalled();
    });
  });

  describe('5. Message idempotency (clientMsgId)', () => {
    const clientMsgId = '019a7f3e-8c2b-7d4a-9e1f-0123456789ab';
    const convId = new Types.ObjectId();

    const conversationDoc = () => ({
      _id: convId,
      type: 'direct',
      participants: [
        { userId: userAId, joinedAt: new Date() },
        { userId: userBId, joinedAt: new Date() },
      ],
      lastMessage: null,
      lastMessageAt: new Date(),
      unreadCounts: new Map(),
    });

    const storedMessage = (withClientMsgId = true) => {
      const data = {
        _id: new Types.ObjectId(),
        conversationId: convId,
        senderId: userAId,
        content: 'Hello',
        ...(withClientMsgId ? { clientMsgId } : {}),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      return { ...data, toObject: () => data };
    };

    const send = (withClientMsgId = true) =>
      messageService.sendDirectMessage(
        {
          conversationId: convId.toString(),
          content: 'Hello',
          ...(withClientMsgId ? { clientMsgId } : {}),
        },
        userAId.toString(),
      );

    beforeEach(() => {
      mockConversationModel.findById.mockResolvedValue(conversationDoc());
      mockConversationModel.findOneAndUpdate.mockImplementation(
        sendUpdates(conversationDoc()),
      );
    });

    it('should store clientMsgId and return it in the response and the message:new payload', async () => {
      const saved = storedMessage();
      mockMessageModel.findOne.mockResolvedValue(null);
      mockMessageModel.create.mockResolvedValue([saved]);

      const result = await send();

      expect(mockMessageModel.findOne).toHaveBeenCalledWith({
        conversationId: convId,
        senderId: userAId,
        clientMsgId,
      });
      expect(createdDoc()).toEqual(expect.objectContaining({ clientMsgId }));
      expect(result.data.clientMsgId).toBe(clientMsgId);
      expect(mockRealtimeService.emitToUser).toHaveBeenCalledTimes(2);
      expect(mockRealtimeService.emitToUser).toHaveBeenCalledWith(
        userBId.toString(),
        'message:new',
        expect.objectContaining({
          message: expect.objectContaining({ clientMsgId }),
        }),
      );
    });

    it('should return the stored message for a retried send without creating, counting or emitting again', async () => {
      const existing = storedMessage();
      mockMessageModel.findOne.mockResolvedValue(existing);

      const result = await send();

      expect(mockMessageModel.create).not.toHaveBeenCalled();
      expect(mockConversationModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mockRealtimeService.emitToUser).not.toHaveBeenCalled();
      expect(result).toEqual({
        success: true,
        message: 'Thành công',
        data: expect.objectContaining({
          _id: existing._id.toString(),
          clientMsgId,
        }),
      });
    });

    it('should return the winning message when a concurrent copy of the send hits the unique index', async () => {
      const winner = storedMessage();
      mockMessageModel.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner);
      const duplicateKeyError: any = new Error(
        'E11000 duplicate key error collection: veltra.messages index: conversationId_1_senderId_1_clientMsgId_1',
      );
      duplicateKeyError.code = 11000;
      mockMessageModel.create.mockRejectedValue(duplicateKeyError);

      const result = await send();

      expect(result.data._id).toBe(winner._id.toString());
      // Only the seq $inc ran, inside the transaction that the error aborted (rolled back);
      // lastMessage was never updated and nothing was emitted
      const updates = mockConversationModel.findOneAndUpdate.mock.calls.map(
        (c: unknown[]) => c[1] as Record<string, unknown>,
      );
      expect(updates).toEqual([{ $inc: { lastSeq: 1 } }]);
      expect(mockRealtimeService.emitToUser).not.toHaveBeenCalled();
    });

    it('should keep the legacy flow when no clientMsgId is sent', async () => {
      const saved = storedMessage(false);
      mockMessageModel.create.mockResolvedValue([saved]);

      const result = await send(false);

      expect(mockMessageModel.findOne).not.toHaveBeenCalled();
      expect(createdDoc()).not.toHaveProperty('clientMsgId');
      expect(result.data).not.toHaveProperty('clientMsgId');
      expect(mockRealtimeService.emitToUser).toHaveBeenCalledTimes(2);
    });

    it('should not swallow a duplicate-key error when no clientMsgId was sent', async () => {
      const duplicateKeyError: any = new Error('E11000 duplicate key error');
      duplicateKeyError.code = 11000;
      mockMessageModel.create.mockRejectedValue(duplicateKeyError);

      await expect(send(false)).rejects.toBe(duplicateKeyError);
    });

    it('should define a partial unique index on (conversationId, senderId, clientMsgId)', () => {
      const index = MessageSchema.indexes().find(
        ([fields]) => (fields as any).clientMsgId === 1,
      );

      expect(index).toBeDefined();
      expect(index![0]).toEqual({
        conversationId: 1,
        senderId: 1,
        clientMsgId: 1,
      });
      expect(index![1]).toEqual(
        expect.objectContaining({
          unique: true,
          partialFilterExpression: { clientMsgId: { $type: 'string' } },
        }),
      );
    });

    describe('CreateMessageDto.clientMsgId', () => {
      const errorsFor = async (value: unknown) => {
        const dto = plainToInstance(CreateMessageDto, {
          conversationId: convId.toString(),
          content: 'Hello',
          clientMsgId: value,
        });
        const errors = await validate(dto);
        return errors.filter((e) => e.property === 'clientMsgId');
      };

      it('should accept a UUIDv7 and require it', async () => {
        expect(await errorsFor(clientMsgId)).toHaveLength(0);
        expect(await errorsFor(undefined)).toHaveLength(1);
        expect(await errorsFor(null)).toHaveLength(1);
      });

      it('should reject a UUIDv4, a non-string and garbage', async () => {
        expect(
          await errorsFor('3b241101-e2bb-4255-8caf-4136c566a962'),
        ).toHaveLength(1);
        expect(await errorsFor(123)).toHaveLength(1);
        expect(await errorsFor('not-a-uuid')).toHaveLength(1);
        expect(await errorsFor({ $ne: null })).toHaveLength(1);
      });
    });
  });

  describe('6. Server-assigned seq (send transaction)', () => {
    const convId = new Types.ObjectId();

    // After the send: lastSeq 5; sender already read 4, receiver read 3
    const conversationDoc = () => ({
      _id: convId,
      type: 'direct',
      participants: [
        { userId: userAId, joinedAt: new Date(), lastReadSeq: 5 },
        { userId: userBId, joinedAt: new Date(), lastReadSeq: 3 },
      ],
      lastMessage: null,
      lastMessageAt: new Date(),
    });

    const storedMessage = (seq: number) => {
      const data = {
        _id: new Types.ObjectId(),
        conversationId: convId,
        senderId: userAId,
        content: 'Hello',
        seq,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      return { ...data, toObject: () => data };
    };

    const send = () =>
      messageService.sendDirectMessage(
        { conversationId: convId.toString(), content: 'Hello' },
        userAId.toString(),
      );

    beforeEach(() => {
      mockConversationModel.findById.mockResolvedValue(conversationDoc());
      mockConversationModel.findOneAndUpdate.mockImplementation(
        sendUpdates(conversationDoc(), 5),
      );
      mockMessageModel.create.mockResolvedValue([storedMessage(5)]);
    });

    it('should take seq from the $inc and store the message with it, all in one transaction', async () => {
      const result = await send();

      expect(mockConnection.transaction).toHaveBeenCalledTimes(1);
      expect(mockConversationModel.findOneAndUpdate).toHaveBeenNthCalledWith(
        1,
        { _id: convId, 'participants.userId': userAId },
        { $inc: { lastSeq: 1 } },
        { new: true, session },
      );
      expect(createdDoc()).toEqual(expect.objectContaining({ seq: 5 }));
      expect(result.data.seq).toBe(5);
    });

    it.each([
      [
        'removed from the conversation',
        { _id: convId },
        new BadRequestException('Bạn không có quyền gửi tin nhắn'),
      ],
      [
        'in a conversation deleted meanwhile',
        null,
        new NotFoundException('Không tìm thấy hội thoại'),
      ],
    ])(
      'should store and emit nothing when the sender is %s before the write',
      async (_case, existing, expected) => {
        // resolveConversation still saw the sender; the conditional $inc matches nothing
        mockConversationModel.findOneAndUpdate.mockResolvedValue(null);
        const inSession = jest.fn().mockResolvedValue(existing);
        mockConversationModel.exists.mockReturnValue({ session: inSession });
        jest.spyOn(console, 'error').mockImplementation(() => undefined);

        await expect(send()).rejects.toThrow(expected);

        expect(mockConversationModel.exists).toHaveBeenCalledWith({
          _id: convId,
        });
        expect(inSession).toHaveBeenCalledWith(session);
        expect(mockConversationModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(mockMessageModel.create).not.toHaveBeenCalled();
        expect(mockRealtimeService.emitToUser).not.toHaveBeenCalled();
      },
    );

    it('should set lastMessage with its seq and raise only the sender lastReadSeq with $max', async () => {
      await send();

      const [filter, update, options] =
        mockConversationModel.findOneAndUpdate.mock.calls[1];
      expect(filter).toEqual({ _id: convId });
      expect(update.$set.lastMessage).toEqual(
        expect.objectContaining({ seq: 5, senderId: userAId }),
      );
      expect(update.$max).toEqual({ 'participants.$[me].lastReadSeq': 5 });
      expect(update).not.toHaveProperty('$inc');
      expect(options).toEqual({
        new: true,
        session,
        arrayFilters: [{ 'me.userId': userAId }],
      });
    });

    it('should emit seq, lastSeq and unread counts computed from lastReadSeq', async () => {
      await send();

      expect(mockRealtimeService.emitToUser).toHaveBeenCalledWith(
        userBId.toString(),
        'message:new',
        {
          message: expect.objectContaining({ seq: 5 }),
          conversation: expect.objectContaining({
            lastSeq: 5,
            unreadCounts: {
              [userAId.toString()]: 0,
              [userBId.toString()]: 2,
            },
          }),
        },
      );
    });

    it('should not emit when the transaction fails', async () => {
      mockConversationModel.findOneAndUpdate.mockImplementation(
        (_f: unknown, update: { $inc?: unknown }) =>
          update.$inc
            ? Promise.resolve({ ...conversationDoc(), lastSeq: 5 })
            : Promise.reject(new Error('write conflict')),
      );

      await expect(send()).rejects.toThrow('write conflict');
      expect(mockRealtimeService.emitToUser).not.toHaveBeenCalled();
    });

    it('should define a unique, non-partial (conversationId, seq) index and no longer the createdAt one', () => {
      const indexes = MessageSchema.indexes();
      const seqIndex = indexes.find(([fields]) => (fields as any).seq === 1);

      expect(seqIndex).toEqual([
        { conversationId: 1, seq: 1 },
        expect.objectContaining({ unique: true }),
      ]);
      expect(seqIndex![1]).not.toHaveProperty('partialFilterExpression');
      expect(
        indexes.some(
          ([fields]) =>
            (fields as any).conversationId === 1 &&
            (fields as any).createdAt === -1,
        ),
      ).toBe(false);
    });

    it('should default lastSeq and lastReadSeq to 0', () => {
      const conversation = new (mongooseModelFor(ConversationSchema))({
        type: 'group',
        participants: [{ userId: userAId }],
      });

      expect(conversation.get('lastSeq')).toBe(0);
      expect(conversation.get('participants.0.lastReadSeq')).toBe(0);
    });
  });
});

// Builds a throwaway model to apply schema defaults without a database connection
function mongooseModelFor(schema: Schema) {
  const name = `SeqDefaults${Math.random().toString(36).slice(2)}`;
  return model(name, schema);
}
