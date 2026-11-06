import { errorStatus } from '@facilitoo/contracts';

interface OriginRequest {
  method: string;
  headers: Record<string, string | string[] | undefined>;
}

interface OriginResponse {
  status(code: number): { json(body: unknown): unknown };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence in depth on top of SameSite cookies: a state-changing request that carries an
 * Origin header must come from the web app's own origin. Requests without Origin (native apps,
 * server-to-server webhooks) pass; they cannot ride on a browser's cookies.
 */
export function originCheckMiddleware(appOrigin: string) {
  return (request: OriginRequest, response: OriginResponse, next: () => void): void => {
    const origin = request.headers.origin;
    if (SAFE_METHODS.has(request.method) || origin === undefined || origin === appOrigin) {
      next();
      return;
    }
    response.status(errorStatus.FORBIDDEN).json({ statusCode: 403, code: 'FORBIDDEN' });
  };
}
