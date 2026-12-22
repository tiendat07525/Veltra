import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { ConversationService } from '../src/conversation/conversation.service';
import { ConversationGroupService } from '../src/conversation/conversation-group.service';
import { Conversation } from '../src/conversation/schemas/conversation.schema';
import { Message } from '../src/messages/schemas/message.schema';
import { formatLeanConversation } from '../src/conversation/conversation.format';
import {
  groupLookupProviders,
  stubGroupChangeWrites,
} from './helpers/group-lookup-mocks';

interface PopulatedUser {
  _id: Types.ObjectId;
  username: string;
  avatarUrl?: string;
}

interface Participant {
  userId: Types.ObjectId | PopulatedUser;
  joinedAt: Date;
}

interface FormattedParticipant {
  _id: Types.ObjectId;
  username?: string;
  avatarUrl?: string | null;
}

describe('ConversationService participant user fields', () => {
  let service: ConversationService;
  let groupService: ConversationGroupService;

  const ownerId = new Types.ObjectId();
  const memberId = new Types.ObjectId();
  const conversationId = new Types.ObjectId();

  // A user who never set displayName: the client must fall back to username
  const populatedMember: PopulatedUser = {
    _id: memberId,
    username: 'no_display_name',
    avatarUrl: 'https://example.com/a.png',
  };

  const expectedSelects = [
    {
      path: 'participants.userId',
      select: 'username displayName avatarUrl lastSeenAt',
    },
    {
      path: 'lastMessage.senderId',
      select: 'username displayName avatarUrl lastSeenAt',
    },
  ];

  const mockConversationModel = {
    find: jest.fn(),
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
  };
  const mockMessageModel = { create: jest.fn() };

  // Mongoose group document: participants hold raw ObjectIds until populate() runs
  const makeGroupDocument = () => {
    const doc = {
      _id: conversationId,
      type: 'group',
      group: { name: 'Old name', createdBy: ownerId },
      participants: [
        { userId: memberId, joinedAt: new Date() },
      ] as Participant[],
      unreadCounts: {},
      save: jest.fn().mockResolvedValue(undefined),
      populate: jest.fn(),
      toObject: () => ({ _id: conversationId, type: 'group' }),
    };
    doc.populate.mockImplementation(() => {
      doc.participants = doc.participants.map((participant) => {
        const id = participant.userId as Types.ObjectId;
        return {
          ...participant,
          userId: id.equals(memberId)
            ? populatedMember
            : { _id: id, username: 'added_user' },
        };
      });
      return Promise.resolve(doc);
    });
    return doc;
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ConversationService,
        {
          provide: getModelToken(Conversation.name),
          useValue: mockConversationModel,
        },
        { provide: getModelToken(Message.name), useValue: mockMessageModel },
        ...groupLookupProviders(),
      ],
    }).compile();

    service = module.get<ConversationService>(ConversationService);

    groupService = module.get(ConversationGroupService);
    jest.clearAllMocks();
  });

  it('findAll returns username and populates every user path with it', async () => {
    const populate = jest.fn().mockReturnValue({
      lean: () =>
        Promise.resolve([
          {
            _id: conversationId,
            type: 'direct',
            participants: [{ userId: populatedMember, joinedAt: new Date() }],
          },
        ]),
    });
    mockConversationModel.find.mockReturnValue({
      sort: () => ({ populate }),
    });

    const [conversation] = (await service.findAll(ownerId.toString())) as {
      participants: FormattedParticipant[];
    }[];

    expect(populate).toHaveBeenCalledWith(expectedSelects);
    expect(conversation.participants[0]).toMatchObject({
      _id: memberId,
      username: 'no_display_name',
      avatarUrl: 'https://example.com/a.png',
    });
  });

  it('update populates participants after renaming the group', async () => {
    const doc = makeGroupDocument();
    mockConversationModel.findOne.mockResolvedValue(doc);
    // The stored group returned by the write is what gets populated
    stubGroupChangeWrites(mockConversationModel, mockMessageModel, doc);

    const result = await groupService.update(
      conversationId.toString(),
      { groupName: 'New name' },
      ownerId.toString(),
    );

    expect(doc.populate).toHaveBeenCalledWith(expectedSelects);
    expect(result.participants[0]).toMatchObject({
      _id: memberId,
      username: 'no_display_name',
    });
  });

  it('addParticipants populates every member, including the new ones', async () => {
    const doc = makeGroupDocument();
    mockConversationModel.findOne.mockResolvedValue(doc);
    const newUserId = new Types.ObjectId();
    // Stored group after the $push: the new member is in it, not yet populated
    const stored = makeGroupDocument();
    stored.participants.push({ userId: newUserId, joinedAt: new Date() });
    stubGroupChangeWrites(mockConversationModel, mockMessageModel, stored);

    const result = await groupService.addParticipants(
      conversationId.toString(),
      { userIds: [newUserId.toString()] },
      ownerId.toString(),
    );

    expect(stored.populate).toHaveBeenCalledWith(expectedSelects);
    const participants = result.participants as FormattedParticipant[];
    expect(participants.map((p) => p.username)).toEqual([
      'no_display_name',
      'added_user',
    ]);
  });
});

describe('formatLeanConversation: lastSeenAt and pins', () => {
  it('gives each participant lastSeenAt (null when unknown) and pins with string ids', () => {
    const seen = new Date('2026-12-22T08:00:00.000Z');
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();
    const messageId = new Types.ObjectId();
    const pinnedAt = new Date('2026-12-22T09:00:00.000Z');
    const formatted = formatLeanConversation({
      lastSeq: 3,
      participants: [
        { userId: { _id: a, username: 'a', lastSeenAt: seen }, lastReadSeq: 3 },
        { userId: { _id: b, username: 'b' }, lastReadSeq: 1 },
      ],
      pins: [
        {
          messageId,
          seq: 2,
          senderId: b,
          preview: 'xin chào',
          pinnedBy: a,
          pinnedAt,
        },
      ],
    });
    expect(
      (formatted.participants as { lastSeenAt: unknown }[]).map(
        (p) => p.lastSeenAt,
      ),
    ).toEqual([seen, null]);
    expect(formatted.pins).toEqual([
      {
        messageId: messageId.toString(),
        seq: 2,
        senderId: b.toString(),
        preview: 'xin chào',
        pinnedBy: a.toString(),
        pinnedAt,
      },
    ]);
    expect(formatLeanConversation({ participants: [] }).pins).toEqual([]);
  });
});
