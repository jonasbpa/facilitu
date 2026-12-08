import { Logger } from '@nestjs/common';

interface LoggedRequest {
  method: string;
  originalUrl: string;
  ip?: string | undefined;
}

interface LoggedResponse {
  statusCode: number;
  on(event: 'finish', listener: () => void): unknown;
}

/**
 * One access line per request at `debug` level, off with the default `log` level. It includes
 * the client IP as Express resolved it (trust proxy), which is personal data: enable debug logs
 * only while diagnosing, never permanently in production (docs/architecture.md).
 */
export function httpLogMiddleware(logger = new Logger('Http')) {
  return (request: LoggedRequest, response: LoggedResponse, next: () => void): void => {
    const startedAt = performance.now();
    response.on('finish', () => {
      const path = request.originalUrl.split('?')[0] ?? request.originalUrl;
      const duration = Math.round(performance.now() - startedAt);
      logger.debug(
        `${request.method} ${path} ${String(response.statusCode)} ${String(duration)}ms client=${request.ip ?? '-'}`,
      );
    });
    next();
  };
}
