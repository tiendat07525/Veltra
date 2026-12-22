import { Logger } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import { UserDocument } from 'src/users/schemas/user.schema';
import { RealtimeService } from 'src/realtime/realtime.service';
import { errorMessage } from 'src/common/error-message';

const logger = new Logger('OwnProfileChanged');

/**
 * After a stored change to how the user signs in (email verified, Google linked / unlinked):
 * user:updated to the user's own tabs only, which re-read GET /users/profile. Public fields
 * only, like ProfileService; a failed push never fails the request.
 */
export async function announceOwnProfileChanged(
  userModel: Model<UserDocument>,
  realtime: RealtimeService,
  userId: Types.ObjectId | string,
): Promise<void> {
  try {
    const profile = await userModel
      .findById(userId)
      .select('username displayName avatarUrl')
      .lean<{ username: string; displayName?: string; avatarUrl?: string }>();
    if (!profile) return;
    const id = String(userId);
    realtime.emitToUser(id, 'user:updated', {
      user: {
        _id: id,
        username: profile.username,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl,
      },
    });
  } catch (err: unknown) {
    logger.warn(`Không thể báo user:updated: ${errorMessage(err)}`);
  }
}
