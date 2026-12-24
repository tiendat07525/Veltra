import { UserBasicInfo } from './user';


export interface FriendRequest {
  _id: string;
  // null when the referenced user was deleted (populate finds no document)
  from: string | UserBasicInfo | null;
  to: string | UserBasicInfo | null;
  message?: string;
  status: 'pending' | 'accepted' | 'rejected';
  // Friends I share with the other user of the request (GET /friend/requests)
  mutualFriendCount?: number;
  createdAt?: string;
  updatedAt?: string;
}


export type FriendshipStatus =
  | 'none'           
  | 'friends'        
  | 'request_sent'   
  | 'request_received' 
  | 'self';         

export interface FriendRequestsResponse {
  success: boolean;
  sent: FriendRequest[];
  received: FriendRequest[];
}

// friend:changed (realtime.md): something between me and `userId` changed (request sent,
// accepted, declined, cancelled; friend removed), by me in any tab or by them
export interface FriendChangedEvent {
  userId: string;
}

export interface FriendListResponse {
  status: boolean;
  friends: UserBasicInfo[];
}
