import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Delete,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from 'src/auth/jwt-auth.guard';
import type { AuthenticatedRequest } from 'src/auth/authenticated-request';

import { ConversationService } from './conversation.service';
import { ConversationGroupService } from './conversation-group.service';

import { CreateConversationDto } from './dto/create-conversation.dto';
import { UpdateConversationDto } from './dto/update-conversation.dto';
import { AddParticipantDto, TransferOwnerDto } from './dto/add-participant.dto';
import { ListAttachmentsDto } from './dto/list-attachments.dto';

@Controller('conversation')
@UseGuards(JwtAuthGuard)
export class ConversationController {
  constructor(
    private readonly conversationsService: ConversationService,
    private readonly groupService: ConversationGroupService,
  ) {}

  @Post()
  async create(
    @Body() dto: CreateConversationDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    const conversation = await this.conversationsService.create(dto, userId);

    return {
      conversation,
    };
  }

  @Get()
  async findAll(@Req() req: AuthenticatedRequest) {
    const userId = req.user._id.toString();

    const conversations = await this.conversationsService.findAll(userId);

    return {
      conversations,
    };
  }

  // Messages of this conversation whose text contains q (case and accents ignored), newest first
  @Get(':conversationId/messages/search')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async searchMessages(
    @Param('conversationId') conversationId: string,
    @Query('q') q: unknown,
    @Query('beforeSeq', new ParseIntPipe({ optional: true }))
    beforeSeq: number | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.conversationsService.searchMessages(
      conversationId,
      userId,
      q,
      beforeSeq,
    );
  }

  // Files of this conversation for the info panel (media / file), newest message first
  @Get(':conversationId/attachments')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  async listAttachments(
    @Param('conversationId') conversationId: string,
    @Query() query: ListAttachmentsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.conversationsService.listAttachments(
      conversationId,
      userId,
      query.kind,
      query.beforeSeq,
    );
  }

  @Put(':conversationId/pins/:messageId')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async pinMessage(
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.groupService.pinMessage(conversationId, messageId, userId);
  }

  @Delete(':conversationId/pins/:messageId')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async unpinMessage(
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.groupService.unpinMessage(conversationId, messageId, userId);
  }

  @Get(':conversationId/messages')
  async getMessages(
    @Param('conversationId') conversationId: string,
    @Query('limit') limit: string | undefined,
    // Non-integer values are rejected with 400 by the pipe
    @Query('beforeSeq', new ParseIntPipe({ optional: true }))
    beforeSeq: number | undefined,
    // Gap fill: messages with seq > afterSeq, oldest first
    @Query('afterSeq', new ParseIntPipe({ optional: true }))
    afterSeq: number | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.conversationsService.getMessages(
      conversationId,
      userId,
      Number(limit) || 50,
      beforeSeq,
      afterSeq,
    );
  }

  @Patch(':conversationId/seen')
  async markAsSeen(
    @Param('conversationId') conversationId: string,
    // Highest seq the client has displayed; optional for clients loaded before seq existed
    @Body('upToSeq', new ParseIntPipe({ optional: true }))
    upToSeq: number | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.conversationsService.markAsSeen(
      conversationId,
      userId,
      upToSeq,
    );
  }

  @Patch(':conversationId')
  async update(
    @Param('conversationId') conversationId: string,
    @Body() dto: UpdateConversationDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.groupService.update(conversationId, dto, userId);
  }

  @Post(':conversationId/participants')
  async addParticipants(
    @Param('conversationId') conversationId: string,
    @Body() dto: AddParticipantDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.groupService.addParticipants(conversationId, dto, userId);
  }

  @Post(':conversationId/leave')
  async leave(
    @Param('conversationId') conversationId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.groupService.leaveGroup(conversationId, userId);
  }

  @Delete(':conversationId/participants/:userId')
  async removeParticipant(
    @Param('conversationId') conversationId: string,
    @Param('userId') targetUserId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.groupService.removeParticipant(
      conversationId,
      targetUserId,
      userId,
    );
  }

  @Patch(':conversationId/owner')
  async transferOwnership(
    @Param('conversationId') conversationId: string,
    @Body() dto: TransferOwnerDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.groupService.transferOwnership(conversationId, dto, userId);
  }

  @Delete(':conversationId')
  async remove(
    @Param('conversationId') conversationId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const userId = req.user._id.toString();

    return this.conversationsService.remove(conversationId, userId);
  }
}
