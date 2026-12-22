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

export interface UserBasicInfo {
  _id: string;
  username?: string;
  displayName?: string;
  avatarUrl?: string;
  // When presence last went offline (ISO UTC); null / absent = unknown. Friends + co-members only.
  lastSeenAt?: string | null;
}
