import {
  type ImportBatch,
  importRequestFieldsSchema,
  type ImportResult,
  MAX_IMPORT_BYTES,
} from '@facilitoo/contracts';
import { Body, Controller, Get, Header, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { z } from 'zod';

import { type AuthContext, CurrentAuth, MinRole } from '../auth/auth.context.js';
import { ApiException } from '../errors/api.exception.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import { ImportsService, type UploadedStatement } from './imports.service.js';

@Controller('imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  list(@CurrentAuth() auth: AuthContext): Promise<ImportBatch[]> {
    return this.imports.list(auth);
  }

  /** multipart/form-data: `file` (OFX or CSV, up to 5 MB), `accountId`, `invertAmounts`. */
  @Post()
  @MinRole('MEMBER')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_IMPORT_BYTES, files: 1, fields: 5 } }),
  )
  create(
    @CurrentAuth() auth: AuthContext,
    @UploadedFile() file: UploadedStatement | undefined,
    @Body(new ZodValidationPipe(importRequestFieldsSchema))
    body: z.infer<typeof importRequestFieldsSchema>,
  ): Promise<ImportResult> {
    if (!file) {
      throw new ApiException('VALIDATION_FAILED', undefined, [
        { path: ['file'], code: 'REQUIRED' },
      ]);
    }
    return this.imports.importStatement(auth, body.accountId, file, body.invertAmounts);
  }
}
