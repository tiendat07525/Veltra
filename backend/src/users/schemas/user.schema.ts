import { Schema, Prop, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';

export type UserDocument = HydratedDocument<User>;

// Incoming-call ringtones (made with Web Audio in the browser, frontend/src/lib/call-tones.ts)
export const RINGTONES = [
  'default',
  'chime',
  'soft',
  'pulse',
  'marimba',
] as const;
export type Ringtone = (typeof RINGTONES)[number];

// Per-user preferences (settings module). Read only through SettingsService:
// the whole object is `select: false`, so profiles and populates never include it.
@Schema({ _id: false })
export class NotificationSettings {
  // System notifications while the tab is hidden (the browser permission is separate)
  @Prop({ type: Boolean, default: true })
  browser: boolean;

  // Sound for new messages
  @Prop({ type: Boolean, default: true })
  sound: boolean;

  // No sound and no browser notifications at all (badges stay)
  @Prop({ type: Boolean, default: false })
  doNotDisturb: boolean;

  // Played for incoming calls (follows sound / Do Not Disturb / conversation mute)
  @Prop({ type: String, enum: RINGTONES, default: 'default' })
  ringtone: Ringtone;
}

export const NotificationSettingsSchema =
  SchemaFactory.createForClass(NotificationSettings);

@Schema({ _id: false })
export class ChatSettings {
  // Enter sends (Shift+Enter new line); false: Ctrl/Cmd+Enter sends, Enter new line
  @Prop({ type: Boolean, default: true })
  enterToSend: boolean;
}

export const ChatSettingsSchema = SchemaFactory.createForClass(ChatSettings);

@Schema({ _id: false })
export class CallSettings {
  // Emotion analysis of my camera in video calls (message_logic.md §9 Emotion).
  // Absent = never asked (the first video call asks), true = agreed, false = refused / turned off
  @Prop({ type: Boolean })
  emotion?: boolean;
}

export const CallSettingsSchema = SchemaFactory.createForClass(CallSettings);

export const MAX_MUTED_CONVERSATIONS = 500;

@Schema({ _id: false })
export class UserSettings {
  @Prop({ type: NotificationSettingsSchema, default: () => ({}) })
  notifications: NotificationSettings;

  @Prop({ type: ChatSettingsSchema, default: () => ({}) })
  chat: ChatSettings;

  @Prop({ type: CallSettingsSchema, default: () => ({}) })
  call: CallSettings;

  // Conversations without sound / browser notifications, not counted in the badges.
  // Private to the user; ids of conversations they left may remain (harmless).
  @Prop({ type: [Types.ObjectId], ref: 'Conversation', default: [] })
  mutedConversationIds: Types.ObjectId[];
}

export const UserSettingsSchema = SchemaFactory.createForClass(UserSettings);

@Schema({
  timestamps: true,
})
export class User {
  @Prop({
    required: true,
    unique: true,
    trim: true,
    lowercase: true,
  })
  username: string;

  // Absent on accounts created with Google that never set one (no password sign-in then).
  // Excluded from every query by default; only login selects it with '+password'
  @Prop({
    trim: true,
    select: false,
  })
  password?: string;

  @Prop({
    required: true,
    unique: true,
    trim: true,
    lowercase: true,
  })
  email: string;

  @Prop({
    trim: true,
  })
  displayName: string;

  @Prop({
    trim: true,
  })
  avatarUrl: string;

  // Cloudinary id of the uploaded avatar (veltra/avatars/{userId}/{uuid}), server-only.
  // Absent: no avatar, or an external URL stored before uploads existed. Written by ProfileService.
  @Prop({ type: String, select: false })
  avatarPublicId?: string;

  @Prop({
    trim: true,
  })
  bio: string;

  @Prop({
    trim: true,
    sparse: true,
  })
  phone: string;

  @Prop({
    default: 'Offline',
    enum: ['Online', 'Offline', 'Unvailable'],
  })
  onlineStatus: string;

  lastSeen: Date;

  // When presence last went offline (after the grace window); absent = not since this was added.
  // Shown to the presence audience only (friends + co-members).
  @Prop({ type: Date })
  lastSeenAt?: Date;

  // Absent on users created before feature/user-settings: defaults are filled in when read
  @Prop({ type: UserSettingsSchema, default: () => ({}), select: false })
  settings?: UserSettings;

  // When the address was proven (verification link, a two-step code, or a Google sign-up).
  // Absent = not verified: a reminder banner only. Reset if the email ever changes.
  @Prop({ type: Date })
  emailVerifiedAt?: Date;

  // Two-step verification by email code: on while set (TwoFactorService)
  @Prop({ type: Date, select: false })
  twoFactorEnabledAt?: Date;

  // Legacy TOTP data (removed feature). Only read as "2FA on" until the runbook in
  // data_model.md converts it to twoFactorEnabledAt and unsets it; then delete this path.
  @Prop({ type: SchemaTypes.Mixed, select: false })
  twoFactor?: { enabled?: boolean; enabledAt?: Date };

  // Google account id ("sub") of a linked Google sign-in; unique when present
  @Prop({ type: String, select: false })
  googleId?: string;
}

export const UserSchema = SchemaFactory.createForClass(User);

// One Veltra account per Google account. Partial: users without Google are not indexed.
UserSchema.index(
  { googleId: 1 },
  { unique: true, partialFilterExpression: { googleId: { $type: 'string' } } },
);
