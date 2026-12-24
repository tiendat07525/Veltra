import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from 'src/users/schemas/user.schema';
import {
  Conversation,
  ConversationSchema,
} from 'src/conversation/schemas/conversation.schema';
import { Friend, FriendSchema } from './schema/friend.schema';
import {
  FriendRequest,
  FriendRequestSchema,
} from './schema/friend-request.schema';
import { FriendGraphService } from './friend-graph.service';

// Read-only friendship queries (profile card, mutual friends). No realtime / notification
// imports, so UsersModule can use it without a module cycle (RealtimeModule imports UsersModule).
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Friend.name, schema: FriendSchema },
      { name: FriendRequest.name, schema: FriendRequestSchema },
      { name: User.name, schema: UserSchema },
      { name: Conversation.name, schema: ConversationSchema },
    ]),
  ],
  providers: [FriendGraphService],
  exports: [FriendGraphService],
})
export class FriendGraphModule {}
