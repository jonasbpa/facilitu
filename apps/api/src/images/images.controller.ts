import { Controller, Get, Header, Param, ParseUUIDPipe, StreamableFile } from '@nestjs/common';

import { Public } from '../auth/auth.context.js';
import { ApiException } from '../errors/api.exception.js';
import { ImagesService } from './images.service.js';

/**
 * Photos of people and households, readable without a session: the invite page shows the
 * household's photos before sign-in, and native image views cannot attach a token. The id is a
 * random v4 UUID that changes with every new photo, so each response can be cached forever.
 */
@Controller('images')
export class ImagesController {
  constructor(private readonly images: ImagesService) {}

  @Public()
  @Get(':id')
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'")
  async get(@Param('id', new ParseUUIDPipe()) id: string): Promise<StreamableFile> {
    const image = await this.images.find(id);
    if (!image) throw new ApiException('NOT_FOUND');
    return new StreamableFile(Buffer.from(image.bytes), {
      type: image.contentType,
      length: image.bytes.byteLength,
    });
  }
}
