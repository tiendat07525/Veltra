import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type ConversationDocument = HydratedDocument<Conversation>;

@Schema({
  _id: false,
})
export class Participant {
  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    required: true,
  })
  userId: Types.ObjectId;

  @Prop({
    type: Date,
    default: Date.now,
  })
  joinedAt: Date;

  @Prop({
    enum: ['admin', 'member'],
  })
  role: string;

  // Highest seq this member has read; only ever raised ($max). Unread = lastSeq − lastReadSeq.
  @Prop({
    type: Number,
    default: 0,
  })
  lastReadSeq: number;
}

//========================================================================================

export const ParticipantSchema = SchemaFactory.createForClass(Participant);
@Schema({
  _id: false,
})
export class Group {
  @Prop({
    type: String,
    trim: true,
  })
  name?: string;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
  })
  createdBy?: Types.ObjectId;
}

//========================================================================================

export const GroupSchema = SchemaFactory.createForClass(Group);
@Schema({
  _id: false,
})
export class LastMessage {
  @Prop({
    type: Types.ObjectId,
    ref: 'Message',
  })
  _id?: Types.ObjectId;

  @Prop({
    type: String,
    default: null,
  })
  content?: string;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
  })
  senderId?: Types.ObjectId;

  @Prop({
    type: Date,
    default: null,
  })
  createdAt?: Date;

  @Prop({
    type: Number,
  })
  seq?: number;
}

//=============================================================================================

export const LastMessageSchema = SchemaFactory.createForClass(LastMessage);

// A pinned message, copied when it was pinned (like a reply's quote): the pin bar needs no
// message read. Removed when the message is unpinned or revoked.
@Schema({ _id: false })
export class PinnedMessage {
  @Prop({ type: Types.ObjectId, ref: 'Message', required: true })
  messageId: Types.ObjectId;

  @Prop({ type: Number })
  seq?: number;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  senderId: Types.ObjectId;

  // replyPreview() of the message when it was pinned
  @Prop({ type: String, required: true })
  preview: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  pinnedBy: Types.ObjectId;

  @Prop({ type: Date, required: true })
  pinnedAt: Date;
}

export const PinnedMessageSchema = SchemaFactory.createForClass(PinnedMessage);

// At most this many pinned messages per conversation
export const MAX_PINS = 5;

// What clients receive for pins: ids as strings, newest pin last
export function toPinsPayload(pins?: PinnedMessage[] | null) {
  return (pins ?? []).map((pin) => ({
    messageId: pin.messageId.toString(),
    ...(pin.seq !== undefined ? { seq: pin.seq } : {}),
    senderId: pin.senderId.toString(),
    preview: pin.preview,
    pinnedBy: pin.pinnedBy.toString(),
    pinnedAt: pin.pinnedAt,
  }));
}
/**
 * Generates a deterministic canonical key for a direct conversation
 * between two distinct users regardless of participant ordering (minId:maxId).
 *
 * Enforces uniqueness at the database level when combined with a partial unique index.
 */
export function getDirectKey(
  userA: string | Types.ObjectId,
  userB: string | Types.ObjectId,
): string {
  const idA = userA.toString();
  const idB = userB.toString();
  return idA < idB ? `${idA}:${idB}` : `${idB}:${idA}`;
}

// Id of a user reference: a raw id, or a populated user object
function userIdOf(user: unknown): string | undefined {
  const rawId =
    user instanceof Types.ObjectId
      ? user
      : (user as { _id?: unknown } | null | undefined)?._id;
  return rawId instanceof Types.ObjectId ? rawId.toString() : undefined;
}

/**
 * Unread count per member, computed (never stored): max(0, lastSeq − lastReadSeq).
 * Accepts raw or populated participants (`userId` as an id or as a user object).
 */
export function computeUnreadCounts(conversation: {
  lastSeq?: number;
  participants?: {
    userId?: Types.ObjectId | { _id?: unknown } | null;
    lastReadSeq?: number;
  }[];
}): Record<string, number> {
  const lastSeq = conversation.lastSeq ?? 0;
  const counts: Record<string, number> = {};
  for (const participant of conversation.participants ?? []) {
    const id = userIdOf(participant.userId);
    if (!id) continue;
    counts[id] = Math.max(0, lastSeq - (participant.lastReadSeq ?? 0));
  }
  return counts;
}

/**
 * Members who have read up to the newest message (its sender left out), computed (never stored).
 * Each is returned as the participant holds it: an id, or a user object when populated.
 */
export function computeSeenBy<T>(conversation: {
  lastSeq?: number;
  lastMessage?: {
    senderId?: Types.ObjectId | { _id?: unknown } | null;
  } | null;
  participants?: { userId?: T | null; lastReadSeq?: number }[];
}): T[] {
  const lastSeq = conversation.lastSeq ?? 0;
  if (!conversation.lastMessage || lastSeq === 0) return [];

  const senderId = userIdOf(conversation.lastMessage.senderId);
  const seenBy: T[] = [];
  for (const { userId, lastReadSeq } of conversation.participants ?? []) {
    const id = userIdOf(userId);
    if (!userId || !id || id === senderId) continue;
    if ((lastReadSeq ?? 0) >= lastSeq) seenBy.push(userId);
  }
  return seenBy;
}

@Schema({
  timestamps: true,
})
export class Conversation {
  @Prop({
    type: String,
    enum: ['direct', 'group'],
    required: true,
  })
  type: 'direct' | 'group';

  @Prop({
    type: String,
    required: false,
    default: undefined,
  })
  directKey?: string;

  @Prop({
    type: [ParticipantSchema],
    required: true,
  })
  participants: Participant[];

  @Prop({
    type: GroupSchema,
  })
  group?: Group;

  @Prop({
    type: Date,
  })
  lastMessageAt?: Date;

  @Prop({
    type: LastMessageSchema,
    default: null,
  })
  lastMessage?: LastMessage | null;

  // seq of the newest message; incremented atomically inside the send transaction
  @Prop({
    type: Number,
    default: 0,
  })
  lastSeq: number;

  // Pinned messages, oldest pin first (≤ MAX_PINS); absent = none. Written only by
  // ConversationGroupService.pinMessage / unpinMessage and MessageService.revokeMessage.
  @Prop({ type: [PinnedMessageSchema], default: undefined })
  pins?: PinnedMessage[];
}

export const ConversationSchema = SchemaFactory.createForClass(Conversation);

ConversationSchema.index({ 'participants.userId': 1, lastMessageAt: -1 });

/**
 * Partial unique index for direct conversations:
 * Only documents where directKey is a string are indexed.
 * This guarantees that distinct pairs of users cannot have duplicate direct conversations,
 * while having zero impact on group conversations or legacy conversations without directKey.
 */
ConversationSchema.index(
  { directKey: 1 },
  {
    unique: true,
    partialFilterExpression: { directKey: { $type: 'string' } },
  },
);
