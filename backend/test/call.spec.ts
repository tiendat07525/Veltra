import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { CallGateway } from '../src/call/call.gateway';
import {
  CallService,
  callRecordText,
  formatCallDuration,
} from '../src/call/call.service';
import type { StoredCall } from '../src/call/call-state.service';
import {
  EMOTION_GLOBAL_LIMIT,
  EMOTION_GLOBAL_WINDOW_MS,
  FRAME_MAX_BYTES,
  FRAME_WINDOW_MS,
  PARTY_LEASE_MS,
  RING_TIMEOUT_MS,
  REJOIN_GRACE_MS,
  SIGNAL_LIMIT,
  SIGNAL_MAX_BYTES,
  SWEEP_BATCH,
  SWEEP_SLACK_MS,
} from '../src/call/call.constants';
import {
  deadlineMember,
  deadlinesOfCall,
  parseDeadline,
} from '../src/call/call-deadlines';
import { TurnService } from '../src/call/turn.service';
import { EmotionService } from '../src/call/emotion.service';
import { StartCallDto } from '../src/call/dto/start-call.dto';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { toMessagePayload } from '../src/messages/schemas/message.schema';

const oid = () => new Types.ObjectId();
const CALL_ID = '0b5d3c1e-8f3a-4c2b-9d1e-6a7b8c9d0e1f';
const ICE = [
  { urls: ['turn:turn.example:3478'], username: 'u', credential: 'c' },
];

describe('TurnService', () => {
  const config = (values: Record<string, string>) =>
    ({ get: (key: string) => values[key] }) as any;
  const configured = config({
    METERED_DOMAIN: ' https://veltra.metered.live/ ',
    METERED_API_KEY: 'se cret',
  });
  afterEach(() => jest.restoreAllMocks());

  it('parse keeps known fields, drops port 53 and entries left without URLs', () => {
    expect(
      TurnService.parse({
        iceServers: [
          { urls: 'stun:stun.cloudflare.com:3478' },
          {
            urls: [
              'turn:turn.cloudflare.com:3478?transport=udp',
              'turn:turn.cloudflare.com:53?transport=udp',
              'turns:turn.cloudflare.com:443?transport=tcp',
            ],
            username: 'u',
            credential: 'c',
            extra: 'x',
          },
          { urls: ['stun:stun.cloudflare.com:53'] },
          null,
        ],
      }),
    ).toEqual([
      { urls: ['stun:stun.cloudflare.com:3478'] },
      {
        urls: [
          'turn:turn.cloudflare.com:3478?transport=udp',
          'turns:turn.cloudflare.com:443?transport=tcp',
        ],
        username: 'u',
        credential: 'c',
      },
    ]);
    expect(TurnService.parse(null)).toEqual([]);
  });

  it('without domain / api key: 503 and no request', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    await expect(
      new TurnService(
        config({ METERED_DOMAIN: 'veltra.metered.live' }),
      ).iceServers(),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('asks Metered with the encoded api key, returns the parsed servers', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify([{ urls: 'turn:t:3478' }]), {
        status: 200,
      }),
    );
    const servers = await new TurnService(configured).iceServers();
    expect(servers).toEqual([{ urls: ['turn:t:3478'] }]);
    const [url] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://veltra.metered.live/api/v1/turn/credentials?apiKey=se%20cret',
    );
  });

  it('an HTTP error, a network error or an empty list is 503', async () => {
    const service = new TurnService(configured);
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('no', { status: 401 }))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }));
    for (let i = 0; i < 3; i++) {
      await expect(service.iceServers()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    }
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });
});

describe('call record text / payload', () => {
  it('formats durations and the stored text', () => {
    expect(formatCallDuration(0)).toBe('0:00');
    expect(formatCallDuration(65)).toBe('1:05');
    expect(formatCallDuration(3725)).toBe('1:02:05');
    expect(
      callRecordText({ media: 'audio', status: 'completed', durationSec: 65 }),
    ).toBe('Cuộc gọi thoại · 1:05');
    expect(
      callRecordText({ media: 'video', status: 'completed', durationSec: 5 }),
    ).toBe('Cuộc gọi video · 0:05');
    expect(callRecordText({ media: 'video', status: 'missed' })).toBe(
      'Cuộc gọi nhỡ',
    );
    expect(callRecordText({ media: 'audio', status: 'declined' })).toBe(
      'Cuộc gọi bị từ chối',
    );
  });

  it('a call message carries type and call; other messages do not', () => {
    const base = {
      _id: oid(),
      conversationId: oid(),
      senderId: oid(),
      content: 'Cuộc gọi nhỡ',
      seq: 3,
    };
    expect(
      toMessagePayload({
        ...base,
        type: 'call',
        call: { media: 'audio', status: 'missed' },
      } as any),
    ).toMatchObject({
      type: 'call',
      call: { media: 'audio', status: 'missed' },
    });
    const text = toMessagePayload(base as any);
    expect(text).not.toHaveProperty('type');
    expect(text).not.toHaveProperty('call');
  });

  it('StartCallDto: a conversation id and audio / video only', async () => {
    const errors = async (body: object) =>
      (await validate(plainToInstance(StartCallDto, body))).map(
        (e) => e.property,
      );
    expect(
      await errors({ conversationId: oid().toString(), media: 'video' }),
    ).toEqual([]);
    expect(await errors({ conversationId: 'x', media: 'screen' })).toEqual([
      'conversationId',
      'media',
    ]);
  });
});

describe('CallService', () => {
  const caller = oid().toString();
  const callee = oid().toString();
  const conversationId = oid().toString();

  let conversation: any;
  let conversationModel: { findOne: jest.Mock };
  let friendModel: { exists: jest.Mock };
  let callState: Record<string, jest.Mock>;
  let turn: { iceServers: jest.Mock };
  let realtime: { emitToUser: jest.Mock; emitToSocket: jest.Mock };
  let messageService: { recordCall: jest.Mock };
  let usersService: { findPublicProfile: jest.Mock };
  let service: CallService;

  const ringing = (over: Partial<StoredCall> = {}): StoredCall => ({
    id: CALL_ID,
    conversationId,
    callerId: caller,
    calleeId: callee,
    media: 'audio',
    state: 'ringing',
    // Fixed: ringing() is called twice per assertion, a clock tick between them broke equality
    createdAt: '2026-12-01T10:00:00.000Z',
    ...over,
  });
  const dto = { conversationId, media: 'audio' } as StartCallDto;
  const eventsTo = (user: string, event: string) =>
    realtime.emitToUser.mock.calls
      .filter(([u, e]) => u === user && e === event)
      .map(([, , payload]) => payload);

  beforeEach(() => {
    conversation = {
      _id: new Types.ObjectId(conversationId),
      type: 'direct',
      participants: [
        { userId: new Types.ObjectId(caller) },
        { userId: new Types.ObjectId(callee) },
      ],
    };
    conversationModel = {
      findOne: jest.fn(() => ({
        lean: jest.fn(() => Promise.resolve(conversation)),
      })),
    };
    friendModel = { exists: jest.fn().mockResolvedValue({ _id: oid() }) };
    callState = {
      start: jest.fn().mockResolvedValue('OK'),
      accept: jest.fn().mockResolvedValue('OK'),
      join: jest.fn(),
      finish: jest.fn(),
      get: jest.fn(),
      activeFor: jest.fn(),
      deadlines: jest.fn().mockResolvedValue(undefined),
      claimDue: jest.fn().mockResolvedValue([]),
    };
    turn = { iceServers: jest.fn().mockResolvedValue(ICE) };
    realtime = { emitToUser: jest.fn(), emitToSocket: jest.fn() };
    messageService = { recordCall: jest.fn().mockResolvedValue({}) };
    usersService = {
      findPublicProfile: jest.fn((id: string) =>
        Promise.resolve({
          _id: new Types.ObjectId(id),
          username: `u${id.slice(-3)}`,
        }),
      ),
    };
    service = new CallService(
      conversationModel as any,
      friendModel as any,
      callState as any,
      turn as any,
      realtime as any,
      messageService as any,
      usersService as any,
    );
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
  });

  describe('start', () => {
    it('rings the callee, tells my other tabs, returns ICE servers', async () => {
      const result = await service.start(caller, dto);
      expect(result.iceServers).toBe(ICE);
      expect(result.call).toMatchObject({
        conversationId,
        callerId: caller,
        calleeId: callee,
        media: 'audio',
        state: 'ringing',
      });
      expect(conversationModel.findOne.mock.calls[0][0]).toEqual({
        _id: new Types.ObjectId(conversationId),
        'participants.userId': new Types.ObjectId(caller),
      });
      // friend rows are sorted
      const [a, b] = [caller, callee].sort();
      expect(friendModel.exists).toHaveBeenCalledWith({
        user: new Types.ObjectId(a),
        friend: new Types.ObjectId(b),
      });
      expect(eventsTo(callee, 'call:incoming')).toEqual([
        {
          call: result.call,
          caller: expect.objectContaining({ _id: caller, avatarUrl: null }),
        },
      ]);
      expect(eventsTo(caller, 'call:updated')).toEqual([{ call: result.call }]);
      expect(messageService.recordCall).not.toHaveBeenCalled();
    });

    it('a non-member: 404; a group: 400; not friends: 403; no TURN: 503, nothing stored', async () => {
      conversation = null;
      await expect(service.start(caller, dto)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      conversation = {
        _id: oid(),
        type: 'group',
        participants: [
          { userId: new Types.ObjectId(caller) },
          { userId: oid() },
        ],
      };
      await expect(service.start(caller, dto)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      conversation = {
        _id: oid(),
        type: 'direct',
        participants: [
          { userId: new Types.ObjectId(caller) },
          { userId: new Types.ObjectId(callee) },
        ],
      };
      friendModel.exists.mockResolvedValueOnce(null);
      await expect(service.start(caller, dto)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      turn.iceServers.mockRejectedValueOnce(new ServiceUnavailableException());
      await expect(service.start(caller, dto)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(callState.start).not.toHaveBeenCalled();
      expect(realtime.emitToUser).not.toHaveBeenCalled();
    });

    it('I am in a call: 409, nothing recorded; the callee is: 409 and a missed call for them', async () => {
      callState.start.mockResolvedValueOnce('CALLER_BUSY');
      await expect(service.start(caller, dto)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(messageService.recordCall).not.toHaveBeenCalled();

      callState.start.mockResolvedValueOnce('CALLEE_BUSY');
      await expect(service.start(caller, dto)).rejects.toThrow(
        'Người nhận đang bận',
      );
      expect(messageService.recordCall).toHaveBeenCalledWith(
        conversationId,
        caller,
        expect.any(String),
        { media: 'audio', status: 'missed' },
        'Cuộc gọi nhỡ',
      );
      expect(realtime.emitToUser).not.toHaveBeenCalled();
    });

    it('unanswered after the ring timeout: finished as missed (only while still ringing)', async () => {
      jest.useFakeTimers();
      const { call } = await service.start(caller, dto);
      callState.finish.mockResolvedValueOnce(
        ringing({ id: call.id, createdAt: call.createdAt }),
      );
      jest.advanceTimersByTime(RING_TIMEOUT_MS);
      await jest.runOnlyPendingTimersAsync();
      expect(callState.finish).toHaveBeenCalledWith(
        expect.objectContaining({ id: call.id }),
        { state: 'ringing' },
      );
      expect(eventsTo(callee, 'call:updated')).toEqual([
        { call: { ...call, state: 'ended' }, reason: 'missed' },
      ]);
      expect(messageService.recordCall.mock.calls[0][3]).toEqual({
        media: 'audio',
        status: 'missed',
      });
    });
  });

  describe('accept / decline / end', () => {
    it('accept: callee only, ringing only, TURN before the state changes', async () => {
      callState.get.mockResolvedValue(ringing());
      await expect(service.accept(caller, CALL_ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(
        service.accept(oid().toString(), CALL_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.accept(callee, 'not-a-uuid')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      turn.iceServers.mockRejectedValueOnce(new ServiceUnavailableException());
      await expect(service.accept(callee, CALL_ID)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(callState.accept).not.toHaveBeenCalled();

      const result = await service.accept(callee, CALL_ID);
      expect(result.call.state).toBe('active');
      expect(result.call.acceptedAt).toEqual(expect.any(String));
      expect(result.iceServers).toBe(ICE);
      expect(eventsTo(caller, 'call:updated')).toEqual([{ call: result.call }]);
      expect(eventsTo(callee, 'call:updated')).toEqual([{ call: result.call }]);

      callState.accept.mockResolvedValueOnce('CONFLICT');
      await expect(service.accept(callee, CALL_ID)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('decline: recorded as declined; already over: 409', async () => {
      callState.get.mockResolvedValue(ringing());
      callState.finish.mockResolvedValueOnce(ringing());
      await service.decline(callee, CALL_ID);
      expect(callState.finish).toHaveBeenCalledWith(ringing(), {
        state: 'ringing',
      });
      expect(messageService.recordCall.mock.calls[0][3]).toEqual({
        media: 'audio',
        status: 'declined',
      });
      expect(eventsTo(caller, 'call:updated')[0]).toMatchObject({
        reason: 'declined',
      });

      callState.finish.mockResolvedValueOnce(null);
      await expect(service.decline(callee, CALL_ID)).rejects.toBeInstanceOf(
        ConflictException,
      );
      await expect(service.decline(caller, CALL_ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('end: caller while ringing = canceled (missed); active = ended with the duration', async () => {
      callState.get.mockResolvedValueOnce(ringing());
      callState.finish.mockResolvedValueOnce(ringing());
      await service.end(caller, CALL_ID);
      expect(eventsTo(callee, 'call:updated')[0]).toMatchObject({
        reason: 'canceled',
      });
      expect(messageService.recordCall.mock.calls[0][3]).toEqual({
        media: 'audio',
        status: 'missed',
      });

      const active = ringing({
        state: 'active',
        media: 'video',
        acceptedAt: new Date(Date.now() - 65_000).toISOString(),
      });
      callState.get.mockResolvedValueOnce(active);
      callState.finish.mockResolvedValueOnce(active);
      await service.end(callee, CALL_ID);
      expect(callState.finish).toHaveBeenLastCalledWith(active, {
        state: 'active',
      });
      const [, , , record, text] = messageService.recordCall.mock.calls[1];
      expect(record).toEqual({
        media: 'video',
        status: 'completed',
        durationSec: 65,
      });
      expect(text).toBe('Cuộc gọi video · 1:05');
      expect(eventsTo(caller, 'call:updated')[1]).toMatchObject({
        reason: 'ended',
        durationSec: 65,
        call: { state: 'ended' },
      });
    });

    it('end races an accept: retried as an active call; a call already over is fine', async () => {
      const active = ringing({
        state: 'active',
        acceptedAt: new Date().toISOString(),
      });
      callState.get
        .mockResolvedValueOnce(ringing())
        .mockResolvedValueOnce(active);
      callState.finish
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(active);
      await service.end(caller, CALL_ID);
      expect(callState.finish.mock.calls.map(([, when]) => when)).toEqual([
        { state: 'ringing' },
        { state: 'active' },
      ]);
      expect(messageService.recordCall).toHaveBeenCalledTimes(1);
      expect(messageService.recordCall.mock.calls[0][3].status).toBe(
        'completed',
      );

      callState.get.mockResolvedValueOnce(null);
      await expect(service.end(caller, CALL_ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('a failed record is logged; the call still ends', async () => {
      callState.get.mockResolvedValueOnce(ringing());
      callState.finish.mockResolvedValueOnce(ringing());
      messageService.recordCall.mockRejectedValueOnce(new Error('db down'));
      await expect(service.end(caller, CALL_ID)).resolves.toEqual({ ok: true });
      expect(eventsTo(callee, 'call:updated')).toHaveLength(1);
    });
  });

  describe('getActive / join / socketLeft', () => {
    it('getActive: none, or the call with the peer; ICE only for a party that can join', async () => {
      callState.activeFor.mockResolvedValueOnce(null);
      expect(await service.getActive(caller)).toEqual({ call: null });

      callState.activeFor.mockResolvedValueOnce(ringing());
      const mine = await service.getActive(callee);
      expect(mine).toMatchObject({ peer: { _id: caller } });
      expect(mine).not.toHaveProperty('iceServers');

      callState.activeFor.mockResolvedValueOnce(ringing());
      expect(await service.getActive(caller)).toMatchObject({
        iceServers: ICE,
      });

      // TURN down: still answers, without ICE
      callState.activeFor.mockResolvedValueOnce(ringing());
      turn.iceServers.mockRejectedValueOnce(new ServiceUnavailableException());
      expect(await service.getActive(caller)).not.toHaveProperty('iceServers');
    });

    it('join tells the peer socket; an invalid id is NOT_FOUND without Redis', async () => {
      expect(await service.join(caller, '../x', 's1')).toEqual({
        ok: false,
        code: 'NOT_FOUND',
      });
      expect(callState.get).not.toHaveBeenCalled();

      callState.get.mockResolvedValue(ringing({ state: 'active' }));
      callState.join.mockResolvedValueOnce({
        ok: true,
        role: 'callee',
        state: 'active',
        previousSocket: '',
        peerSocket: 'caller-socket',
      });
      await service.join(callee, CALL_ID, 'callee-socket');
      expect(realtime.emitToSocket).toHaveBeenCalledWith(
        'caller-socket',
        'call:peer-joined',
        { callId: CALL_ID, role: 'callee' },
      );

      // A heartbeat from the same socket tells nobody
      realtime.emitToSocket.mockClear();
      callState.join.mockResolvedValueOnce({
        ok: true,
        role: 'callee',
        state: 'active',
        previousSocket: 'callee-socket',
        peerSocket: 'caller-socket',
      });
      await service.join(callee, CALL_ID, 'callee-socket');
      expect(realtime.emitToSocket).not.toHaveBeenCalled();

      // Another tab takes over: the old socket is told, the peer negotiates again
      callState.join.mockResolvedValueOnce({
        ok: true,
        role: 'callee',
        state: 'active',
        previousSocket: 'callee-socket',
        peerSocket: 'caller-socket',
      });
      await service.join(callee, CALL_ID, 'callee-tab-2');
      expect(realtime.emitToSocket.mock.calls).toEqual([
        ['callee-socket', 'call:moved', { callId: CALL_ID }],
        [
          'caller-socket',
          'call:peer-joined',
          { callId: CALL_ID, role: 'callee' },
        ],
      ]);
    });

    it('a dropped socket ends the call after the grace window, unless it re-joined', async () => {
      jest.useFakeTimers();
      const active = ringing({
        state: 'active',
        acceptedAt: new Date().toISOString(),
        callerSocket: 's1',
      });
      callState.get.mockResolvedValue(active);

      // Re-joined with s2 in time: the timer for s1 is gone
      service.socketLeft(CALL_ID, 'caller', 's1');
      callState.join.mockResolvedValueOnce({
        ok: true,
        role: 'caller',
        state: 'active',
        previousSocket: 's1',
        peerSocket: '',
      });
      await service.join(caller, CALL_ID, 's2');
      await jest.advanceTimersByTimeAsync(REJOIN_GRACE_MS);
      expect(callState.finish).not.toHaveBeenCalled();

      // s2 drops and nobody comes back
      service.socketLeft(CALL_ID, 'caller', 's2');
      callState.finish.mockResolvedValueOnce(active);
      await jest.advanceTimersByTimeAsync(REJOIN_GRACE_MS);
      expect(callState.finish).toHaveBeenCalledWith(active, {
        socket: { role: 'caller', id: 's2' },
      });
      expect(eventsTo(callee, 'call:updated')[0]).toMatchObject({
        reason: 'dropped',
      });
      expect(messageService.recordCall.mock.calls[0][3].status).toBe(
        'completed',
      );
    });
  });
  describe('frameTarget', () => {
    const video = (over: Partial<StoredCall> = {}) =>
      ringing({
        media: 'video',
        state: 'active',
        callerSocket: 'sock-a',
        calleeSocket: 'sock-b',
        ...over,
      });

    it('the bound socket of an active video call: the peer socket ("" if not joined)', async () => {
      callState.get.mockResolvedValue(video());
      await expect(
        service.frameTarget(CALL_ID, 'caller', 'sock-a'),
      ).resolves.toEqual({ ok: true, peerSocket: 'sock-b' });
      await expect(
        service.frameTarget(CALL_ID, 'callee', 'sock-b'),
      ).resolves.toEqual({ ok: true, peerSocket: 'sock-a' });

      callState.get.mockResolvedValue(video({ calleeSocket: undefined }));
      await expect(
        service.frameTarget(CALL_ID, 'caller', 'sock-a'),
      ).resolves.toEqual({ ok: true, peerSocket: '' });
    });

    it('gone: NOT_FOUND; another socket: NOT_JOINED; ringing or audio: NOT_ACTIVE', async () => {
      callState.get.mockResolvedValue(null);
      await expect(
        service.frameTarget(CALL_ID, 'caller', 'sock-a'),
      ).resolves.toEqual({ ok: false, code: 'NOT_FOUND' });

      callState.get.mockResolvedValue(video());
      await expect(
        service.frameTarget(CALL_ID, 'caller', 'sock-old'),
      ).resolves.toEqual({ ok: false, code: 'NOT_JOINED' });

      for (const over of [
        { state: 'ringing' as const },
        { media: 'audio' as const },
      ]) {
        callState.get.mockResolvedValue(video(over));
        await expect(
          service.frameTarget(CALL_ID, 'caller', 'sock-a'),
        ).resolves.toEqual({ ok: false, code: 'NOT_ACTIVE' });
      }
    });
  });

  describe('deadlines in Redis (restart / dead instance)', () => {
    const ring = deadlineMember({ kind: 'ring', callId: CALL_ID });
    const lease = (role: 'caller' | 'callee') =>
      deadlineMember({ kind: 'lease', callId: CALL_ID, role });
    const grace = (role: 'caller' | 'callee', socketId: string) =>
      deadlineMember({ kind: 'grace', callId: CALL_ID, role, socketId });
    // Every (set, clear) pair written to call:deadlines
    const writes = () =>
      callState.deadlines.mock.calls as [
        { member: string; at: number }[],
        string[],
      ][];

    it('members round-trip; anything unknown parses to null', () => {
      for (const d of [
        { kind: 'ring', callId: CALL_ID },
        { kind: 'lease', callId: CALL_ID, role: 'callee' },
        { kind: 'grace', callId: CALL_ID, role: 'caller', socketId: 's:1' },
      ] as const) {
        expect(parseDeadline(deadlineMember(d))).toEqual(d);
      }
      for (const bad of [
        '',
        'ring',
        'ring:x:caller',
        'lease:x:host',
        'lease:x:caller:s',
        'grace:x:caller',
        'other:x',
      ]) {
        expect(parseDeadline(bad)).toBeNull();
      }
    });

    it('start stores the ring deadline, accept removes it', async () => {
      const before = Date.now();
      const { call } = await service.start(caller, dto);
      const [[set, clear]] = writes();
      expect(clear).toEqual([]);
      expect(set).toEqual([
        {
          member: deadlineMember({ kind: 'ring', callId: call.id }),
          at: expect.any(Number),
        },
      ]);
      expect(set[0].at).toBeGreaterThanOrEqual(before + RING_TIMEOUT_MS);

      callState.deadlines.mockClear();
      callState.get.mockResolvedValue(ringing());
      await service.accept(callee, CALL_ID);
      expect(writes()).toEqual([[[], [ring]]]);
    });

    it('join moves the lease of that party; a new socket clears the old one’s grace', async () => {
      callState.get.mockResolvedValue(ringing({ state: 'active' }));
      callState.join.mockResolvedValueOnce({
        ok: true,
        role: 'callee',
        state: 'active',
        previousSocket: 'old',
        peerSocket: '',
      });
      const before = Date.now();
      await service.join(callee, CALL_ID, 'new');
      const [[set, clear]] = writes();
      expect(set.map((d) => d.member)).toEqual([lease('callee')]);
      expect(set[0].at).toBeGreaterThanOrEqual(before + PARTY_LEASE_MS);
      expect(clear).toEqual([grace('callee', 'old')]);

      // A heartbeat only moves the lease
      callState.join.mockResolvedValueOnce({
        ok: true,
        role: 'callee',
        state: 'active',
        previousSocket: 'new',
        peerSocket: '',
      });
      await service.join(callee, CALL_ID, 'new');
      expect(writes()[1][1]).toEqual([]);
    });

    it('socketLeft stores the grace deadline; the end of a call removes all of them', async () => {
      service.socketLeft(CALL_ID, 'caller', 's1');
      await Promise.resolve();
      expect(writes()[0][0]).toEqual([
        { member: grace('caller', 's1'), at: expect.any(Number) },
      ]);

      const active = ringing({
        state: 'active',
        acceptedAt: new Date().toISOString(),
        calleeSocket: 's9',
      });
      callState.get.mockResolvedValue(active);
      callState.finish.mockResolvedValueOnce(active);
      callState.deadlines.mockClear();
      await service.end(callee, CALL_ID);
      expect(writes()).toEqual([[[], deadlinesOfCall(CALL_ID, ['s9', 's1'])]]);
    });

    it('sweep: an overdue ring ends the call as missed', async () => {
      callState.claimDue.mockResolvedValueOnce([{ member: ring, at: 1 }]);
      callState.get.mockResolvedValue(ringing());
      callState.finish.mockResolvedValueOnce(ringing());
      await service.sweep(10_000);
      expect(callState.claimDue).toHaveBeenCalledWith(
        10_000 - SWEEP_SLACK_MS,
        SWEEP_BATCH,
      );
      expect(callState.finish).toHaveBeenCalledWith(ringing(), {
        state: 'ringing',
      });
      expect(messageService.recordCall.mock.calls[0][3]).toEqual({
        media: 'audio',
        status: 'missed',
      });
    });

    it('sweep: an overdue grace ends the call only if that socket is still the joined one', async () => {
      const active = ringing({
        state: 'active',
        acceptedAt: new Date().toISOString(),
        callerSocket: 's1',
      });
      callState.claimDue.mockResolvedValueOnce([
        { member: grace('caller', 's1'), at: 1 },
      ]);
      callState.get.mockResolvedValue(active);
      callState.finish.mockResolvedValueOnce(active);
      await service.sweep();
      expect(callState.finish).toHaveBeenCalledWith(active, {
        socket: { role: 'caller', id: 's1' },
      });
      expect(eventsTo(caller, 'call:updated')[0]).toMatchObject({
        reason: 'dropped',
      });
    });

    it('sweep: an overdue lease drops an active call; the duration stops at the last join', async () => {
      const acceptedAt = Date.parse('2026-12-01T10:00:00.000Z');
      const active = ringing({
        state: 'active',
        acceptedAt: new Date(acceptedAt).toISOString(),
      });
      // Last join 65 s after the answer
      const due = acceptedAt + 65_000 + PARTY_LEASE_MS;
      callState.claimDue.mockResolvedValueOnce([
        { member: lease('callee'), at: due },
      ]);
      callState.get.mockResolvedValue(active);
      callState.finish.mockResolvedValueOnce(active);
      await service.sweep();
      expect(callState.finish).toHaveBeenCalledWith(active, {
        state: 'active',
      });
      expect(eventsTo(caller, 'call:updated')[0]).toMatchObject({
        reason: 'dropped',
        durationSec: 65,
      });
      expect(messageService.recordCall.mock.calls[0][3]).toEqual({
        media: 'audio',
        status: 'completed',
        durationSec: 65,
      });
    });

    it('sweep: the caller’s lease while ringing cancels; the callee’s does nothing', async () => {
      callState.claimDue.mockResolvedValueOnce([
        { member: lease('callee'), at: 1 },
        { member: lease('caller'), at: 1 },
      ]);
      callState.get.mockResolvedValue(ringing());
      callState.finish.mockResolvedValueOnce(ringing());
      await service.sweep();
      expect(callState.finish).toHaveBeenCalledTimes(1);
      expect(eventsTo(callee, 'call:updated')[0]).toMatchObject({
        reason: 'canceled',
      });
    });

    it('sweep: unknown members and gone calls are dropped; errors are logged, never thrown', async () => {
      callState.claimDue.mockResolvedValueOnce([
        { member: 'nonsense', at: 1 },
        { member: ring, at: 1 },
      ]);
      callState.get.mockResolvedValue(null);
      await service.sweep();
      expect(callState.get).toHaveBeenCalledTimes(1);
      expect(callState.finish).not.toHaveBeenCalled();

      callState.claimDue.mockRejectedValueOnce(new Error('redis down'));
      await expect(service.sweep()).resolves.toBeUndefined();

      // A failing finish of one deadline does not stop the next one
      callState.claimDue.mockResolvedValueOnce([
        { member: ring, at: 1 },
        { member: lease('caller'), at: 1 },
      ]);
      callState.get.mockResolvedValue(ringing());
      callState.finish
        .mockRejectedValueOnce(new Error('lua error'))
        .mockResolvedValueOnce(ringing());
      await service.sweep();
      expect(callState.finish).toHaveBeenCalledTimes(2);
    });

    it('one sweep at a time', async () => {
      let release!: (v: { member: string; at: number }[]) => void;
      callState.claimDue.mockReturnValueOnce(
        new Promise((resolve) => (release = resolve)),
      );
      const first = service.sweep();
      await service.sweep();
      expect(callState.claimDue).toHaveBeenCalledTimes(1);
      release([]);
      await first;
      await service.sweep();
      expect(callState.claimDue).toHaveBeenCalledTimes(2);
    });

    it('a Redis failure while storing a deadline does not fail the call', async () => {
      callState.deadlines.mockRejectedValue(new Error('redis down'));
      await expect(service.start(caller, dto)).resolves.toMatchObject({
        call: { state: 'ringing' },
      });
    });

    it('bootstrap sweeps at once and then on an interval, stopped on destroy', () => {
      jest.useFakeTimers();
      service.onApplicationBootstrap();
      expect(callState.claimDue).toHaveBeenCalledTimes(1);
      service.onModuleDestroy();
      jest.advanceTimersByTime(60_000);
      expect(callState.claimDue).toHaveBeenCalledTimes(1);
    });
  });
});

describe('CallGateway', () => {
  const userId = oid().toString();
  let callService: {
    join: jest.Mock;
    signalTarget: jest.Mock;
    socketLeft: jest.Mock;
    frameTarget: jest.Mock;
  };
  let realtime: { emitToSocket: jest.Mock };
  let emotion: { isConfigured: jest.Mock; analyze: jest.Mock };
  let settings: { getSettings: jest.Mock };
  let gateway: CallGateway;
  const HAPPY = { status: 'ok', label: 'happiness', confidence: 0.82 };
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const socket = (data: Record<string, unknown> = {}) =>
    ({ id: 'sock-1', data: { user: { _id: userId }, ...data } }) as any;

  beforeEach(() => {
    callService = {
      join: jest.fn().mockResolvedValue({
        ok: true,
        role: 'caller',
        state: 'ringing',
        previousSocket: '',
        peerSocket: '',
      }),
      signalTarget: jest
        .fn()
        .mockResolvedValue({ ok: true, peerSocket: 'peer' }),
      socketLeft: jest.fn(),
      frameTarget: jest
        .fn()
        .mockResolvedValue({ ok: true, peerSocket: 'peer' }),
    };
    realtime = { emitToSocket: jest.fn() };
    emotion = {
      isConfigured: jest.fn().mockReturnValue(true),
      analyze: jest.fn().mockResolvedValue({ ok: true, result: HAPPY }),
    };
    settings = {
      getSettings: jest.fn().mockResolvedValue({ call: { emotion: true } }),
    };
    gateway = new CallGateway(
      callService as any,
      realtime as any,
      emotion as any,
      settings as any,
    );
  });

  it('join binds the socket and acks the role', async () => {
    const client = socket();
    expect(await gateway.handleJoin(client, { callId: CALL_ID })).toEqual({
      ok: true,
      data: { role: 'caller', state: 'ringing', peerJoined: false },
    });
    expect(client.data).toMatchObject({ callId: CALL_ID, callRole: 'caller' });
    expect(callService.join).toHaveBeenCalledWith(userId, CALL_ID, 'sock-1');

    callService.join.mockResolvedValueOnce({ ok: false, code: 'NOT_ACCEPTED' });
    expect(
      await gateway.handleJoin(socket(), { callId: CALL_ID }),
    ).toMatchObject({
      ok: false,
      error: { code: 'NOT_ACCEPTED' },
    });
    expect(await gateway.handleJoin(socket(), {})).toMatchObject({
      error: { code: 'BAD_REQUEST' },
    });
    expect(
      await gateway.handleJoin({ id: 'x', data: {} } as any, {
        callId: CALL_ID,
      }),
    ).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
  });

  it('signal: only for the joined call, size-limited, rate-limited, relayed as is', async () => {
    const client = socket({ callId: CALL_ID, callRole: 'caller' });
    const data = { type: 'offer', sdp: 'v=0' };
    expect(
      await gateway.handleSignal(client, { callId: CALL_ID, data }),
    ).toEqual({
      ok: true,
    });
    expect(realtime.emitToSocket).toHaveBeenCalledWith('peer', 'call:signal', {
      callId: CALL_ID,
      data,
    });

    expect(
      await gateway.handleSignal(socket(), { callId: CALL_ID, data }),
    ).toMatchObject({ error: { code: 'NOT_JOINED' } });
    // Joined to another call
    expect(
      await gateway.handleSignal(
        socket({ callId: 'other-call', callRole: 'caller' }),
        { callId: CALL_ID, data },
      ),
    ).toMatchObject({ error: { code: 'NOT_JOINED' } });
    expect(
      await gateway.handleSignal(client, {
        callId: CALL_ID,
        data: 'x'.repeat(SIGNAL_MAX_BYTES),
      }),
    ).toMatchObject({ error: { code: 'BAD_REQUEST' } });
    expect(
      await gateway.handleSignal(client, { callId: CALL_ID }),
    ).toMatchObject({
      error: { code: 'BAD_REQUEST' },
    });

    const burst = socket({ callId: CALL_ID, callRole: 'caller' });
    const acks: { ok: boolean }[] = [];
    for (let i = 0; i <= SIGNAL_LIMIT; i++) {
      acks.push(await gateway.handleSignal(burst, { callId: CALL_ID, data }));
    }
    expect(acks.filter((a) => a.ok)).toHaveLength(SIGNAL_LIMIT);
    expect(acks[SIGNAL_LIMIT]).toMatchObject({
      error: { code: 'RATE_LIMITED' },
    });
  });

  it('signal: peer not joined keeps the binding; a replaced socket loses it', async () => {
    const client = socket({ callId: CALL_ID, callRole: 'caller' });
    callService.signalTarget.mockResolvedValueOnce({
      ok: false,
      code: 'PEER_NOT_JOINED',
    });
    expect(
      await gateway.handleSignal(client, { callId: CALL_ID, data: {} }),
    ).toMatchObject({ error: { code: 'PEER_NOT_JOINED' } });
    expect(client.data.callId).toBe(CALL_ID);

    callService.signalTarget.mockResolvedValueOnce({
      ok: false,
      code: 'NOT_JOINED',
    });
    await gateway.handleSignal(client, { callId: CALL_ID, data: {} });
    expect(client.data.callId).toBeUndefined();
    expect(realtime.emitToSocket).not.toHaveBeenCalled();
  });

  describe('frame (emotion)', () => {
    const joined = () => socket({ callId: CALL_ID, callRole: 'caller' });

    it('analyzes my frame, acks the result and sends it to the peer socket', async () => {
      const client = joined();
      expect(
        await gateway.handleFrame(client, { callId: CALL_ID, image: JPEG }),
      ).toEqual({ ok: true, data: HAPPY });
      expect(settings.getSettings).toHaveBeenCalledWith(userId);
      expect(callService.frameTarget).toHaveBeenCalledWith(
        CALL_ID,
        'caller',
        'sock-1',
      );
      expect(emotion.analyze).toHaveBeenCalledWith(JPEG);
      expect(realtime.emitToSocket).toHaveBeenCalledWith(
        'peer',
        'call:emotion',
        { callId: CALL_ID, userId, ...HAPPY },
      );
    });

    it('peer not joined: acked, nothing sent', async () => {
      callService.frameTarget.mockResolvedValueOnce({
        ok: true,
        peerSocket: '',
      });
      expect(
        await gateway.handleFrame(joined(), { callId: CALL_ID, image: JPEG }),
      ).toEqual({ ok: true, data: HAPPY });
      expect(realtime.emitToSocket).not.toHaveBeenCalled();
    });

    it('no consent (never asked / refused): EMOTION_OFF, the frame goes nowhere', async () => {
      for (const consent of [null, false]) {
        settings.getSettings.mockResolvedValueOnce({
          call: { emotion: consent },
        });
        expect(
          await gateway.handleFrame(joined(), { callId: CALL_ID, image: JPEG }),
        ).toMatchObject({ error: { code: 'EMOTION_OFF' } });
      }
      expect(emotion.analyze).not.toHaveBeenCalled();
      expect(realtime.emitToSocket).not.toHaveBeenCalled();
    });

    it('only from the joined socket, only a JPEG under the size limit', async () => {
      expect(
        await gateway.handleFrame({ id: 'x', data: {} } as any, {
          callId: CALL_ID,
          image: JPEG,
        }),
      ).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
      expect(
        await gateway.handleFrame(socket(), { callId: CALL_ID, image: JPEG }),
      ).toMatchObject({ error: { code: 'NOT_JOINED' } });
      expect(
        await gateway.handleFrame(
          socket({ callId: 'other-call', callRole: 'caller' }),
          { callId: CALL_ID, image: JPEG },
        ),
      ).toMatchObject({ error: { code: 'NOT_JOINED' } });

      const big = Buffer.alloc(FRAME_MAX_BYTES + 1, 0);
      big.set([0xff, 0xd8, 0xff]);
      for (const image of [
        undefined,
        'ffd8ff',
        [0xff, 0xd8, 0xff],
        Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        Buffer.from([0xff, 0xd8]),
        big,
      ]) {
        expect(
          await gateway.handleFrame(joined(), { callId: CALL_ID, image }),
        ).toMatchObject({ error: { code: 'BAD_REQUEST' } });
      }
      expect(emotion.analyze).not.toHaveBeenCalled();
    });

    it('one frame per window per socket', async () => {
      jest.useFakeTimers({ now: 1_000_000 });
      try {
        const client = joined();
        const send = () =>
          gateway.handleFrame(client, { callId: CALL_ID, image: JPEG });
        expect(await send()).toMatchObject({ ok: true });
        expect(await send()).toMatchObject({
          error: { code: 'RATE_LIMITED' },
        });
        jest.setSystemTime(1_000_000 + FRAME_WINDOW_MS);
        expect(await send()).toMatchObject({ ok: true });
        expect(emotion.analyze).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it('not configured: EMOTION_DISABLED before anything else is read', async () => {
      emotion.isConfigured.mockReturnValue(false);
      expect(
        await gateway.handleFrame(joined(), { callId: CALL_ID, image: JPEG }),
      ).toMatchObject({ error: { code: 'EMOTION_DISABLED' } });
      expect(settings.getSettings).not.toHaveBeenCalled();
    });

    it('call not active / not video keeps the binding; a gone call or replaced socket loses it', async () => {
      const client = joined();
      callService.frameTarget.mockResolvedValueOnce({
        ok: false,
        code: 'NOT_ACTIVE',
      });
      expect(
        await gateway.handleFrame(client, { callId: CALL_ID, image: JPEG }),
      ).toMatchObject({ error: { code: 'NOT_ACTIVE' } });
      expect(client.data.callId).toBe(CALL_ID);

      const other = joined();
      callService.frameTarget.mockResolvedValueOnce({
        ok: false,
        code: 'NOT_JOINED',
      });
      expect(
        await gateway.handleFrame(other, { callId: CALL_ID, image: JPEG }),
      ).toMatchObject({ error: { code: 'NOT_JOINED' } });
      expect(other.data.callId).toBeUndefined();
      expect(emotion.analyze).not.toHaveBeenCalled();
    });

    it('inference busy / down: an error ack, nothing sent; a thrown error is INTERNAL', async () => {
      for (const [code, expected] of [
        ['BUSY', 'EMOTION_BUSY'],
        ['UNAVAILABLE', 'EMOTION_UNAVAILABLE'],
        ['DISABLED', 'EMOTION_DISABLED'],
      ]) {
        emotion.analyze.mockResolvedValueOnce({ ok: false, code });
        expect(
          await gateway.handleFrame(joined(), { callId: CALL_ID, image: JPEG }),
        ).toMatchObject({ error: { code: expected } });
      }
      settings.getSettings.mockRejectedValueOnce(new Error('mongo down'));
      expect(
        await gateway.handleFrame(joined(), { callId: CALL_ID, image: JPEG }),
      ).toMatchObject({ error: { code: 'INTERNAL' } });
      expect(realtime.emitToSocket).not.toHaveBeenCalled();
    });
  });

  it('disconnect of a joined socket starts the grace window; others do nothing', () => {
    gateway.handleDisconnect(socket());
    expect(callService.socketLeft).not.toHaveBeenCalled();
    gateway.handleDisconnect(socket({ callId: CALL_ID, callRole: 'callee' }));
    expect(callService.socketLeft).toHaveBeenCalledWith(
      CALL_ID,
      'callee',
      'sock-1',
    );
  });
});

describe('EmotionService', () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  let env: Record<string, string | undefined>;
  let callState: { takeEmotionSlot: jest.Mock };
  let fetchMock: jest.Mock;
  let service: EmotionService;
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });
  const answer = (status: number, body: unknown) =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(body),
    }) as any;

  beforeEach(() => {
    env = {
      EMOTION_API_URL: ' http://127.0.0.1:8765/ ',
      EMOTION_API_SECRET: 's'.repeat(64),
    };
    callState = { takeEmotionSlot: jest.fn().mockResolvedValue(true) };
    fetchMock = jest
      .fn()
      .mockResolvedValue(
        answer(200, { status: 'ok', label: 'happiness', confidence: 0.8234 }),
      );
    global.fetch = fetchMock;
    service = new EmotionService(
      { get: (key: string) => env[key] } as any,
      callState as any,
    );
  });

  it('without URL / secret (or a URL that is not http): DISABLED, no request', async () => {
    for (const over of [
      { EMOTION_API_URL: undefined },
      { EMOTION_API_SECRET: ' ' },
      { EMOTION_API_URL: 'file:///etc/passwd' },
    ]) {
      Object.assign(env, over);
      expect(service.isConfigured()).toBe(false);
      await expect(service.analyze(JPEG)).resolves.toEqual({
        ok: false,
        code: 'DISABLED',
      });
      env = {
        EMOTION_API_URL: 'http://127.0.0.1:8765',
        EMOTION_API_SECRET: 's'.repeat(64),
      };
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the JPEG with the secret after taking a global slot; confidence rounded', async () => {
    await expect(service.analyze(JPEG)).resolves.toEqual({
      ok: true,
      result: { status: 'ok', label: 'happiness', confidence: 0.82 },
    });
    expect(callState.takeEmotionSlot).toHaveBeenCalledWith(
      EMOTION_GLOBAL_LIMIT,
      EMOTION_GLOBAL_WINDOW_MS,
    );
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:8765/infer');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'image/jpeg',
      Authorization: `Bearer ${'s'.repeat(64)}`,
    });
    expect(Buffer.from(init.body)).toEqual(JPEG);
  });

  it('global window full: BUSY, no request; Redis down: UNAVAILABLE', async () => {
    callState.takeEmotionSlot.mockResolvedValueOnce(false);
    await expect(service.analyze(JPEG)).resolves.toEqual({
      ok: false,
      code: 'BUSY',
    });
    callState.takeEmotionSlot.mockRejectedValueOnce(new Error('down'));
    await expect(service.analyze(JPEG)).resolves.toEqual({
      ok: false,
      code: 'UNAVAILABLE',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('429 / 503 are BUSY; other errors, bad JSON and unexpected answers are UNAVAILABLE', async () => {
    const cases: [unknown, string][] = [
      [answer(429, {}), 'BUSY'],
      [answer(503, {}), 'BUSY'],
      [answer(401, {}), 'UNAVAILABLE'],
      [answer(500, {}), 'UNAVAILABLE'],
      [
        { ok: true, status: 200, json: () => Promise.reject(new Error('x')) },
        'UNAVAILABLE',
      ],
      [
        answer(200, { status: 'ok', label: 'anger', confidence: 0.9 }),
        'UNAVAILABLE',
      ],
      [
        answer(200, { status: 'ok', label: 'fear', confidence: 1.5 }),
        'UNAVAILABLE',
      ],
      [answer(200, { status: 'happy' }), 'UNAVAILABLE'],
    ];
    for (const [res, code] of cases) {
      fetchMock.mockResolvedValueOnce(res);
      await expect(service.analyze(JPEG)).resolves.toEqual({ ok: false, code });
    }
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(service.analyze(JPEG)).resolves.toEqual({
      ok: false,
      code: 'UNAVAILABLE',
    });
  });

  it('parse: no_face without label; uncertain keeps the label', () => {
    expect(
      EmotionService.parse({
        status: 'no_face',
        label: null,
        confidence: null,
      }),
    ).toEqual({ status: 'no_face', label: null, confidence: null });
    expect(
      EmotionService.parse({
        status: 'uncertain',
        label: 'fear',
        confidence: 0.41,
      }),
    ).toEqual({ status: 'uncertain', label: 'fear', confidence: 0.41 });
    expect(EmotionService.parse(null)).toBeNull();
    expect(EmotionService.parse({ status: 'ok', label: 'fear' })).toBeNull();
  });

  it('one request at a time; a third one while two are waiting is BUSY', async () => {
    let release!: () => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve(
              answer(200, { status: 'no_face', label: null, confidence: null }),
            );
        }),
    );
    const first = service.analyze(JPEG);
    const second = service.analyze(JPEG);
    await expect(service.analyze(JPEG)).resolves.toEqual({
      ok: false,
      code: 'BUSY',
    });
    await new Promise((r) => setImmediate(r));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release();
    await expect(first).resolves.toMatchObject({ ok: true });
    await expect(second).resolves.toMatchObject({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
