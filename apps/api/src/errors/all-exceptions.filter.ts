import type { ApiErrorBody, ServerErrorCode } from '@facilitoo/contracts';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';

import { ApiException } from './api.exception.js';

interface JsonResponse {
  status(code: number): JsonResponse;
  json(body: unknown): unknown;
  headersSent?: boolean;
}

const codeByStatus: Partial<Record<number, ServerErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: 'BAD_REQUEST',
  [HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
  [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
  [HttpStatus.CONFLICT]: 'CONFLICT',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'PAYLOAD_TOO_LARGE',
  [HttpStatus.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'SERVICE_UNAVAILABLE',
};

/** Status of errors raised outside Nest's exceptions, e.g. body-parser's `entity.too.large`. */
function statusOf(exception: unknown): number | undefined {
  if (exception instanceof HttpException) return exception.getStatus();
  if (typeof exception === 'object' && exception !== null) {
    const { status, statusCode } = exception as { status?: unknown; statusCode?: unknown };
    const value = typeof status === 'number' ? status : statusCode;
    if (typeof value === 'number' && value >= 400 && value <= 599) return value;
  }
  return undefined;
}

export function toErrorBody(exception: unknown): ApiErrorBody {
  if (exception instanceof ApiException) return exception.toBody();

  const status = statusOf(exception) ?? HttpStatus.INTERNAL_SERVER_ERROR;
  const code =
    codeByStatus[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : ('BAD_REQUEST' as const));
  return { statusCode: status, code };
}

/** Every HTTP error leaves the API in the contract shape: `{ statusCode, code, params?, issues? }`. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;

    const body = toErrorBody(exception);
    if (body.statusCode >= 500) {
      const detail =
        exception instanceof Error ? (exception.stack ?? exception.message) : exception;
      this.logger.error(`Unhandled error (${body.code})`, detail);
    }

    const response = host.switchToHttp().getResponse<JsonResponse>();
    if (response.headersSent) return;
    response.status(body.statusCode).json(body);
  }
}
