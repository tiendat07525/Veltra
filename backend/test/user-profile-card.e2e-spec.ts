import { HttpException } from '@nestjs/common';
import { Connection, Model, Types } from 'mongoose';
import { FriendGraphService } from '../src/friend/friend-graph.service';
import { Friend, FriendSchema } from '../src/friend/schema/friend.schema';
import {
  FriendRequest,
  FriendRequestSchema,
} from '../src/friend/schema/friend-request.schema';
import { User, UserSchema } from '../src/users/schemas/user.schema';
import {
  Conversation,
  ConversationSchema,
} from '../src/conversation/schemas/conversation.schema';
import { connectTestDatabase } from './helpers/mongo-e2e';

/**
 * GET /users/:id (profile card) and mutual friend counts against a real replica set:
 * what each relation may see, and nothing more.
 */
describe('Profile card and mutual friends (Real MongoDB replica set)', () => {
  let connection: Connection;
  let friendModel: Model<Friend>;
  let requestModel: Model<FriendRequest>;
  let userModel: Model<User>;
  let conversationModel: Model<Conversation>;
  let graph: FriendGraphService;
  let ids: Record<string, string>;

  const NAMES = ['an', 'binh', 'cuong', 'dung', 'em', 'giang', 'ha'];
  const LAST_SEEN = new Date('2026-12-24T10:00:00.000Z');

  beforeAll(async () => {
    connection = await connectTestDatabase('test_veltra_profile_card');
    friendModel = connection.model<Friend>(Friend.name, FriendSchema);
    requestModel = connection.model<FriendRequest>(
      FriendRequest.name,
      FriendRequestSchema,
    );
    userModel = connection.model<User>(User.name, UserSchema);
    conversationModel = connection.model<Conversation>(
      Conversation.name,
      ConversationSchema,
    );
    await Promise.all([
      friendModel.init(),
      requestModel.init(),
      userModel.init(),
      conversationModel.init(),
    ]);
    graph = new FriendGraphService(
      friendModel as any,
      requestModel as any,
      userModel as any,
      conversationModel as any,
    );
  }, 30000);

  afterAll(async () => {
    if (!connection) return;
    await connection.dropDatabase();
    await connection.close();
  }, 30000);

  beforeEach(async () => {
    const users = await userModel.create(
      NAMES.map((name) => ({
        username: name,
        email: `${name}@secret.example`,
        password: 'not-a-real-hash',
        displayName: name.toUpperCase(),
        bio: `Bio of ${name}`,
        phone: `090000000${NAMES.indexOf(name)}`,
        lastSeenAt: LAST_SEEN,
        settings: { chat: { enterToSend: false } },
      })),
    );
    ids = Object.fromEntries(
      users.map((user) => [user.username, user._id.toString()]),
    );
  });

  afterEach(async () => {
    await Promise.all([
      friendModel.deleteMany({}),
      requestModel.deleteMany({}),
      userModel.deleteMany({}),
      conversationModel.deleteMany({}),
    ]);
  });

  const befriend = async (...pairs: [string, string][]) => {
    for (const [x, y] of pairs) {
      // FriendSchema's pre('save') orders the pair (user < friend)
      await friendModel.create({
        user: new Types.ObjectId(ids[x]),
        friend: new Types.ObjectId(ids[y]),
      });
    }
  };

  const group = (...names: string[]) =>
    conversationModel.create({
      type: 'group',
      group: { name: 'Nhóm', createdBy: new Types.ObjectId(ids[names[0]]) },
      participants: names.map((name) => ({
        userId: new Types.ObjectId(ids[name]),
        joinedAt: new Date(),
      })),
      lastMessageAt: new Date(),
    });

  const card = (viewer: string, target: string) =>
    graph.profileCard(ids[viewer], ids[target]);

  // Fields any signed-in user may see, plus the relation data
  const PUBLIC_KEYS = [
    '_id',
    'avatarUrl',
    'bio',
    'displayName',
    'friendCount',
    'mutualFriendCount',
    'mutualFriends',
    'relation',
    'username',
  ];
  const keysOf = (value: object) =>
    Object.keys(value)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort();

  it('a stranger sees name, @username, bio and counts, never presence, phone or email', async () => {
    // Cường is a friend of An and of Bình
    await befriend(['an', 'cuong'], ['binh', 'cuong'], ['binh', 'dung']);

    const result = await card('an', 'binh');

    expect(result).toMatchObject({
      username: 'binh',
      displayName: 'BINH',
      bio: 'Bio of binh',
      relation: 'none',
      friendCount: 2,
      mutualFriendCount: 1,
    });
    expect(result.mutualFriends.map((user) => user.username)).toEqual([
      'cuong',
    ]);
    expect(keysOf(result)).toEqual(
      PUBLIC_KEYS.filter((key) => key !== 'avatarUrl'),
    );
    // Mutual friends carry only name / avatar
    expect(keysOf(result.mutualFriends[0])).toEqual([
      '_id',
      'displayName',
      'username',
    ]);
  }, 60000);

  it('a co-member who is no friend also sees lastSeenAt (presence audience), still no phone', async () => {
    await group('an', 'binh', 'cuong');

    const result = await card('an', 'binh');

    expect(result.relation).toBe('none');
    expect(result.lastSeenAt).toEqual(LAST_SEEN);
    expect(result.phone).toBeUndefined();
    expect(result.friendsSince).toBeUndefined();
    expect(result.mutualGroupCount).toBeUndefined();
  }, 60000);

  it('a friend sees status, friends since, groups in common and the phone', async () => {
    await befriend(['an', 'binh']);
    await Promise.all([
      group('an', 'binh'),
      group('binh', 'an', 'cuong'),
      // Groups of only one of them do not count
      group('an', 'cuong'),
      group('binh', 'dung'),
    ]);

    const result = await card('an', 'binh');

    expect(result).toMatchObject({
      relation: 'friend',
      lastSeenAt: LAST_SEEN,
      mutualGroupCount: 2,
      phone: '0900000001',
      friendCount: 1,
      mutualFriendCount: 0,
    });
    expect(result.friendsSince).toBeInstanceOf(Date);
    expect(keysOf(result)).toEqual(
      [
        ...PUBLIC_KEYS.filter((key) => key !== 'avatarUrl'),
        'friendsSince',
        'lastSeenAt',
        'mutualGroupCount',
        'phone',
      ].sort(),
    );
  }, 60000);

  it('outgoing and incoming carry the pending request; neither sees presence or phone', async () => {
    const request = await requestModel.create({
      from: new Types.ObjectId(ids.an),
      to: new Types.ObjectId(ids.binh),
      message: 'Chào Bình',
    });

    const sender = await card('an', 'binh');
    const receiver = await card('binh', 'an');

    expect(sender).toMatchObject({
      relation: 'outgoing',
      requestId: request._id,
    });
    expect(receiver).toMatchObject({
      relation: 'incoming',
      requestId: request._id,
      requestMessage: 'Chào Bình',
    });
    for (const result of [sender, receiver]) {
      expect(result.requestedAt).toBeInstanceOf(Date);
      expect(result.lastSeenAt).toBeUndefined();
      expect(result.phone).toBeUndefined();
    }
  }, 60000);

  it('oneself: relation self, own phone and friend count, no mutual friends', async () => {
    await befriend(['an', 'binh'], ['an', 'cuong']);

    const result = await card('an', 'an');

    expect(result).toMatchObject({
      relation: 'self',
      friendCount: 2,
      mutualFriendCount: 0,
      mutualFriends: [],
      phone: '0900000000',
    });
    expect(result.lastSeenAt).toBeUndefined();
  }, 60000);

  it('counts every mutual friend but shows at most 3, whichever side of the pair they are stored on', async () => {
    const mutual = ['cuong', 'dung', 'em', 'giang'];
    await befriend(
      ...mutual.map((name) => ['an', name] as [string, string]),
      ...mutual.map((name) => [name, 'ha'] as [string, string]),
    );

    const result = await card('an', 'ha');

    expect(result.mutualFriendCount).toBe(4);
    expect(result.mutualFriends).toHaveLength(3);
    for (const user of result.mutualFriends) {
      expect(mutual).toContain(user.username);
    }
  }, 60000);

  it('refuses an unknown user (404) and a malformed id (400)', async () => {
    const status = (promise: Promise<unknown>) =>
      promise.then(
        () => 'fulfilled',
        (err: unknown) =>
          err instanceof HttpException ? err.getStatus() : 'other',
      );

    expect(
      await status(graph.profileCard(ids.an, new Types.ObjectId().toString())),
    ).toBe(404);
    expect(await status(graph.profileCard(ids.an, 'abc'))).toBe(400);
    expect(await status(graph.profileCard('abc', ids.an))).toBe(400);
  }, 60000);

  it('mutualCounts: one grouped answer for a list, the viewer left out', async () => {
    await befriend(
      ['an', 'cuong'],
      ['an', 'dung'],
      ['binh', 'cuong'],
      ['binh', 'dung'],
      ['em', 'dung'],
    );

    const counts = await graph.mutualCounts(ids.an, [
      ids.binh,
      ids.em,
      ids.giang,
      ids.an,
    ]);

    expect(counts.get(ids.binh)).toBe(2);
    expect(counts.get(ids.em)).toBe(1);
    expect(counts.has(ids.giang)).toBe(false);
    expect(counts.has(ids.an)).toBe(false);
    // No friends yet: nothing to count, no error
    expect((await graph.mutualCounts(ids.ha, [ids.an])).size).toBe(0);
  }, 60000);

  it('reads one side of the friend pairs with the {friend: 1} index', async () => {
    const plan = await friendModel
      .find({ friend: new Types.ObjectId(ids.an) })
      .explain('queryPlanner');
    const text = JSON.stringify(plan);
    expect(text).toContain('"indexName":"friend_1"');
    expect(text).not.toContain('COLLSCAN');
  }, 60000);
});
