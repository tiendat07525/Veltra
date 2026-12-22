import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import {
  FriendRequest,
  FriendRequestDocument,
} from './schema/friend-request.schema';
import { Connection, Model, Types } from 'mongoose';
import { Friend, FriendDocument } from './schema/friend.schema';
import { User, UserDocument } from 'src/users/schemas/user.schema';
import { NotificationService } from 'src/notification/notification.service';
import { isDuplicateKeyError } from '../common/mongo-errors';

import { SendFriendRequestDto } from './dto/send-friend-request.dto';

@Injectable()
export class FriendService {
  constructor(
    @InjectModel(Friend.name)
    private readonly friendModel: Model<FriendDocument>,
    @InjectModel(FriendRequest.name)
    private readonly friendRequestModel: Model<FriendRequestDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly notificationService: NotificationService,
    @InjectConnection()
    private readonly connection: Connection,
  ) {}

  async sendFriendRequest(dto: SendFriendRequestDto, userId: string) {
    const { to, message } = dto;

    if (!to || !Types.ObjectId.isValid(to)) {
      throw new BadRequestException('ID người nhận không hợp lệ');
    }
    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('ID người dùng không hợp lệ');
    }

    const currentUserId = new Types.ObjectId(userId);
    const receiverId = new Types.ObjectId(to);

    if (currentUserId.equals(receiverId)) {
      throw new BadRequestException(
        'Người gửi và người nhận không được giống nhau',
      );
    }

    // Verify that recipient actually exists in the database (FULLAUDIT-007)
    const recipient = await this.userModel.findById(receiverId);
    if (!recipient) {
      throw new NotFoundException('Người nhận không tồn tại');
    }

    const [userA, userB] = this.normalizeUsers(currentUserId, receiverId);

    const [alreadyFriends, existingRequest] = await Promise.all([
      this.friendModel.findOne({ user: userA, friend: userB }),
      this.friendRequestModel.findOne({
        $or: [
          {
            from: currentUserId,
            to: receiverId,
          },
          {
            from: receiverId,
            to: currentUserId,
          },
        ],
      }),
    ]);

    if (alreadyFriends) {
      throw new BadRequestException('Bạn đã là bạn với người này');
    }

    if (existingRequest) {
      throw new BadRequestException(
        'Bạn đã gửi hoặc nhận lời mời kết bạn với người này',
      );
    }

    let request: FriendRequestDocument;
    try {
      request = await this.friendRequestModel.create({
        from: currentUserId,
        to: receiverId,
        message,
      });
    } catch (err: unknown) {
      // Both users (or two tabs) sent at the same time; the pairKey index let one in
      if (isDuplicateKeyError(err)) {
        throw new BadRequestException(
          'Bạn đã gửi hoặc nhận lời mời kết bạn với người này',
        );
      }
      throw err;
    }

    await this.notificationService.notify([receiverId], {
      type: 'friend_request',
      actorId: currentUserId,
    });

    return {
      status: true,
      message: 'Gửi lời mời kết bạn thành công',
      request,
    };
  }

  async acceptFriendRequest(requestId: string, userId: string) {
    if (!requestId || !Types.ObjectId.isValid(requestId)) {
      throw new BadRequestException('ID lời mời không hợp lệ');
    }
    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('ID người dùng không hợp lệ');
    }

    const currentUserId = new Types.ObjectId(userId);
    const request = await this.friendRequestModel.findById(requestId);

    if (!request) {
      throw new NotFoundException('Không tìm thấy lời mời kết bạn');
    }

    if (!request.to.equals(currentUserId)) {
      throw new ForbiddenException('Bạn không có quyền chấp nhận lời mời này');
    }

    const [userA, userB] = this.normalizeUsers(request.from, request.to);

    // Deleting the request decides who wins: a concurrent accept / decline finds nothing
    const becameFriends = await this.connection.transaction(async (session) => {
      const deleted = await this.friendRequestModel.findOneAndDelete(
        { _id: request._id, to: currentUserId },
        { session },
      );
      if (!deleted) {
        throw new NotFoundException('Không tìm thấy lời mời kết bạn');
      }
      // Left by an accept that stopped half way: only the request had to go
      const existing = await this.friendModel.findOne(
        { user: userA, friend: userB },
        null,
        { session },
      );
      if (existing) return false;
      await this.friendModel.create([{ user: userA, friend: userB }], {
        session,
      });
      return true;
    });

    await Promise.all([
      becameFriends
        ? this.notificationService.notify([request.from], {
            type: 'friend_accepted',
            actorId: currentUserId,
          })
        : undefined,
      // The request is handled: its notification is no longer useful
      this.notificationService.removeFriendRequestNotifications(
        currentUserId,
        request.from,
      ),
    ]);

    return {
      status: true,
      message: 'Chấp nhận lời mời kết bạn thành công',
    };
  }

  async declineFriendRequest(requestId: string, userId: string) {
    if (!requestId || !Types.ObjectId.isValid(requestId)) {
      throw new BadRequestException('ID lời mời không hợp lệ');
    }
    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('ID người dùng không hợp lệ');
    }

    const currentUserId = new Types.ObjectId(userId);
    const request = await this.friendRequestModel.findById(requestId);

    if (!request) {
      throw new NotFoundException('Không tìm thấy lời mời kết bạn');
    }

    if (!request.to.equals(currentUserId)) {
      throw new ForbiddenException('Bạn không có quyền từ chối lời mời này');
    }

    const deleted = await this.friendRequestModel.findOneAndDelete({
      _id: request._id,
      to: currentUserId,
    });
    if (!deleted) {
      throw new NotFoundException('Không tìm thấy lời mời kết bạn');
    }

    await this.notificationService.removeFriendRequestNotifications(
      currentUserId,
      request.from,
    );

    return {
      status: true,
      message: 'Từ chối lời mời kết bạn thành công',
    };
  }

  async removeFriend(friendId: string, userId: string) {
    if (!friendId || !Types.ObjectId.isValid(friendId)) {
      throw new BadRequestException('ID người dùng không hợp lệ');
    }
    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('ID người dùng không hợp lệ');
    }

    const currentUserId = new Types.ObjectId(userId);
    const friendUserId = new Types.ObjectId(friendId);

    const [userA, userB] = this.normalizeUsers(currentUserId, friendUserId);

    const existingFriend = await this.friendModel.findOne({
      user: userA,
      friend: userB,
    });

    if (!existingFriend) {
      throw new BadRequestException('Hai người chưa là bạn bè');
    } else {
      await this.friendModel.findByIdAndDelete(existingFriend._id);
    }

    return {
      status: true,
      message: 'Xóa bạn thành công',
    };
  }

  async getAllFriend(userId: string) {
    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('ID người dùng không hợp lệ');
    }
    const currentUserId = new Types.ObjectId(userId);

    const friendships = await this.friendModel
      .find({
        $or: [{ user: currentUserId }, { friend: currentUserId }],
      })
      // lastSeenAt: "Hoạt động X phút trước" in the contacts list (friends are presence audience)
      .populate('user', '_id username displayName avatarUrl lastSeenAt')
      .populate('friend', '_id username displayName avatarUrl lastSeenAt')
      .lean();

    // populate yields null for deleted users; skip those friendships instead of crashing
    const friends = friendships
      .filter((friend) => friend.user && friend.friend)
      .map((friend) =>
        friend.user._id.equals(currentUserId) ? friend.friend : friend.user,
      );
    return {
      status: true,
      friends,
    };
  }

  async getFriendRequests(userId: string) {
    const currentUserId = new Types.ObjectId(userId);

    const populateFields = '_id username displayName avatarUrl';
    const [sent, received] = await Promise.all([
      this.friendRequestModel
        .find({ from: currentUserId })
        .populate('to', populateFields)
        .lean(),
      this.friendRequestModel
        .find({ to: currentUserId })
        .populate('from', populateFields)
        .lean(),
    ]);

    return {
      success: true,
      // Drop requests whose counterpart user no longer exists
      sent: sent.filter((request) => request.to),
      received: received.filter((request) => request.from),
    };
  }

  private normalizeUsers(
    userA: Types.ObjectId,
    userB: Types.ObjectId,
  ): [Types.ObjectId, Types.ObjectId] {
    const a = userA.toString();
    const b = userB.toString();
    return a < b ? [userA, userB] : [userB, userA];
  }
}
