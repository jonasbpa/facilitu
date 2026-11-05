import {
  BadRequestException,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { toErrorBody } from './all-exceptions.filter.js';
import { ApiException } from './api.exception.js';
import { ZodValidationPipe } from './zod-validation.pipe.js';

describe('toErrorBody', () => {
  it('keeps code and params from ApiException', () => {
    expect(toErrorBody(new ApiException('CONFLICT', { resource: 'budget' }))).toEqual({
      statusCode: 409,
      code: 'CONFLICT',
      params: { resource: 'budget' },
    });
  });

  it('maps Nest HTTP exceptions to codes, dropping their English messages', () => {
    expect(toErrorBody(new NotFoundException('Cannot GET /api/nope'))).toEqual({
      statusCode: 404,
      code: 'NOT_FOUND',
    });
    expect(toErrorBody(new BadRequestException('bad'))).toEqual({
      statusCode: 400,
      code: 'BAD_REQUEST',
    });
    expect(toErrorBody(new PayloadTooLargeException())).toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
    });
    expect(toErrorBody(new ServiceUnavailableException())).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });

  it('maps errors from Express middleware by their status', () => {
    const bodyParserError = Object.assign(new Error('request entity too large'), {
      status: 413,
      type: 'entity.too.large',
    });
    expect(toErrorBody(bodyParserError)).toEqual({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE' });
    expect(toErrorBody({ statusCode: 418 })).toEqual({ statusCode: 418, code: 'BAD_REQUEST' });
  });

  it('hides unexpected errors behind INTERNAL_ERROR', () => {
    expect(toErrorBody(new Error('db password is hunter2'))).toEqual({
      statusCode: 500,
      code: 'INTERNAL_ERROR',
    });
  });
});

describe('ZodValidationPipe', () => {
  const pipe = new ZodValidationPipe(z.object({ name: z.string().min(2) }));

  it('returns parsed values', () => {
    expect(pipe.transform({ name: 'Ana', extra: true })).toEqual({ name: 'Ana' });
  });

  it('throws VALIDATION_FAILED with translatable issues', () => {
    try {
      pipe.transform({});
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiException);
      expect((error as ApiException).toBody()).toEqual({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        issues: [{ path: ['name'], code: 'REQUIRED', params: { expected: 'string' } }],
      });
    }
  });
});
