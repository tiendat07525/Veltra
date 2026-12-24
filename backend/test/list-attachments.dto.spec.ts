import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ListAttachmentsDto } from '../src/conversation/dto/list-attachments.dto';

// Same options as main.ts: unknown query keys are refused, strings become numbers
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});
const parse = (query: Record<string, unknown>) =>
  pipe.transform(query, { type: 'query', metatype: ListAttachmentsDto });

describe('ListAttachmentsDto (GET /conversation/:id/attachments)', () => {
  it('accepts media / file, with a beforeSeq string turned into a number', async () => {
    await expect(parse({ kind: 'media' })).resolves.toEqual({ kind: 'media' });
    await expect(parse({ kind: 'file', beforeSeq: '42' })).resolves.toEqual({
      kind: 'file',
      beforeSeq: 42,
    });
  });

  it.each([
    ['no kind', {}],
    ['a single kind', { kind: 'image' }],
    ['an operator object', { kind: { $ne: null } }],
    ['beforeSeq 0', { kind: 'media', beforeSeq: '0' }],
    ['a fractional beforeSeq', { kind: 'media', beforeSeq: '1.5' }],
    ['a non-numeric beforeSeq', { kind: 'media', beforeSeq: 'abc' }],
    ['an unknown key', { kind: 'media', limit: '500' }],
  ])('refuses %s', async (_label, query) => {
    await expect(parse(query)).rejects.toBeInstanceOf(BadRequestException);
  });
});
