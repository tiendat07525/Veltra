import { Module } from '@nestjs/common';
import { RealtimeGateway } from './realtime.gateway';
import { RealtimeService } from './realtime.service';
import { AuthModule } from 'src/auth/auth.module';
import { forwardRef } from '@nestjs/common';
import { UsersModule } from 'src/users/users.module';
import { ThrottlerStorageRedisService } from 'src/auth/throttler-storage-redis.service';
import { MongooseModule } from '@nestjs/mongoose';
import { PresenceService } from './presence.service';
import { Friend, FriendSchema } from 'src/friend/schema/friend.schema';
import {
  Conversation,
  ConversationSchema,
} from 'src/conversation/schemas/conversation.schema';
import { User, UserSchema } from 'src/users/schemas/user.schema';

@Module({
  imports: [
    forwardRef(() => AuthModule),
    UsersModule,
    // Presence audience (friends + co-members) and typing membership checks (read-only);
    // users.lastSeenAt is written when presence goes offline
    MongooseModule.forFeature([
      { name: Friend.name, schema: FriendSchema },
      { name: Conversation.name, schema: ConversationSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  providers: [
    RealtimeGateway,
    RealtimeService,
    ThrottlerStorageRedisService,
    PresenceService,
  ],
  // PresenceService: audienceOf (user:updated goes to the presence audience)
  exports: [RealtimeService, PresenceService],
})
export class RealtimeModule {}
