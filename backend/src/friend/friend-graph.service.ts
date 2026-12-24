import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from 'src/users/schemas/user.schema';
import {
  Conversation,
  ConversationDocument,
} from 'src/conversation/schemas/conversation.schema';
import { Friend, FriendDocument } from './schema/friend.schema';
import {
  FriendRequest,
  FriendRequestDocument,
} from './schema/friend-request.schema';

export type Relation = 'self' | 'none' | 'outgoing' | 'incoming' | 'friend';

// Mutual friends shown on the card (avatars); the count covers all of them
export const MUTUAL_FRIENDS_SHOWN = 3;

const BASIC_FIELDS = '_id username displayName avatarUrl';

interface BasicUser {
  _id: Types.ObjectId;
  username: string;
  displayName?: string;
  avatarUrl?: string;
}

/**
 * GET /users/:id. Everyone signed in sees the name, @username, bio and friend counts.
 * `lastSeenAt` only for the presence audience (friends + co-members, security.md);
 * `friendsSince`, `mutualGroupCount` and `phone` only for friends (and oneself: phone).
 * Email, settings and sign-in data are never part of it.
 */
export interface ProfileCard {
  _id: Types.ObjectId;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  bio?: string;
  relation: Relation;
  // outgoing / incoming: the pending request (cancel, accept, decline)
  requestId?: Types.ObjectId;
  requestMessage?: string;
  requestedAt?: Date;
  friendCount: number;
  mutualFriendCount: number;
  mutualFriends: BasicUser[];
  lastSeenAt?: Date | null;
  friendsSince?: Date;
  mutualGroupCount?: number;
  phone?: string;
}

const toObjectId = (id: string, message: string) => {
  if (!id || !Types.ObjectId.isValid(id)) {
    throw new BadRequestException(message);
  }
  return new Types.ObjectId(id);
};

@Injectable()
export class FriendGraphService {
  constructor(
    @InjectModel(Friend.name)
    private readonly friendModel: Model<FriendDocument>,
    @InjectModel(FriendRequest.name)
    private readonly requestModel: Model<FriendRequestDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Conversation.name)
    private readonly conversationModel: Model<ConversationDocument>,
  ) {}

  // Friend ids of one user (pairs are stored once, either side)
  async friendIdsOf(userId: Types.ObjectId): Promise<Types.ObjectId[]> {
    const pairs = await this.friendModel
      .find(
        { $or: [{ user: userId }, { friend: userId }] },
        { user: 1, friend: 1 },
      )
      .lean<{ user: Types.ObjectId; friend: Types.ObjectId }[]>();
    return pairs.map((pair) =>
      pair.user.equals(userId) ? pair.friend : pair.user,
    );
  }

  /**
   * Mutual friends between the viewer and each of `userIds` (search results, requests):
   * two grouped reads for the whole list, never one per user. Absent ids count 0.
   */
  async mutualCounts(
    viewerId: string,
    userIds: (string | Types.ObjectId)[],
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (!Types.ObjectId.isValid(viewerId)) return counts;
    const viewer = new Types.ObjectId(viewerId);
    const candidates = userIds
      .map((id) => new Types.ObjectId(id.toString()))
      .filter((id) => !id.equals(viewer));
    if (candidates.length === 0) return counts;
    const mine = await this.friendIdsOf(viewer);
    if (mine.length === 0) return counts;

    // A pair (c, m) is stored as {user: min, friend: max}: the candidate can be on either side
    const [asUser, asFriend] = await Promise.all([
      this.friendModel
        .aggregate<{ _id: Types.ObjectId; n: number }>([
          { $match: { user: { $in: candidates }, friend: { $in: mine } } },
          { $group: { _id: '$user', n: { $sum: 1 } } },
        ])
        .option({ maxTimeMS: 3000 }),
      this.friendModel
        .aggregate<{ _id: Types.ObjectId; n: number }>([
          { $match: { friend: { $in: candidates }, user: { $in: mine } } },
          { $group: { _id: '$friend', n: { $sum: 1 } } },
        ])
        .option({ maxTimeMS: 3000 }),
    ]);
    for (const { _id, n } of [...asUser, ...asFriend]) {
      const key = _id.toString();
      counts.set(key, (counts.get(key) ?? 0) + n);
    }
    return counts;
  }

  async profileCard(viewerId: string, targetId: string): Promise<ProfileCard> {
    const viewer = toObjectId(viewerId, 'ID người dùng không hợp lệ');
    const target = toObjectId(targetId, 'ID người dùng không hợp lệ');

    const user = await this.userModel
      .findById(target)
      .select(`${BASIC_FIELDS} bio phone lastSeenAt`)
      .lean<BasicUser & { bio?: string; phone?: string; lastSeenAt?: Date }>();
    if (!user) {
      throw new NotFoundException('Người dùng không tồn tại');
    }
    const base = {
      _id: user._id,
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      bio: user.bio,
    };

    if (viewer.equals(target)) {
      const friendCount = await this.countFriends(target);
      return {
        ...base,
        relation: 'self',
        friendCount,
        mutualFriendCount: 0,
        mutualFriends: [],
        phone: user.phone,
      };
    }

    const [a, b] =
      viewer.toString() < target.toString()
        ? [viewer, target]
        : [target, viewer];
    const [friendship, request, viewerFriends, targetFriends] =
      await Promise.all([
        this.friendModel
          .findOne({ user: a, friend: b }, { createdAt: 1 })
          .lean<{ createdAt?: Date }>(),
        this.requestModel
          .findOne(
            {
              $or: [
                { from: viewer, to: target },
                { from: target, to: viewer },
              ],
            },
            { from: 1, message: 1, createdAt: 1 },
          )
          .lean<{
            _id: Types.ObjectId;
            from: Types.ObjectId;
            message?: string;
            createdAt?: Date;
          }>(),
        this.friendIdsOf(viewer),
        this.friendIdsOf(target),
      ]);

    const viewerSet = new Set(viewerFriends.map((id) => id.toString()));
    const mutualIds = targetFriends.filter((id) =>
      viewerSet.has(id.toString()),
    );
    const mutualFriends = mutualIds.length
      ? await this.userModel
          .find({ _id: { $in: mutualIds } })
          .select(BASIC_FIELDS)
          .sort({ _id: 1 })
          .limit(MUTUAL_FRIENDS_SHOWN)
          .lean<BasicUser[]>()
      : [];

    const card: ProfileCard = {
      ...base,
      relation: 'none',
      friendCount: targetFriends.length,
      mutualFriendCount: mutualIds.length,
      mutualFriends,
    };

    if (friendship) {
      const mutualGroupCount = await this.conversationModel.countDocuments({
        type: 'group',
        'participants.userId': { $all: [viewer, target] },
      });
      return {
        ...card,
        relation: 'friend',
        lastSeenAt: user.lastSeenAt ?? null,
        friendsSince: friendship.createdAt,
        mutualGroupCount,
        phone: user.phone,
      };
    }

    // Co-members already see each other's presence (presence audience)
    const coMember = await this.conversationModel.exists({
      'participants.userId': { $all: [viewer, target] },
    });
    if (coMember) card.lastSeenAt = user.lastSeenAt ?? null;

    if (request) {
      const incoming = request.from.equals(target);
      card.relation = incoming ? 'incoming' : 'outgoing';
      card.requestId = request._id;
      card.requestedAt = request.createdAt;
      // The message is written for the receiver; the sender wrote it
      if (request.message) card.requestMessage = request.message;
    }
    return card;
  }

  private countFriends(userId: Types.ObjectId) {
    return this.friendModel.countDocuments({
      $or: [{ user: userId }, { friend: userId }],
    });
  }
}
