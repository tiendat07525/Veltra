import { ConflictException } from '@nestjs/common';
import { Connection, Model, Types } from 'mongoose';
import { createClient } from 'redis';
import { CallService } from '../src/call/call.service';
import {
  CallStateService,
  DEADLINES_KEY,
} from '../src/call/call-state.service';
import { deadlineMember, parseDeadline } from '../src/call/call-deadlines';
import { MessageService } from '../src/messages/message.service';
import { Message, MessageSchema } from '../src/messages/schemas/message.schema';
import {
  Conversation,
  ConversationSchema,
} from '../src/conversation/schemas/conversation.schema';
import { Friend, FriendSchema } from '../src/friend/schema/friend.schema';
import { connectTestDatabase } from './helpers/mongo-e2e';

// Short timers so the timeout paths run in real time against real Redis
jest.mock('../src/call/call.constants', () => ({
  ...jest.requireActual('../src/call/call.constants'),
  RING_TIMEOUT_MS: 300,
  REJOIN_GRACE_MS: 300,
  PARTY_LEASE_MS: 600,
  SWEEP_SLACK_MS: 50,
}));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Calls against a real Redis (state, Lua transitions) and a real replica set (the call message):
 * concurrent accepts / hang-ups have exactly one winner, every call is stored exactly once,
 * busy users get 409, and the ring / rejoin timers end only the call they were set for.
 * Deadlines in Redis: a call left by an instance that died (timers gone) is ended and stored
 * once by another instance's sweep.
 */
describe('Calls (Real Redis + MongoDB replica set)', () => {
  const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  let connection: Connection;
  let conversationModel: Model<Conversation>;
  let messageModel: Model<Message>;
  let friendModel: Model<Friend>;
  let callState: CallStateService;
  let service: CallService;
  let redis: ReturnType<typeof createClient>;
  let messageService: MessageService;

  const realtime = { emitToUser: jest.fn(), emitToSocket: jest.fn() };
  const turn = {
    iceServers: jest.fn().mockResolvedValue([{ urls: ['turn:t'] }]),
  };
  const users = {
    findPublicProfile: jest.fn((id: string) =>
      Promise.resolve({ _id: new Types.ObjectId(id), username: 'u' }),
    ),
  };
  const usedUsers: string[] = [];

  beforeAll(async () => {
    connection = await connectTestDatabase('test_veltra_calls');
    conversationModel = connection.model<Conversation>(
      Conversation.name,
      ConversationSchema,
    );
    messageModel = connection.model<Message>(Message.name, MessageSchema);
    friendModel = connection.model<Friend>(Friend.name, FriendSchema);
    await Promise.all([
      conversationModel.init(),
      messageModel.init(),
      friendModel.init(),
    ]);

    const config = {
      get: (key: string) => (key === 'REDIS_URL' ? REDIS_URL : undefined),
    };
    callState = new CallStateService(config as any);
    await callState.onModuleInit();
    redis = createClient({ url: REDIS_URL });
    await redis.connect();

    messageService = new MessageService(
      messageModel as any,
      conversationModel as any,
      realtime as any,
      {} as any,
      connection,
      {} as any,
    );
    service = new CallService(
      conversationModel as any,
      friendModel as any,
      callState,
      turn as any,
      realtime as any,
      messageService,
      users as any,
    );
  }, 30000);

  afterAll(async () => {
    service?.onModuleDestroy();
    if (redis?.isOpen) {
      // Deadlines left by these tests (their calls are gone)
      const stale: string[] = [];
      for (const member of await redis.zRange(DEADLINES_KEY, 0, -1)) {
        const deadline = parseDeadline(member);
        if (!deadline || !(await redis.exists(`call:${deadline.callId}`))) {
          stale.push(member);
        }
      }
      if (stale.length) await redis.zRem(DEADLINES_KEY, stale);
      const keys = usedUsers.map((id) => `call:user:${id}`);
      if (keys.length) await redis.del(keys);
      await redis.quit();
    }
    await callState?.onModuleDestroy();
    if (!connection) return;
    await connection.dropDatabase();
    await connection.close();
  }, 30000);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  // Two friends with a direct conversation
  const pair = async () => {
    const [a, b] = [new Types.ObjectId(), new Types.ObjectId()];
    usedUsers.push(a.toString(), b.toString());
    await friendModel.create({ user: a, friend: b });
    const conversation = await conversationModel.create({
      type: 'direct',
      participants: [{ userId: a }, { userId: b }],
      directKey: [a.toString(), b.toString()].sort().join(':'),
    });
    return {
      caller: a.toString(),
      callee: b.toString(),
      conversationId: conversation._id.toString(),
    };
  };

  const callMessages = (conversationId: string) =>
    messageModel
      .find({
        conversationId: new Types.ObjectId(conversationId),
        type: 'call',
      })
      .sort({ seq: 1 })
      .lean();

  const ringFrom = async (p: Awaited<ReturnType<typeof pair>>) =>
    (
      await service.start(p.caller, {
        conversationId: p.conversationId,
        media: 'audio',
      })
    ).call;

  it('two tabs accepting at once: one wins, the other gets 409', async () => {
    const p = await pair();
    const call = await ringFrom(p);
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => service.accept(p.callee, call.id)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'fulfilled') continue;
      expect(r.reason).toBeInstanceOf(ConflictException);
    }
    expect((await callState.get(call.id))?.state).toBe('active');
    await service.end(p.caller, call.id);
  });

  it('busy: the caller cannot start a second call; a third user gets 409 and a missed call is stored', async () => {
    const p = await pair();
    const call = await ringFrom(p);
    await expect(ringFrom(p)).rejects.toThrow(
      'Bạn đang trong một cuộc gọi khác',
    );

    // Someone else calls the callee while it rings
    const other = new Types.ObjectId();
    usedUsers.push(other.toString());
    const calleeId = new Types.ObjectId(p.callee);
    await friendModel.create(
      other < calleeId
        ? { user: other, friend: calleeId }
        : { user: calleeId, friend: other },
    );
    const second = await conversationModel.create({
      type: 'direct',
      participants: [{ userId: other }, { userId: calleeId }],
      directKey: [other.toString(), p.callee].sort().join(':'),
    });
    await expect(
      service.start(other.toString(), {
        conversationId: second._id.toString(),
        media: 'video',
      }),
    ).rejects.toThrow('Người nhận đang bận');
    const [missed] = await callMessages(second._id.toString());
    expect(missed).toMatchObject({
      content: 'Cuộc gọi nhỡ',
      call: { media: 'video', status: 'missed' },
      seq: 1,
    });
    expect(missed.senderId.toString()).toBe(other.toString());
    // The busy attempt did not touch the ringing call
    expect((await callState.get(call.id))?.state).toBe('ringing');
    await service.end(p.caller, call.id);
  });

  it('accept racing a hang-up, 15 times: every call ends and is stored exactly once', async () => {
    const p = await pair();
    for (let i = 0; i < 15; i++) {
      const call = await ringFrom(p);
      await Promise.allSettled([
        service.accept(p.callee, call.id),
        service.end(p.caller, call.id),
        service.end(p.caller, call.id),
      ]);
      // An accept that won leaves an active call for the hang-up retry or a later end
      if (await callState.get(call.id)) await service.end(p.callee, call.id);
      expect(await callState.get(call.id)).toBeNull();
    }
    const stored = await callMessages(p.conversationId);
    expect(stored).toHaveLength(15);
    expect(new Set(stored.map((m) => m.clientMsgId)).size).toBe(15);
    expect(stored.map((m) => m.seq).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 15 }, (_, i) => i + 1),
    );
    expect(await callState.activeFor(p.caller)).toBeNull();
    expect(await callState.activeFor(p.callee)).toBeNull();
  });

  it('unanswered: missed after the ring timeout, both users free again', async () => {
    const p = await pair();
    const call = await ringFrom(p);
    await wait(600);
    expect(await callState.get(call.id)).toBeNull();
    const [missed] = await callMessages(p.conversationId);
    expect(missed).toMatchObject({
      clientMsgId: call.id,
      call: { status: 'missed' },
    });
    // unread for the callee: the caller sent it
    const conversation = await conversationModel
      .findById(p.conversationId)
      .lean();
    expect(conversation?.lastSeq).toBe(1);
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      p.callee,
      'call:updated',
      expect.objectContaining({ reason: 'missed' }),
    );
    const next = await ringFrom(p);
    await service.end(p.caller, next.id);
  });

  it('an accepted call outlives the ring timeout; a socket back in the grace window keeps it', async () => {
    const p = await pair();
    const call = await ringFrom(p);
    await service.accept(p.callee, call.id);
    await service.join(p.caller, call.id, 'caller-1');
    const joined = await service.join(p.callee, call.id, 'callee-1');
    expect(joined).toMatchObject({
      ok: true,
      role: 'callee',
      peerSocket: 'caller-1',
    });
    await wait(400);
    expect((await callState.get(call.id))?.state).toBe('active');

    // The caller reloads: old socket gone, new one joins in time
    service.socketLeft(call.id, 'caller', 'caller-1');
    await wait(100);
    expect(await service.join(p.caller, call.id, 'caller-2')).toMatchObject({
      ok: true,
      previousSocket: 'caller-1',
    });
    await wait(400);
    expect((await callState.get(call.id))?.callerSocket).toBe('caller-2');
    expect(await service.signalTarget(call.id, 'caller', 'caller-1')).toEqual({
      ok: false,
      code: 'NOT_JOINED',
    });
    expect(await service.signalTarget(call.id, 'callee', 'callee-1')).toEqual({
      ok: true,
      peerSocket: 'caller-2',
    });

    // The callee's socket goes and does not come back: dropped, stored as completed
    service.socketLeft(call.id, 'callee', 'callee-1');
    await wait(600);
    expect(await callState.get(call.id)).toBeNull();
    const [done] = await callMessages(p.conversationId);
    expect(done.call).toMatchObject({ media: 'audio', status: 'completed' });
    expect(done.content).toMatch(/^Cuộc gọi thoại · 0:0\d$/);
  });

  it('accepted on another instance: the ring timer here does not end it', async () => {
    const other = new CallService(
      conversationModel as any,
      friendModel as any,
      callState,
      turn as any,
      realtime as any,
      {} as any,
      users as any,
    );
    const p = await pair();
    const call = await ringFrom(p);
    await other.accept(p.callee, call.id);
    await wait(500);
    expect((await callState.get(call.id))?.state).toBe('active');
    expect(await callMessages(p.conversationId)).toHaveLength(0);
    await service.end(p.caller, call.id);
    expect(await callMessages(p.conversationId)).toHaveLength(1);
    other.onModuleDestroy();
  });

  it('the callee cannot join before answering; a stale lock does not block a new call', async () => {
    const p = await pair();
    const call = await ringFrom(p);
    expect(await service.join(p.callee, call.id, 's')).toEqual({
      ok: false,
      code: 'NOT_ACCEPTED',
    });
    expect(
      await service.join(new Types.ObjectId().toString(), call.id, 's'),
    ).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    await service.end(p.caller, call.id);

    // A lock left behind by a call whose hash expired
    await redis.set(`call:user:${p.callee}`, 'gone-call', { EX: 60 });
    const next = await ringFrom(p);
    expect(next.state).toBe('ringing');
    await service.end(p.callee, next.id);
    // Call records cannot be revoked
    const [first] = await callMessages(p.conversationId);
    await expect(
      messageService.revokeMessage(first._id.toString(), p.caller),
    ).rejects.toThrow('Không thể thu hồi tin cuộc gọi');
    const statuses = (await callMessages(p.conversationId)).map(
      (m) => m.call?.status,
    );
    expect(statuses).toEqual(['missed', 'declined']);
  });
  // Another backend process on the same Redis / database (timers of its own)
  const instance = () =>
    new CallService(
      conversationModel as any,
      friendModel as any,
      callState,
      turn as any,
      realtime as any,
      messageService,
      users as any,
    );
  const ringOn = async (on: CallService, p: Awaited<ReturnType<typeof pair>>) =>
    (
      await on.start(p.caller, {
        conversationId: p.conversationId,
        media: 'audio',
      })
    ).call;

  it('restart while ringing: the next instance ends it as missed, stored once, no deadline left', async () => {
    const dead = instance();
    const p = await pair();
    const call = await ringOn(dead, p);
    dead.onModuleDestroy(); // the process is gone, and its ring timer with it
    await wait(450);
    expect((await callState.get(call.id))?.state).toBe('ringing');

    const next = instance();
    await next.sweep();
    expect(await callState.get(call.id)).toBeNull();
    const records = await callMessages(p.conversationId);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      clientMsgId: call.id,
      call: { status: 'missed' },
    });
    expect(
      await redis.zScore(
        DEADLINES_KEY,
        deadlineMember({ kind: 'ring', callId: call.id }),
      ),
    ).toBeNull();
    // Both users are free again
    const again = await ringOn(next, p);
    await next.end(p.caller, again.id);
    next.onModuleDestroy();
  });

  it('a party gone without a disconnect (its instance died): the lease drops the call', async () => {
    const dead = instance();
    const p = await pair();
    const call = await ringOn(dead, p);
    await dead.accept(p.callee, call.id);
    await dead.join(p.caller, call.id, 'caller-1');
    await dead.join(p.callee, call.id, 'callee-1');
    dead.onModuleDestroy();

    // Only the caller is still there (heartbeat through another instance)
    const next = instance();
    await wait(300);
    await next.join(p.caller, call.id, 'caller-1');
    await wait(400);
    await next.sweep();

    expect(await callState.get(call.id)).toBeNull();
    const [record] = await callMessages(p.conversationId);
    expect(record.call).toMatchObject({ status: 'completed' });
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      p.caller,
      'call:updated',
      expect.objectContaining({ reason: 'dropped' }),
    );
    // The caller's own lease went with the call
    expect(
      await redis.zScore(
        DEADLINES_KEY,
        deadlineMember({ kind: 'lease', callId: call.id, role: 'caller' }),
      ),
    ).toBeNull();
    next.onModuleDestroy();
  });

  it('two instances sweeping at once: the call ends and is stored exactly once', async () => {
    const dead = instance();
    const p = await pair();
    const call = await ringOn(dead, p);
    dead.onModuleDestroy();
    await wait(450);

    const [a, b] = [instance(), instance()];
    await Promise.all([a.sweep(), b.sweep(), a.sweep(), b.sweep()]);
    expect(await callState.get(call.id)).toBeNull();
    expect(await callMessages(p.conversationId)).toHaveLength(1);
    const missed = realtime.emitToUser.mock.calls.filter(
      ([user, event, body]) =>
        user === p.callee &&
        event === 'call:updated' &&
        (body as { reason?: string }).reason === 'missed',
    );
    expect(missed).toHaveLength(1);
    a.onModuleDestroy();
    b.onModuleDestroy();
  });
});
