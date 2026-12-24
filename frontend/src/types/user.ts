export type UserStatus = 'Online' | 'Offline' | 'Unvailable' | 'online' | 'offline' | 'away';


export interface User {
  _id: string;
  id?: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  avatar?: string;
  email?: string;
  phone?: string;
  bio?: string;
  role?: string;
  location?: string;
  status?: UserStatus | 'online' | 'offline' | 'away';
  onlineStatus?: UserStatus;
  lastSeen?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CurrentUserProfile extends User {
  email: string;
  // GET /users/profile only: absent on an older server = treated as verified / password / no Google
  emailVerified?: boolean;
  hasPassword?: boolean;
  googleLinked?: boolean;
}
// Socket payload (realtime.md): my own profile, or the name / avatar of a friend or co-member
export interface UserUpdatedEvent {
  user: UserBasicInfo;
}

// GET /users (search): each result with how many friends it shares with me
export interface UserSearchResult extends User {
  mutualFriendCount?: number;
}

export type ProfileRelation = 'self' | 'none' | 'outgoing' | 'incoming' | 'friend';

/**
 * GET /users/:id: what the server lets me see of that user (security.md). Name, @username,
 * bio and counts for everyone; lastSeenAt for friends + co-members; friendsSince,
 * mutualGroupCount and phone for friends (phone also for myself). Never the email.
 */
export interface ProfileCard {
  _id: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  bio?: string;
  relation: ProfileRelation;
  // outgoing / incoming: the pending request
  requestId?: string;
  requestMessage?: string;
  requestedAt?: string;
  friendCount: number;
  mutualFriendCount: number;
  // At most 3; the count covers all of them
  mutualFriends: UserBasicInfo[];
  lastSeenAt?: string | null;
  friendsSince?: string;
  mutualGroupCount?: number;
  phone?: string;
}

export interface UserBasicInfo {
  _id: string;
  username?: string;
  displayName?: string;
  avatarUrl?: string;
  // When presence last went offline (ISO UTC); null / absent = unknown. Friends + co-members only.
  lastSeenAt?: string | null;
}
