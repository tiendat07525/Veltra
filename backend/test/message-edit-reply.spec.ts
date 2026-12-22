import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';
import { MessageService } from '../src/messages/message.service';
import { EditMessageDto } from '../src/messages/dto/edit-message.dto';
import { CreateMessageDto } from '../src/messages/dto/create-message.dto';
import {
  EDIT_WINDOW_MS,
  REPLY_PREVIEW_LENGTH,
  replyPreview,
} from '../src/messages/message.rules';
import { toMessagePayload } from '../src/messages/schemas/message.schema';

// Query stub for `.select(...).lean()`
const query = (value: unknown) => ({
  select: jest.fn().mockReturnValue({
    lean: jest.fn().mockResolvedValue(value),
  }),
});

describe('Message edit', () => {
  const me = new Types.ObjectId();
  const other = new Types.ObjectId();
  const conversationId = new Types.ObjectId();
  const messageId = new Types.ObjectId();

  let messageModel: { findById: jest.Mock; findOneAndUpdate: jest.Mock };
  let conversationModel: { findOne: jest.Mock; updateOne: jest.Mock };
  let realtime: { emitToUser: jest.Mock };
  let service: MessageService;
  let order: string[];

  const members = {
    _id: conversationId,
    participants: [{ userId: me }, { userId: other }],
  };

  const message = (extra: Record<string, unknown> = {}) => ({
    _id: messageId,
    conversationId,
    senderId: me,
    content: 'cũ',
    seq: 7,
    createdAt: new Date(Date.now() - 60_000),
    ...extra,
  });

  beforeEach(() => {
    order = [];
    messageModel = {
      findById: jest.fn().mockReturnValue(query(message())),
      findOneAndUpdate: jest.fn((_filter, update: any) => {
        order.push('write');
        return query(
          message({
            content: update.$set.content,
            editedAt: update.$set.editedAt,
          }),
        );
      }),
    };
    conversationModel = {
      findOne: jest.fn().mockReturnValue(query(members)),
      updateOne: jest.fn(() => {
        order.push('preview');
        return Promise.resolve({ modifiedCount: 1 });
      }),
    };
    realtime = { emitToUser: jest.fn(() => order.push('emit')) };
    service = new MessageService(
      messageModel as any,
      conversationModel as any,
      realtime as any,
      {} as any,
      {} as any,
      {} as any,
    );
  });

  const edit = (content: string, userId = me.toString()) =>
    service.editMessage(messageId.toString(), userId, content);

  describe('EditMessageDto', () => {
    it('accepts text up to 500 characters, and an empty string', async () => {
      for (const content of ['mới', '', 'a'.repeat(500)]) {
        expect(
          await validate(plainToInstance(EditMessageDto, { content })),
        ).toHaveLength(0);
      }
    });

    it.each([undefined, null, 5, 'a'.repeat(501), ['x']])(
      'rejects %p',
      async (content) => {
        expect(
          await validate(plainToInstance(EditMessageDto, { content })),
        ).not.toHaveLength(0);
      },
    );
  });

  it('stores the trimmed text and editedAt, updates the preview, then emits to every member', async () => {
    const res = await edit('  mới  ');

    const [filter, update] = messageModel.findOneAndUpdate.mock.calls[0];
    expect(filter).toMatchObject({
      _id: messageId,
      senderId: me,
      isRevoked: { $ne: true },
      type: { $nin: ['system', 'call'] },
    });
    // The window is part of the write, so a check that passed a moment ago is not enough
    expect(Date.now() - filter.createdAt.$gte.getTime()).toBeGreaterThanOrEqual(
      EDIT_WINDOW_MS - 1000,
    );
    expect(update.$set.content).toBe('mới');
    expect(update.$set.editedAt).toBeInstanceOf(Date);

    // Only when it is still the newest message
    expect(conversationModel.updateOne).toHaveBeenCalledWith(
      { _id: conversationId, 'lastMessage._id': messageId },
      { $set: { 'lastMessage.content': 'mới' } },
    );

    const payload = {
      messageId: messageId.toString(),
      conversationId: conversationId.toString(),
      seq: 7,
      content: 'mới',
      preview: 'mới',
      editedAt: update.$set.editedAt,
    };
    expect(res.data).toEqual(payload);
    expect(realtime.emitToUser).toHaveBeenCalledTimes(2);
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      me.toString(),
      'message:edited',
      payload,
    );
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      other.toString(),
      'message:edited',
      payload,
    );
    expect(order).toEqual(['write', 'preview', 'emit', 'emit']);
  });

  it('the same text writes and emits nothing', async () => {
    const res = await edit(' cũ ');
    expect(res.data.content).toBe('cũ');
    expect(messageModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(realtime.emitToUser).not.toHaveBeenCalled();
  });

  it('a message with files can lose its caption; the preview becomes the files', async () => {
    const files = [{ kind: 'image', name: 'a.png' }];
    messageModel.findById.mockReturnValue(
      query(message({ attachments: files })),
    );
    messageModel.findOneAndUpdate.mockImplementation((_f, update: any) => {
      order.push('write');
      return query(
        message({
          content: undefined,
          attachments: files,
          editedAt: update.$set.editedAt,
        }),
      );
    });

    const res = await edit('   ');

    const [, update] = messageModel.findOneAndUpdate.mock.calls[0];
    expect(update.$unset).toEqual({ content: 1 });
    expect(update.$set.content).toBeUndefined();
    expect(res.data).toMatchObject({ content: '', preview: '[Ảnh]' });
  });

  it('empty text on a message without files is rejected', async () => {
    await expect(edit('  ')).rejects.toThrow('Tin nhắn không được để trống');
    expect(messageModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it.each([
    [{ senderId: other }, 'Bạn không có quyền sửa tin nhắn này'],
    [{ type: 'system' }, 'Không thể sửa tin hệ thống'],
    [{ type: 'call' }, 'Không thể sửa tin cuộc gọi'],
    [{ isRevoked: true }, 'Tin nhắn này đã bị thu hồi'],
    [
      { createdAt: new Date(Date.now() - EDIT_WINDOW_MS - 1000) },
      'Chỉ sửa được tin nhắn trong 15 phút sau khi gửi',
    ],
  ])('400 for %p', async (extra, text) => {
    messageModel.findById.mockReturnValue(query(message(extra)));
    const error = await edit('mới').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as Error).message).toBe(text);
    expect(messageModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(realtime.emitToUser).not.toHaveBeenCalled();
  });

  it('400 for malformed ids before any query', async () => {
    await expect(
      service.editMessage('nope', me.toString(), 'x'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.editMessage(messageId.toString(), 'nope', 'x'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(messageModel.findById).not.toHaveBeenCalled();
  });

  it('404 for a missing message, and the same 404 for a non-member', async () => {
    messageModel.findById.mockReturnValueOnce(query(null));
    await expect(edit('mới')).rejects.toBeInstanceOf(NotFoundException);

    conversationModel.findOne.mockReturnValueOnce(query(null));
    const outsider = new Types.ObjectId();
    await expect(edit('mới', outsider.toString())).rejects.toThrow(
      'Tin nhắn không tồn tại',
    );
    expect(conversationModel.findOne).toHaveBeenLastCalledWith({
      _id: conversationId,
      'participants.userId': outsider,
    });
    expect(messageModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('revoked between the check and the write: 400, nothing emitted', async () => {
    messageModel.findById
      .mockReturnValueOnce(query(message()))
      .mockReturnValueOnce(query(message({ isRevoked: true })));
    messageModel.findOneAndUpdate.mockReturnValue(query(null));

    await expect(edit('mới')).rejects.toThrow('Tin nhắn này đã bị thu hồi');
    expect(conversationModel.updateOne).not.toHaveBeenCalled();
    expect(realtime.emitToUser).not.toHaveBeenCalled();
  });
});

describe('Message reply rules', () => {
  it('CreateMessageDto: replyToMessageId must be an ObjectId', async () => {
    const base = {
      conversationId: new Types.ObjectId().toString(),
      content: 'x',
      clientMsgId: '0190a000-0000-7000-8000-000000000001',
    };
    expect(
      await validate(
        plainToInstance(CreateMessageDto, {
          ...base,
          replyToMessageId: new Types.ObjectId().toString(),
        }),
      ),
    ).toHaveLength(0);
    for (const replyToMessageId of ['nope', 5, { $ne: null }]) {
      expect(
        await validate(
          plainToInstance(CreateMessageDto, { ...base, replyToMessageId }),
        ),
      ).not.toHaveLength(0);
    }
  });

  it('replyPreview: text (cut by code points), files, call', () => {
    expect(replyPreview({ content: '  chào  ' })).toBe('chào');
    const long = '😀'.repeat(REPLY_PREVIEW_LENGTH + 5);
    const cut = replyPreview({ content: long });
    expect(Array.from(cut)).toHaveLength(REPLY_PREVIEW_LENGTH + 1);
    expect(cut.endsWith('😀…')).toBe(true);
    expect(
      replyPreview({ attachments: [{ kind: 'file', name: 'báo cáo.pdf' }] }),
    ).toBe('[Tệp] báo cáo.pdf');
    expect(replyPreview({ type: 'call', content: 'Cuộc gọi thoại' })).toBe(
      'Cuộc gọi thoại',
    );
    expect(replyPreview({ type: 'call' })).toBe('Cuộc gọi');
  });

  it('toMessagePayload carries replyTo (ids as strings) and editedAt', () => {
    const quoted = new Types.ObjectId();
    const sender = new Types.ObjectId();
    const editedAt = new Date('2026-12-21T03:00:00.000Z');
    const payload = toMessagePayload({
      _id: new Types.ObjectId(),
      conversationId: new Types.ObjectId(),
      senderId: new Types.ObjectId(),
      content: 'trả lời',
      seq: 3,
      replyTo: { messageId: quoted, seq: 2, senderId: sender, preview: 'gốc' },
      editedAt,
    } as any);
    expect(payload.replyTo).toEqual({
      messageId: quoted.toString(),
      seq: 2,
      senderId: sender.toString(),
      preview: 'gốc',
    });
    expect(payload.editedAt).toBe(editedAt);

    const plain = toMessagePayload({
      _id: new Types.ObjectId(),
      conversationId: new Types.ObjectId(),
      senderId: new Types.ObjectId(),
      content: 'x',
      seq: 1,
    } as any);
    expect(plain).not.toHaveProperty('replyTo');
    expect(plain).not.toHaveProperty('editedAt');
  });
});
