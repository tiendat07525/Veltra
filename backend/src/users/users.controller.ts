import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UsersService } from './users.service';
import { QueryUsersDto } from './dto/query-users.dto';
import { JwtAuthGuard } from 'src/auth/jwt-auth.guard';
import type { AuthenticatedRequest } from 'src/auth/authenticated-request';
import { FriendGraphService } from 'src/friend/friend-graph.service';

// Reads only; changes to one's own profile are in ProfileController
@Controller('users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(
    private readonly userService: UsersService,
    private readonly friendGraph: FriendGraphService,
  ) {}

  @Get('profile')
  async getProfile(@Req() req: AuthenticatedRequest) {
    return this.userService.findOwnProfile(req.user.id);
  }

  // Search; each result carries how many friends it shares with the caller
  @Get()
  async findAll(
    @Req() req: AuthenticatedRequest,
    @Query() query?: QueryUsersDto,
  ) {
    const result = await this.userService.findAll(query);
    const counts = await this.friendGraph.mutualCounts(
      req.user.id,
      result.data.map((user) => user._id),
    );
    return {
      ...result,
      data: result.data.map((user) => ({
        ...user,
        mutualFriendCount: counts.get(user._id.toString()) ?? 0,
      })),
    };
  }

  // Profile card: what the caller may see depends on the relation (FriendGraphService)
  @Get(':id')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  findOne(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.friendGraph.profileCard(req.user.id, id);
  }
}
