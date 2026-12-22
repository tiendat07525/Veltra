import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import {
  Attachment,
  CallRecord,
  Message,
  MessageDocument,
  ReactionEmoji,
  ReplyRef,
  toMessagePayload,
  toReactionsPayload,
} from './schemas/message.schema';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { CreateMessageDto } from './dto/create-message.dto';
import {
  Conversation,
  ConversationDocument,
  computeUnreadCounts,
} from 'src/conversation/schemas/conversation.schema';
import { RealtimeService } from 'src/realtime/realtime.service';
import { ConversationService } from 'src/conversation/conversation.service';
import { isDuplicateKeyError } from '../common/mongo-errors';
import { AttachmentService } from './attachment.service';
import { attachmentPreview } from './attachment.rules';
import { EDIT_WINDOW_MS, REVOKED_TEXT, replyPreview } from './message.rules';

// What one send stores (content already trimmed, files already checked)
interface NewMessage {
  senderId: Types.ObjectId;
  content?: string;
  attachments: Attachment[];
  clientMsgId?: string;
  // A finished call (recordCall)
  call?: CallRecord;
  // The message this one replies to (checked inside the transaction)
  replyToMessageId?: Types.ObjectId;
}

@Injectable()
export class MessageService {
  constructor(
    @InjectModel(Message.name)
    private readonly messageModel: Model<MessageDocument>,
    @InjectModel(Conversation.name)
    private readonly conversationModel: Model<ConversationDocument>,
    private readonly realtimeService: RealtimeService,
    private readonly conversationService: ConversationService,
    @InjectConnection()
    private readonly connection: Connection,
    private readonly attachmentService: AttachmentService,
  ) {}

  // REST sends always carry clientMsgId (CreateMessageDto); without one (internal callers, unit
  // tests) the send is simply not idempotent
  async sendDirectMessage(
    dto: Omit<CreateMessageDto, 'clientMsgId'> & { clientMsgId?: string },
    userId: string,
  ) {
    try {
      const { clientMsgId } = dto;
      const content = dto.content?.trim() || undefined;
      const attachmentRefs = dto.attachments ?? [];
      if (!content && attachmentRefs.length === 0) {
        throw new BadRequestException('Tin nhắn không được để trống');
      }
      // Uploads are signed per conversation, so files need an existing one
      if (attachmentRefs.length > 0 && !dto.conversationId) {
        throw new BadRequestException('Cần conversationId để gửi file');
      }
      if (!Types.ObjectId.isValid(userId)) {
        throw new BadRequestException('User ID không hợp lệ');
      }
      if (
        dto.replyToMessageId !== undefined &&
        !Types.ObjectId.isValid(dto.replyToMessageId)
      ) {
        throw new BadRequestException('Tin nhắn được trả lời không hợp lệ');
      }
      const senderId = new Types.ObjectId(userId);

      const conversation = await this.resolveConversation(dto, senderId);

      // A retry of a send that was already stored returns the stored message:
      // no second message, no unread increment, no second emit
      if (clientMsgId) {
        const existing = await this.findByClientMsgId(
          conversation._id,
          senderId,
          clientMsgId,
        );
        if (existing) {
          return this.toSendResponse(existing);
        }
      }

      // Network calls to Cloudinary stay outside the transaction
      const attachments = await this.attachmentService.resolve(
        senderId.toString(),
        conversation._id.toString(),
        attachmentRefs,
      );

      let stored: {
        message: MessageDocument;
        conversation: ConversationDocument;
      };
      try {
        stored = await this.persistMessage(conversation._id, {
          senderId,
          content,
          attachments,
          clientMsgId,
          ...(dto.replyToMessageId
            ? { replyToMessageId: new Types.ObjectId(dto.replyToMessageId) }
            : {}),
        });
        await this.syncRevokedQuote(stored.message);
      } catch (createErr: unknown) {
        // Two copies of the same send passed the lookup together; the unique index let one in
        if (clientMsgId && isDuplicateKeyError(createErr)) {
          const winner = await this.findByClientMsgId(
            conversation._id,
            senderId,
            clientMsgId,
          );
          if (winner) {
            return this.toSendResponse(winner);
          }
        }
        throw createErr;
      }

      // Emitted only after the transaction committed
      this.emitNewMessage(stored.message, stored.conversation);

      return this.toSendResponse(stored.message);
    } catch (error) {
      console.error('Lỗi gửi tin nhắn trực tiếp: ', error);
      throw error;
    }
  }

  /**
   * A finished call as a message of the caller, through the same seq transaction as a send
   * (unread for the callee, newest message of the conversation), then message:new.
   * clientMsgId = callId, so the same call is never stored twice. Returns null if it already was.
   */
  async recordCall(
    conversationId: string,
    callerId: string,
    callId: string,
    call: CallRecord,
    content: string,
  ): Promise<MessageDocument | null> {
    const conversation = new Types.ObjectId(conversationId);
    const senderId = new Types.ObjectId(callerId);
    try {
      const stored = await this.persistMessage(conversation, {
        senderId,
        content,
        attachments: [],
        clientMsgId: callId,
        call,
      });
      this.emitNewMessage(stored.message, stored.conversation);
      return stored.message;
    } catch (err: unknown) {
      if (isDuplicateKeyError(err)) return null;
      throw err;
    }
  }

  // The conversation to send into: the given one (sender must be a member),
  // or the direct conversation with receiverId (created if missing)
  private async resolveConversation(
    dto: Pick<CreateMessageDto, 'conversationId' | 'receiverId'>,
    senderId: Types.ObjectId,
  ) {
    const { conversationId, receiverId } = dto;

    if (conversationId) {
      if (!Types.ObjectId.isValid(conversationId)) {
        throw new BadRequestException('Conversation ID không hợp lệ');
      }
      const conversation = await this.conversationModel.findById(
        new Types.ObjectId(conversationId),
      );

      if (!conversation) {
        throw new NotFoundException('Không tìm thấy hội thoại');
      }

      const isParticipant = conversation.participants.some(
        (p) => p.userId?.toString() === senderId.toString(),
      );

      if (!isParticipant) {
        throw new BadRequestException('Bạn không có quyền gửi tin nhắn');
      }
      return conversation;
    }

    if (!receiverId) {
      throw new BadRequestException(
        'Cần cung cấp conversationId hoặc receiverId',
      );
    }

    if (!Types.ObjectId.isValid(receiverId)) {
      throw new BadRequestException('ID người nhận không hợp lệ');
    }

    if (senderId.toString() === receiverId) {
      throw new BadRequestException('Không thể gửi tin nhắn cho chính mình');
    }

    // 404 "Người nhận không tồn tại" when the receiver does not exist
    return this.conversationService.findOrCreateDirect(
      senderId,
      new Types.ObjectId(receiverId),
    );
  }

  /**
   * One transaction: take the next seq, store the message, update the conversation.
   * Any failure (including a duplicate clientMsgId) rolls back the $inc, so seq has no gaps.
   * Concurrent sends conflict on the conversation document and are retried by Mongoose,
   * so lastMessage always ends up as the highest seq.
   */
  private persistMessage(conversationId: Types.ObjectId, input: NewMessage) {
    const { senderId, content, attachments, clientMsgId, call } = input;

    return this.connection.transaction(async (session) => {
      const replyTo = input.replyToMessageId
        ? await this.quoteOf(conversationId, input.replyToMessageId, session)
        : undefined;

      const counter = await this.conversationModel.findOneAndUpdate(
        // Membership is part of the write: the sender may have been removed since
        // resolveConversation (checking files takes seconds)
        { _id: conversationId, 'participants.userId': senderId },
        { $inc: { lastSeq: 1 } },
        { new: true, session },
      );
      if (!counter) {
        const exists = await this.conversationModel
          .exists({ _id: conversationId })
          .session(session);
        throw exists
          ? new BadRequestException('Bạn không có quyền gửi tin nhắn')
          : new NotFoundException('Không tìm thấy hội thoại');
      }
      const seq = counter.lastSeq;

      const [created] = await this.messageModel.create(
        [
          {
            conversationId,
            senderId,
            ...(content ? { content } : {}),
            ...(attachments.length ? { attachments } : {}),
            seq,
            ...(clientMsgId ? { clientMsgId } : {}),
            ...(call ? { type: 'call', call } : {}),
            ...(replyTo ? { replyTo } : {}),
          },
        ],
        { session },
      );

      const updated = await this.conversationModel.findOneAndUpdate(
        { _id: conversationId },
        {
          $set: {
            lastMessageAt: created.createdAt,
            lastMessage: {
              _id: created._id,
              content: created.content || attachmentPreview(attachments),
              senderId,
              createdAt: created.createdAt,
              seq,
            },
          },
          // The sender has read their own message
          $max: { 'participants.$[me].lastReadSeq': seq },
        },
        {
          new: true,
          session,
          arrayFilters: [{ 'me.userId': senderId }],
        },
      );
      if (!updated) {
        throw new Error('Không thể cập nhật conversation');
      }
      return { message: created, conversation: updated };
    });
  }

  // The quote of a message of this conversation that can be replied to (400 otherwise)
  private async quoteOf(
    conversationId: Types.ObjectId,
    messageId: Types.ObjectId,
    session: ClientSession,
  ): Promise<ReplyRef> {
    const original = await this.messageModel
      .findOne({ _id: messageId, conversationId })
      .select('seq senderId content type isRevoked attachments')
      .session(session)
      .lean();
    if (!original) {
      throw new BadRequestException('Tin nhắn được trả lời không tồn tại');
    }
    if (original.type === 'system') {
      throw new BadRequestException('Không thể trả lời tin hệ thống');
    }
    if (original.isRevoked) {
      throw new BadRequestException('Tin nhắn này đã bị thu hồi');
    }
    return {
      messageId: original._id,
      ...(original.seq !== undefined ? { seq: original.seq } : {}),
      senderId: original.senderId,
      preview: replyPreview(original),
    };
  }

  /**
   * The original was revoked after the quote was read but before the reply was committed: that
   * revoke's update of the quotes did not see this reply, so it is done here (before the emit).
   * Either this check sees the revoke, or the revoke's update runs after the commit and covers it.
   */
  private async syncRevokedQuote(message: MessageDocument) {
    const quote = message.replyTo;
    if (!quote || quote.revoked) return;
    const revoked = await this.messageModel.exists({
      _id: quote.messageId,
      isRevoked: true,
    });
    if (!revoked) return;
    await this.messageModel.updateOne(
      { _id: message._id },
      { $set: { 'replyTo.preview': REVOKED_TEXT, 'replyTo.revoked': true } },
    );
    quote.preview = REVOKED_TEXT;
    quote.revoked = true;
  }

  // message:new to every member of the stored conversation
  private emitNewMessage(
    message: MessageDocument,
    conversation: ConversationDocument,
  ) {
    const messagePayload = toMessagePayload(message);

    const conversationPayload = {
      _id: conversation._id.toString(),
      lastMessage: conversation.lastMessage,
      lastMessageAt: conversation.lastMessageAt,
      lastSeq: conversation.lastSeq,
      unreadCounts: computeUnreadCounts(conversation),
    };

    conversation.participants?.forEach((p) => {
      const memberId = p.userId?.toString();
      if (memberId) {
        this.realtimeService.emitToUser(memberId, 'message:new', {
          message: messagePayload,
          conversation: conversationPayload,
        });
      }
    });
  }

  private findByClientMsgId(
    conversationId: Types.ObjectId,
    senderId: Types.ObjectId,
    clientMsgId: string,
  ) {
    return this.messageModel.findOne({ conversationId, senderId, clientMsgId });
  }

  private toSendResponse(message: MessageDocument) {
    return {
      success: true,
      message: 'Thành công',
      data: toMessagePayload(message),
    };
  }

  async revokeMessage(messageId: string, userId: string) {
    if (!Types.ObjectId.isValid(messageId)) {
      throw new BadRequestException('Message ID không hợp lệ');
    }

    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('User ID không hợp lệ');
    }

    const message = await this.messageModel.findById(
      new Types.ObjectId(messageId),
    );
    if (!message) {
      throw new NotFoundException('Tin nhắn không tồn tại');
    }

    if (message.senderId.toString() !== userId) {
      throw new BadRequestException('Bạn không có quyền thu hồi tin nhắn này');
    }

    if (message.type === 'system') {
      throw new BadRequestException('Không thể thu hồi tin hệ thống');
    }

    // A call record is history of the call, not something the caller wrote
    if (message.type === 'call') {
      throw new BadRequestException('Không thể thu hồi tin cuộc gọi');
    }

    if (message.isRevoked) {
      throw new BadRequestException('Tin nhắn này đã bị thu hồi');
    }

    const conversation = await this.conversationModel.findById(
      message.conversationId,
    );
    if (!conversation) {
      throw new NotFoundException('Hội thoại không tồn tại');
    }

    const removedFiles = (message.attachments ?? []).map((a) => ({
      publicId: a.publicId,
      resourceType: a.resourceType,
    }));
    message.isRevoked = true;
    message.content = REVOKED_TEXT;
    message.attachments = undefined;
    await message.save();
    // Reactions go with the revoke. Separate atomic unset: a reaction stored between the
    // read above and save() is removed too, and none can be added after (setReaction
    // only matches messages that are not revoked).
    await this.messageModel.updateOne(
      { _id: message._id },
      { $unset: { reactions: 1 } },
    );
    // Quotes of it in replies stop showing its text (a reply being sent right now is
    // covered by syncRevokedQuote)
    await this.messageModel.updateMany(
      {
        conversationId: message.conversationId,
        'replyTo.messageId': message._id,
      },
      { $set: { 'replyTo.preview': REVOKED_TEXT, 'replyTo.revoked': true } },
    );
    // Files are deleted only after the revoke is stored
    this.attachmentService.destroy(removedFiles);
    // A revoked message is no longer pinned (conversation:updated to the members if it was)
    await this.conversationService.dropPin(conversation._id, message._id);

    if (
      conversation.lastMessage &&
      conversation.lastMessage._id?.toString() === messageId
    ) {
      await this.conversationModel.findByIdAndUpdate(conversation._id, {
        $set: { 'lastMessage.content': REVOKED_TEXT },
      });
    }

    const payload = {
      messageId: message._id.toString(),
      conversationId: conversation._id.toString(),
      content: message.content,
      isRevoked: true,
    };
    conversation.participants?.forEach((p) => {
      const memberId = p.userId?.toString();
      if (memberId) {
        this.realtimeService.emitToUser(memberId, 'message:revoked', payload);
      }
    });

    return { success: true, message: 'Thu hồi thành công', data: payload };
  }

  /**
   * Change the text of the caller's own message, within EDIT_WINDOW_MS of sending it (not system /
   * call / revoked messages; files stay as they are, '' removes the caption of a message with files).
   * Members only (others get the same 404 as a missing message). One conditional update, so a
   * revoke or the end of the window between the checks and the write still wins. seq and the
   * conversation order do not change; if it is the newest message, the list preview does.
   * Emits `message:edited` to every member after the write; nothing when the text is the same.
   */
  async editMessage(messageId: string, userId: string, rawContent: string) {
    if (!Types.ObjectId.isValid(messageId)) {
      throw new BadRequestException('Message ID không hợp lệ');
    }
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('User ID không hợp lệ');
    }
    const messageObjectId = new Types.ObjectId(messageId);
    const me = new Types.ObjectId(userId);
    const fields =
      'conversationId senderId type isRevoked content attachments seq createdAt editedAt';

    const message = await this.messageModel
      .findById(messageObjectId)
      .select(fields)
      .lean();
    if (!message) {
      throw new NotFoundException('Tin nhắn không tồn tại');
    }
    const conversation = await this.conversationModel
      .findOne({ _id: message.conversationId, 'participants.userId': me })
      .select('participants')
      .lean();
    if (!conversation) {
      throw new NotFoundException('Tin nhắn không tồn tại');
    }

    const now = new Date();
    this.assertEditable(message, userId, now);
    const content = rawContent.trim();
    if (!content && !message.attachments?.length) {
      throw new BadRequestException('Tin nhắn không được để trống');
    }
    if (content === (message.content ?? '')) {
      return this.toEditResponse(message);
    }

    const updated = await this.messageModel
      .findOneAndUpdate(
        {
          _id: messageObjectId,
          senderId: me,
          isRevoked: { $ne: true },
          type: { $nin: ['system', 'call'] },
          createdAt: { $gte: new Date(now.getTime() - EDIT_WINDOW_MS) },
        },
        content
          ? { $set: { content, editedAt: now } }
          : { $set: { editedAt: now }, $unset: { content: 1 } },
        { returnDocument: 'after' },
      )
      .select(fields)
      .lean();
    if (!updated) {
      // Revoked (or the window ended) since the read above
      const current = await this.messageModel
        .findById(messageObjectId)
        .select(fields)
        .lean();
      if (current) this.assertEditable(current, userId, new Date());
      throw new NotFoundException('Tin nhắn không tồn tại');
    }

    const response = this.toEditResponse(updated);
    // Only if it is still the newest message (a send in between keeps its own preview)
    await this.conversationModel.updateOne(
      { _id: updated.conversationId, 'lastMessage._id': updated._id },
      { $set: { 'lastMessage.content': response.data.preview } },
    );

    conversation.participants?.forEach((p) => {
      const memberId = p.userId?.toString();
      if (memberId) {
        this.realtimeService.emitToUser(
          memberId,
          'message:edited',
          response.data,
        );
      }
    });
    return response;
  }

  private assertEditable(
    message: Pick<Message, 'senderId' | 'type' | 'isRevoked' | 'createdAt'>,
    userId: string,
    now: Date,
  ) {
    if (message.senderId.toString() !== userId) {
      throw new BadRequestException('Bạn không có quyền sửa tin nhắn này');
    }
    if (message.type === 'system') {
      throw new BadRequestException('Không thể sửa tin hệ thống');
    }
    if (message.type === 'call') {
      throw new BadRequestException('Không thể sửa tin cuộc gọi');
    }
    if (message.isRevoked) {
      throw new BadRequestException('Tin nhắn này đã bị thu hồi');
    }
    if (
      now.getTime() - new Date(message.createdAt).getTime() >
      EDIT_WINDOW_MS
    ) {
      throw new BadRequestException(
        'Chỉ sửa được tin nhắn trong 15 phút sau khi gửi',
      );
    }
  }

  // Response of PATCH /message/:id and payload of `message:edited`
  private toEditResponse(
    message: Pick<
      Message,
      'conversationId' | 'content' | 'seq' | 'editedAt'
    > & {
      _id: Types.ObjectId;
      attachments?: Pick<Attachment, 'kind' | 'name'>[];
    },
  ) {
    return {
      success: true,
      message: 'Đã sửa tin nhắn',
      data: {
        messageId: message._id.toString(),
        conversationId: message.conversationId.toString(),
        seq: message.seq,
        content: message.content ?? '',
        // What the conversation list shows when it is the newest message
        preview:
          message.content || attachmentPreview(message.attachments ?? []),
        ...(message.editedAt ? { editedAt: message.editedAt } : {}),
      },
    };
  }

  /**
   * Set (emoji) or remove (null) the caller's reaction. One atomic update that only matches
   * a text message that is not revoked and would actually change, so concurrent reactions
   * never lose each other and reactionsVersion goes up once per change. Members only
   * (others get the same 404 as a missing message). Emits `message:reaction` to every
   * member after the write; nothing is emitted when nothing changed.
   */
  async setReaction(
    messageId: string,
    userId: string,
    emoji: ReactionEmoji | null,
  ) {
    if (!Types.ObjectId.isValid(messageId)) {
      throw new BadRequestException('Message ID không hợp lệ');
    }
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('User ID không hợp lệ');
    }
    const messageObjectId = new Types.ObjectId(messageId);
    const me = new Types.ObjectId(userId);

    const message = await this.messageModel
      .findById(messageObjectId)
      .select('conversationId')
      .lean();
    if (!message) {
      throw new NotFoundException('Tin nhắn không tồn tại');
    }
    const conversation = await this.conversationModel
      .findOne({ _id: message.conversationId, 'participants.userId': me })
      .select('participants')
      .lean();
    if (!conversation) {
      throw new NotFoundException('Tin nhắn không tồn tại');
    }

    // Everyone else's reactions, then mine (if any) at the end; [] is stored as absent
    const others = {
      $filter: {
        input: { $ifNull: ['$reactions', []] },
        cond: { $ne: ['$$this.userId', me] },
      },
    };
    const next = emoji
      ? { $concatArrays: [others, [{ $literal: { userId: me, emoji } }]] }
      : others;
    const updated = await this.messageModel
      .findOneAndUpdate(
        {
          _id: messageObjectId,
          isRevoked: { $ne: true },
          type: { $ne: 'system' },
          ...(emoji
            ? { reactions: { $not: { $elemMatch: { userId: me, emoji } } } }
            : { 'reactions.userId': me }),
        },
        [
          {
            $set: {
              reactions: {
                $let: {
                  vars: { next },
                  in: {
                    $cond: [
                      { $eq: [{ $size: '$$next' }, 0] },
                      '$$REMOVE',
                      '$$next',
                    ],
                  },
                },
              },
              reactionsVersion: {
                $add: [{ $ifNull: ['$reactionsVersion', 0] }, 1],
              },
            },
          },
        ],
        { returnDocument: 'after', updatePipeline: true },
      )
      .select('conversationId reactions reactionsVersion')
      .lean();

    if (!updated) {
      // Nothing changed: revoked / system message, or the reaction is already as asked
      const current = await this.messageModel
        .findById(messageObjectId)
        .select('conversationId type isRevoked reactions reactionsVersion')
        .lean();
      if (!current) {
        throw new NotFoundException('Tin nhắn không tồn tại');
      }
      if (current.type === 'system') {
        throw new BadRequestException('Không thể thả cảm xúc cho tin hệ thống');
      }
      if (current.isRevoked) {
        throw new BadRequestException('Tin nhắn này đã bị thu hồi');
      }
      return this.reactionsPayload(current);
    }

    const payload = this.reactionsPayload(updated);
    conversation.participants?.forEach((p) => {
      const memberId = p.userId?.toString();
      if (memberId) {
        this.realtimeService.emitToUser(memberId, 'message:reaction', payload);
      }
    });
    return payload;
  }

  private reactionsPayload(message: {
    _id: Types.ObjectId;
    conversationId: Types.ObjectId;
    reactions?: Message['reactions'];
    reactionsVersion?: number;
  }) {
    return {
      messageId: message._id.toString(),
      conversationId: message.conversationId.toString(),
      reactions: toReactionsPayload(message.reactions),
      reactionsVersion: message.reactionsVersion ?? 0,
    };
  }
}
