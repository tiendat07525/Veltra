import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Min } from 'class-validator';

// What the info panel lists: media = images and videos, file = documents and audio
export const ATTACHMENT_GROUPS = ['media', 'file'] as const;
export type AttachmentGroup = (typeof ATTACHMENT_GROUPS)[number];

export class ListAttachmentsDto {
  @IsIn(ATTACHMENT_GROUPS)
  kind: AttachmentGroup;

  // seq of the oldest message already loaded: returns files of older messages
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  beforeSeq?: number;
}
