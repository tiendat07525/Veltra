import { Test, TestingModule } from '@nestjs/testing';
import { FriendService } from 'src/friend/friend.service';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Friend } from 'src/friend/schema/friend.schema';
import { FriendRequest } from 'src/friend/schema/friend-request.schema';
import { User } from 'src/users/schemas/user.schema';
import { NotificationService } from 'src/notification/notification.service';
import { RealtimeService } from 'src/realtime/realtime.service';
import { FriendGraphService } from 'src/friend/friend-graph.service';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

describe('FriendService (FULLAUDIT-007: Recipient Existence & Authorization)', () => {
  let service: FriendService;

  const mockFriendModel = {
    findOne: jest.fn(),
    create: jest.fn(),
    find: jest.fn(),
    findByIdAndDelete: jest.fn(),
  };

  const mockFriendRequestModel = {
    findOne: jest.fn(),
    create: jest.fn(),
    find: jest.fn(),
    findById: jest.fn(),
    findOneAndDelete: jest.fn(),
  };

  const mockUserModel = {
    findById: jest.fn(),
  };

  const mockNotificationService = {
    notify: jest.fn(),
    removeFriendRequestNotifications: jest.fn(),
  };

  const mockRealtime = { emitToUser: jest.fn() };
  const mockFriendGraph = {
    mutualCounts: jest.fn(() => Promise.resolve(new Map<string, number>())),
  };

  // Runs the callback directly; a thrown error stands for an aborted transaction
  const session = { id: 'test-session' };
  const mockConnection = {
    transaction: jest.fn((fn: (s: typeof session) => Promise<unknown>) =>
      fn(session),
    ),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FriendService,
        {
          provide: getModelToken(Friend.name),
          useValue: mockFriendModel,
        },
        {
          provide: getModelToken(FriendRequest.name),
          useValue: mockFriendRequestModel,
        },
        {
          provide: getModelToken(User.name),
          useValue: mockUserModel,
        },
        { provide: NotificationService, useValue: mockNotificationService },
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: RealtimeService, useValue: mockRealtime },
        { provide: FriendGraphService, useValue: mockFriendGraph },
      ],
    }).compile();

    service = module.get<FriendService>(FriendService);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('sendFriendRequest (FULLAUDIT-007 Verification)', () => {
    const senderId = new Types.ObjectId().toString();
    const recipientId = new Types.ObjectId().toString();

    it('should successfully send friend request when recipient exists and no prior relationship', async () => {
      // Mock recipient exists in database
      mockUserModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(recipientId),
        username: 'bob',
      });
      mockFriendModel.findOne.mockResolvedValue(null);
      mockFriendRequestModel.findOne.mockResolvedValue(null);
      mockFriendRequestModel.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        from: new Types.ObjectId(senderId),
        to: new Types.ObjectId(recipientId),
        message: 'Hello!',
      });

      const result = await service.sendFriendRequest(
        { to: recipientId, message: 'Hello!' },
        senderId,
      );

      expect(result.status).toBe(true);
      expect(result.message).toBe('Gửi lời mời kết bạn thành công');
      expect(mockUserModel.findById).toHaveBeenCalledWith(
        new Types.ObjectId(recipientId),
      );
      expect(mockFriendRequestModel.create).toHaveBeenCalled();
      // The recipient is notified after the request is stored
      expect(mockNotificationService.notify).toHaveBeenCalledWith(
        [new Types.ObjectId(recipientId)],
        { type: 'friend_request', actorId: new Types.ObjectId(senderId) },
      );
      expect(
        mockFriendRequestModel.create.mock.invocationCallOrder[0],
      ).toBeLessThan(
        mockNotificationService.notify.mock.invocationCallOrder[0],
      );
    });

    it('should throw NotFoundException when recipient user does not exist in database', async () => {
      // Mock recipient NOT found in database
      mockUserModel.findById.mockResolvedValue(null);

      await expect(
        service.sendFriendRequest({ to: recipientId }, senderId),
      ).rejects.toThrow(new NotFoundException('Người nhận không tồn tại'));

      expect(mockUserModel.findById).toHaveBeenCalledWith(
        new Types.ObjectId(recipientId),
      );
      expect(mockFriendRequestModel.create).not.toHaveBeenCalled();
      expect(mockNotificationService.notify).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when recipient ID is malformed', async () => {
      await expect(
        service.sendFriendRequest({ to: 'invalid-id' }, senderId),
      ).rejects.toThrow(new BadRequestException('ID người nhận không hợp lệ'));
    });

    it('should throw BadRequestException when sending friend request to self', async () => {
      await expect(
        service.sendFriendRequest({ to: senderId }, senderId),
      ).rejects.toThrow(
        new BadRequestException(
          'Người gửi và người nhận không được giống nhau',
        ),
      );
      expect(mockUserModel.findById).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when users are already friends', async () => {
      mockUserModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(recipientId),
      });
      mockFriendModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(),
      });
      mockFriendRequestModel.findOne.mockResolvedValue(null);

      await expect(
        service.sendFriendRequest({ to: recipientId }, senderId),
      ).rejects.toThrow(new BadRequestException('Bạn đã là bạn với người này'));
    });

    it('should throw BadRequestException when friend request is already pending', async () => {
      mockUserModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(recipientId),
      });
      mockFriendModel.findOne.mockResolvedValue(null);
      mockFriendRequestModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(),
      });

      await expect(
        service.sendFriendRequest({ to: recipientId }, senderId),
      ).rejects.toThrow(
        new BadRequestException(
          'Bạn đã gửi hoặc nhận lời mời kết bạn với người này',
        ),
      );
      expect(mockNotificationService.notify).not.toHaveBeenCalled();
    });
  });

  describe('sendFriendRequest: two requests at the same time', () => {
    const senderId = new Types.ObjectId().toString();
    const recipientId = new Types.ObjectId().toString();

    beforeEach(() => {
      mockUserModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(recipientId),
      });
      mockFriendModel.findOne.mockResolvedValue(null);
      mockFriendRequestModel.findOne.mockResolvedValue(null);
    });

    it('should answer 400 when the unique index refuses the second one', async () => {
      mockFriendRequestModel.create.mockRejectedValueOnce(
        Object.assign(new Error('E11000 duplicate key error'), { code: 11000 }),
      );

      await expect(
        service.sendFriendRequest({ to: recipientId }, senderId),
      ).rejects.toThrow(
        new BadRequestException(
          'Bạn đã gửi hoặc nhận lời mời kết bạn với người này',
        ),
      );
      expect(mockNotificationService.notify).not.toHaveBeenCalled();
    });

    it('should pass on any other error', async () => {
      mockFriendRequestModel.create.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.sendFriendRequest({ to: recipientId }, senderId),
      ).rejects.toThrow('db down');
    });
  });

  describe('acceptFriendRequest', () => {
    const userId = new Types.ObjectId().toString();
    const requestId = new Types.ObjectId().toString();
    const senderId = new Types.ObjectId().toString();

    it('should accept friend request when target is the current user', async () => {
      mockFriendRequestModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(requestId),
        from: new Types.ObjectId(senderId),
        to: new Types.ObjectId(userId),
      });
      mockFriendModel.findOne.mockResolvedValue(null);
      mockFriendModel.create.mockResolvedValue({});
      mockFriendRequestModel.findOneAndDelete.mockResolvedValue({});

      const result = await service.acceptFriendRequest(requestId, userId);
      expect(result.status).toBe(true);
      expect(result.message).toBe('Chấp nhận lời mời kết bạn thành công');
      // Both writes are in the one transaction
      expect(mockConnection.transaction).toHaveBeenCalledTimes(1);
      const [userA, userB] = [senderId, userId]
        .sort()
        .map((id) => new Types.ObjectId(id));
      expect(mockFriendModel.create).toHaveBeenCalledWith(
        [{ user: userA, friend: userB }],
        { session },
      );
      expect(mockFriendRequestModel.findOneAndDelete).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(requestId),
          to: new Types.ObjectId(userId),
        },
        { session },
      );
      // The sender is told; the accepter's friend_request notification is removed
      expect(mockNotificationService.notify).toHaveBeenCalledWith(
        [new Types.ObjectId(senderId)],
        { type: 'friend_accepted', actorId: new Types.ObjectId(userId) },
      );
      expect(
        mockNotificationService.removeFriendRequestNotifications,
      ).toHaveBeenCalledWith(
        new Types.ObjectId(userId),
        new Types.ObjectId(senderId),
      );
    });

    it('should answer 404 and notify nobody when the request was handled meanwhile', async () => {
      mockFriendRequestModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(requestId),
        from: new Types.ObjectId(senderId),
        to: new Types.ObjectId(userId),
      });
      mockFriendRequestModel.findOneAndDelete.mockResolvedValue(null);

      await expect(
        service.acceptFriendRequest(requestId, userId),
      ).rejects.toThrow(
        new NotFoundException('Không tìm thấy lời mời kết bạn'),
      );
      expect(mockFriendModel.create).not.toHaveBeenCalled();
      expect(mockNotificationService.notify).not.toHaveBeenCalled();
      expect(
        mockNotificationService.removeFriendRequestNotifications,
      ).not.toHaveBeenCalled();
    });

    it('should clear a request left between friends without telling the sender again', async () => {
      mockFriendRequestModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(requestId),
        from: new Types.ObjectId(senderId),
        to: new Types.ObjectId(userId),
      });
      mockFriendRequestModel.findOneAndDelete.mockResolvedValue({});
      mockFriendModel.findOne.mockResolvedValue({ _id: new Types.ObjectId() });

      const result = await service.acceptFriendRequest(requestId, userId);

      expect(result.status).toBe(true);
      expect(mockFriendModel.create).not.toHaveBeenCalled();
      expect(mockNotificationService.notify).not.toHaveBeenCalled();
      expect(
        mockNotificationService.removeFriendRequestNotifications,
      ).toHaveBeenCalledTimes(1);
    });

    it('should notify nobody when the transaction fails', async () => {
      mockFriendRequestModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(requestId),
        from: new Types.ObjectId(senderId),
        to: new Types.ObjectId(userId),
      });
      mockConnection.transaction.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.acceptFriendRequest(requestId, userId),
      ).rejects.toThrow('db down');
      expect(mockNotificationService.notify).not.toHaveBeenCalled();
      expect(
        mockNotificationService.removeFriendRequestNotifications,
      ).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException if accepting a request not addressed to caller', async () => {
      mockFriendRequestModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(requestId),
        from: new Types.ObjectId(senderId),
        to: new Types.ObjectId(), // Different recipient
      });

      await expect(
        service.acceptFriendRequest(requestId, userId),
      ).rejects.toThrow(
        new ForbiddenException('Bạn không có quyền chấp nhận lời mời này'),
      );
      expect(mockNotificationService.notify).not.toHaveBeenCalled();
      expect(
        mockNotificationService.removeFriendRequestNotifications,
      ).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException if request does not exist', async () => {
      mockFriendRequestModel.findById.mockResolvedValue(null);

      await expect(
        service.acceptFriendRequest(requestId, userId),
      ).rejects.toThrow(
        new NotFoundException('Không tìm thấy lời mời kết bạn'),
      );
    });
  });

  describe('declineFriendRequest', () => {
    const userId = new Types.ObjectId().toString();
    const requestId = new Types.ObjectId().toString();
    const senderId = new Types.ObjectId().toString();

    it('should decline friend request successfully', async () => {
      mockFriendRequestModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(requestId),
        from: new Types.ObjectId(senderId),
        to: new Types.ObjectId(userId),
      });
      mockFriendRequestModel.findOneAndDelete.mockResolvedValue({});

      const result = await service.declineFriendRequest(requestId, userId);
      expect(result.status).toBe(true);
      expect(result.message).toBe('Từ chối lời mời kết bạn thành công');
      expect(mockFriendRequestModel.findOneAndDelete).toHaveBeenCalledWith({
        _id: new Types.ObjectId(requestId),
        to: new Types.ObjectId(userId),
      });
      // No notification to the sender; the decliner's notification is removed
      expect(mockNotificationService.notify).not.toHaveBeenCalled();
      expect(
        mockNotificationService.removeFriendRequestNotifications,
      ).toHaveBeenCalledWith(
        new Types.ObjectId(userId),
        new Types.ObjectId(senderId),
      );
    });

    it('should answer 404 when the request was handled meanwhile', async () => {
      mockFriendRequestModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(requestId),
        from: new Types.ObjectId(senderId),
        to: new Types.ObjectId(userId),
      });
      mockFriendRequestModel.findOneAndDelete.mockResolvedValue(null);

      await expect(
        service.declineFriendRequest(requestId, userId),
      ).rejects.toThrow(
        new NotFoundException('Không tìm thấy lời mời kết bạn'),
      );
      expect(
        mockNotificationService.removeFriendRequestNotifications,
      ).not.toHaveBeenCalled();
    });

    it('should not touch notifications when declining a request addressed to someone else', async () => {
      mockFriendRequestModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(requestId),
        from: new Types.ObjectId(senderId),
        to: new Types.ObjectId(),
      });

      await expect(
        service.declineFriendRequest(requestId, userId),
      ).rejects.toThrow(ForbiddenException);
      expect(mockFriendRequestModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(
        mockNotificationService.removeFriendRequestNotifications,
      ).not.toHaveBeenCalled();
    });
  });

  describe('cancelFriendRequest ("Thu hồi")', () => {
    const userId = new Types.ObjectId().toString();
    const requestId = new Types.ObjectId().toString();
    const receiverId = new Types.ObjectId().toString();
    const pending = () => ({
      _id: new Types.ObjectId(requestId),
      from: new Types.ObjectId(userId),
      to: new Types.ObjectId(receiverId),
    });

    it("deletes the sender's own request, removes the receiver's notification and tells both", async () => {
      mockFriendRequestModel.findById.mockResolvedValue(pending());
      mockFriendRequestModel.findOneAndDelete.mockResolvedValue({});

      const result = await service.cancelFriendRequest(requestId, userId);
      expect(result).toEqual({
        status: true,
        message: 'Đã thu hồi lời mời kết bạn',
      });
      // Only a request the caller sent can match
      expect(mockFriendRequestModel.findOneAndDelete).toHaveBeenCalledWith({
        _id: new Types.ObjectId(requestId),
        from: new Types.ObjectId(userId),
      });
      expect(
        mockNotificationService.removeFriendRequestNotifications,
      ).toHaveBeenCalledWith(
        new Types.ObjectId(receiverId),
        new Types.ObjectId(userId),
      );
      expect(mockNotificationService.notify).not.toHaveBeenCalled();
      expect(mockRealtime.emitToUser).toHaveBeenCalledWith(
        userId,
        'friend:changed',
        { userId: receiverId },
      );
      expect(mockRealtime.emitToUser).toHaveBeenCalledWith(
        receiverId,
        'friend:changed',
        { userId },
      );
    });

    it('refuses the receiver (they decline instead) without deleting anything', async () => {
      mockFriendRequestModel.findById.mockResolvedValue(pending());

      await expect(
        service.cancelFriendRequest(requestId, receiverId),
      ).rejects.toThrow(
        new ForbiddenException('Bạn không có quyền thu hồi lời mời này'),
      );
      expect(mockFriendRequestModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(mockRealtime.emitToUser).not.toHaveBeenCalled();
    });

    it('answers 404 and tells nobody when the request was accepted or declined meanwhile', async () => {
      mockFriendRequestModel.findById.mockResolvedValue(pending());
      mockFriendRequestModel.findOneAndDelete.mockResolvedValue(null);

      await expect(
        service.cancelFriendRequest(requestId, userId),
      ).rejects.toThrow(
        new NotFoundException('Không tìm thấy lời mời kết bạn'),
      );
      expect(
        mockNotificationService.removeFriendRequestNotifications,
      ).not.toHaveBeenCalled();
      expect(mockRealtime.emitToUser).not.toHaveBeenCalled();
    });

    it('answers 404 for a request that does not exist', async () => {
      mockFriendRequestModel.findById.mockResolvedValue(null);
      await expect(
        service.cancelFriendRequest(requestId, userId),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects a malformed id before querying', async () => {
      await expect(service.cancelFriendRequest('abc', userId)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockFriendRequestModel.findById).not.toHaveBeenCalled();
    });
  });

  describe('friend:changed', () => {
    const me = new Types.ObjectId().toString();
    const other = new Types.ObjectId().toString();
    const toldBoth = () => {
      expect(mockRealtime.emitToUser).toHaveBeenCalledTimes(2);
      expect(mockRealtime.emitToUser).toHaveBeenCalledWith(
        me,
        'friend:changed',
        { userId: other },
      );
      expect(mockRealtime.emitToUser).toHaveBeenCalledWith(
        other,
        'friend:changed',
        { userId: me },
      );
    };

    it('goes to both users after a request is stored', async () => {
      mockUserModel.findById.mockResolvedValue({ _id: other });
      mockFriendModel.findOne.mockResolvedValue(null);
      mockFriendRequestModel.findOne.mockResolvedValue(null);
      mockFriendRequestModel.create.mockResolvedValue({ _id: 'r1' });

      await service.sendFriendRequest({ to: other }, me);
      toldBoth();
    });

    it('is not sent when the request is refused', async () => {
      mockUserModel.findById.mockResolvedValue({ _id: other });
      mockFriendModel.findOne.mockResolvedValue({ _id: 'f1' });
      mockFriendRequestModel.findOne.mockResolvedValue(null);

      await expect(
        service.sendFriendRequest({ to: other }, me),
      ).rejects.toThrow(BadRequestException);
      expect(mockRealtime.emitToUser).not.toHaveBeenCalled();
    });

    it('goes to both users after accept and after decline', async () => {
      const request = () => ({
        _id: new Types.ObjectId(),
        from: new Types.ObjectId(other),
        to: new Types.ObjectId(me),
      });
      mockFriendRequestModel.findById.mockResolvedValue(request());
      mockFriendRequestModel.findOneAndDelete.mockResolvedValue({});
      mockFriendModel.findOne.mockResolvedValue(null);
      mockFriendModel.create.mockResolvedValue({});
      await service.acceptFriendRequest(new Types.ObjectId().toString(), me);
      toldBoth();

      mockRealtime.emitToUser.mockClear();
      mockFriendRequestModel.findById.mockResolvedValue(request());
      await service.declineFriendRequest(new Types.ObjectId().toString(), me);
      toldBoth();
    });

    it('goes to both users after a friend is removed, and not when they were no friends', async () => {
      mockFriendModel.findOne.mockResolvedValue({ _id: 'f1' });
      mockFriendModel.findByIdAndDelete.mockResolvedValue({});
      await service.removeFriend(other, me);
      toldBoth();

      mockRealtime.emitToUser.mockClear();
      mockFriendModel.findOne.mockResolvedValue(null);
      await expect(service.removeFriend(other, me)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockRealtime.emitToUser).not.toHaveBeenCalled();
    });

    it('a failing emit never fails the request', async () => {
      mockRealtime.emitToUser.mockImplementationOnce(() => {
        throw new Error('socket down');
      });
      mockFriendModel.findOne.mockResolvedValue({ _id: 'f1' });
      mockFriendModel.findByIdAndDelete.mockResolvedValue({});
      await expect(service.removeFriend(other, me)).resolves.toEqual(
        expect.objectContaining({ status: true }),
      );
    });
  });

  describe('getFriendRequests: mutual friends', () => {
    it('adds the mutual friend count of the other user to every request', async () => {
      const me = new Types.ObjectId();
      const bob = { _id: new Types.ObjectId(), username: 'bob' };
      const cam = { _id: new Types.ObjectId(), username: 'cam' };
      mockFriendRequestModel.find
        .mockReturnValueOnce({
          populate: () => ({
            lean: () => Promise.resolve([{ _id: 'r1', from: me, to: bob }]),
          }),
        })
        .mockReturnValueOnce({
          populate: () => ({
            lean: () => Promise.resolve([{ _id: 'r2', from: cam, to: me }]),
          }),
        });
      mockFriendGraph.mutualCounts.mockResolvedValueOnce(
        new Map([[cam._id.toString(), 2]]),
      );

      const result = await service.getFriendRequests(me.toString());

      expect(mockFriendGraph.mutualCounts).toHaveBeenCalledWith(me.toString(), [
        bob._id,
        cam._id,
      ]);
      expect(result.sent[0].mutualFriendCount).toBe(0);
      expect(result.received[0].mutualFriendCount).toBe(2);
    });
  });

  describe('Deleted users (populate returns null)', () => {
    const me = new Types.ObjectId();
    const alive = { _id: new Types.ObjectId(), username: 'bob' };

    it('getFriendRequests should drop requests whose counterpart was deleted', async () => {
      const sent = [
        { _id: 'r1', from: me, to: alive },
        { _id: 'r2', from: me, to: null },
      ];
      const received = [
        { _id: 'r3', from: null, to: me },
        { _id: 'r4', from: alive, to: me },
      ];
      mockFriendRequestModel.find
        .mockReturnValueOnce({
          populate: () => ({ lean: () => Promise.resolve(sent) }),
        })
        .mockReturnValueOnce({
          populate: () => ({ lean: () => Promise.resolve(received) }),
        });

      const result = await service.getFriendRequests(me.toString());

      expect(result.sent.map((r) => r._id)).toEqual(['r1']);
      expect(result.received.map((r) => r._id)).toEqual(['r4']);
    });

    it('getAllFriend should skip friendships with a deleted user instead of throwing', async () => {
      const friendships = [
        { user: { _id: me }, friend: alive },
        { user: { _id: me }, friend: null },
      ];
      mockFriendModel.find.mockReturnValue({
        populate: () => ({
          populate: () => ({ lean: () => Promise.resolve(friendships) }),
        }),
      });

      const result = await service.getAllFriend(me.toString());

      expect(result.friends).toEqual([alive]);
    });
  });
});
