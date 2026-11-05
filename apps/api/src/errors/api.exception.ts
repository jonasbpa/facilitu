import {
  type ApiErrorBody,
  type ErrorParams,
  errorStatus,
  type ServerErrorCode,
  type ValidationIssue,
} from '@facilitoo/contracts';
import { HttpException } from '@nestjs/common';

/**
 * Throw this from any handler: the response carries a translatable code and params, never a
 * sentence (ADR 0007).
 */
export class ApiException extends HttpException {
  constructor(
    readonly code: ServerErrorCode,
    readonly params?: ErrorParams,
    readonly issues?: ValidationIssue[],
  ) {
    super(code, errorStatus[code]);
  }

  toBody(): ApiErrorBody {
    return {
      statusCode: this.getStatus(),
      code: this.code,
      ...(this.params ? { params: this.params } : {}),
      ...(this.issues ? { issues: this.issues } : {}),
    };
  }
}
