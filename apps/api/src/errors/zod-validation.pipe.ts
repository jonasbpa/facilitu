import { toValidationIssues } from '@facilitoo/contracts';
import { Injectable, type PipeTransform } from '@nestjs/common';
import type { z } from 'zod';

import { ApiException } from './api.exception.js';

/**
 * Validates a body, query or param against a contract schema:
 * `@Body(new ZodValidationPipe(createThingSchema)) body: CreateThing`.
 */
@Injectable()
export class ZodValidationPipe<Schema extends z.ZodType> implements PipeTransform {
  constructor(private readonly schema: Schema) {}

  transform(value: unknown): z.infer<Schema> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new ApiException(
        'VALIDATION_FAILED',
        undefined,
        toValidationIssues(result.error, value),
      );
    }
    return result.data;
  }
}
