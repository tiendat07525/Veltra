import { IsString, MaxLength } from 'class-validator';

// PATCH /message/:messageId — the new text. '' removes the caption of a message with files;
// "empty text and no files" is rejected in MessageService (whitespace counts as empty).
export class EditMessageDto {
  @IsString()
  @MaxLength(500)
  content: string;
}
