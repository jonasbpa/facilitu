import {
  API_PREFIX,
  apiErrorSchema,
  type ErrorCode,
  type ErrorParams,
  healthResponseSchema,
  type HealthResponse,
  readinessResponseSchema,
  type ReadinessResponse,
  type ValidationIssue,
} from '@facilitoo/contracts';
import type { z } from 'zod';

/**
 * Error thrown for every failed call. It carries a code and params from the contracts; the UI
 * translates them through `@facilitoo/i18n` and never shows raw server text.
 */
export class ApiError extends Error {
  readonly code: ErrorCode;
  /** HTTP status, or 0 when the request never got a response. */
  readonly status: number;
  readonly params: ErrorParams | undefined;
  readonly issues: ValidationIssue[] | undefined;

  constructor(
    code: ErrorCode,
    status: number,
    details: { params?: ErrorParams; issues?: ValidationIssue[]; cause?: unknown } = {},
  ) {
    super(code, { cause: details.cause });
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.params = details.params;
    this.issues = details.issues;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export interface ApiClientOptions {
  /** Defaults to `/api`, the same-origin prefix. Mobile passes an absolute URL. */
  baseUrl?: string;
  /** Defaults to the global `fetch`; inject one for tests or custom transports. */
  fetch?: typeof fetch;
  /** Extra headers on every request (later: authorization on mobile). */
  headers?: Record<string, string>;
}

export interface RequestOptions<Schema extends z.ZodType> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** JSON-serializable body. */
  body?: unknown;
  /** Schema that validates the response body. */
  schema: Schema;
  /** Non-2xx statuses whose body is still a valid response for `schema` (e.g. readiness 503). */
  acceptStatus?: readonly number[];
  signal?: AbortSignal;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function createApiClient({
  baseUrl = API_PREFIX,
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  headers = {},
}: ApiClientOptions = {}) {
  const root = baseUrl.replace(/\/+$/, '');

  async function request<Schema extends z.ZodType>(
    path: string,
    { method = 'GET', body, schema, acceptStatus = [], signal }: RequestOptions<Schema>,
  ): Promise<z.infer<Schema>> {
    const init: RequestInit = {
      method,
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      credentials: 'same-origin',
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    if (signal) init.signal = signal;

    let response: Response;
    try {
      response = await fetchImpl(`${root}${path.startsWith('/') ? path : `/${path}`}`, init);
    } catch (cause) {
      if (signal?.aborted) throw cause;
      throw new ApiError('NETWORK_ERROR', 0, { cause });
    }

    const payload = await readJson(response);

    if (response.ok || acceptStatus.includes(response.status)) {
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        throw new ApiError('INVALID_RESPONSE', response.status, { cause: parsed.error });
      }
      return parsed.data;
    }

    const error = apiErrorSchema.safeParse(payload);
    if (error.success) {
      const details: { params?: ErrorParams; issues?: ValidationIssue[] } = {};
      if (error.data.params) details.params = error.data.params;
      if (error.data.issues) details.issues = error.data.issues;
      throw new ApiError(error.data.code, response.status, details);
    }
    // A proxy or the platform answered (e.g. 502 from nginx, 5xx from Cloudflare).
    throw new ApiError(
      response.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'INVALID_RESPONSE',
      response.status,
    );
  }

  return {
    request,
    getHealth(signal?: AbortSignal): Promise<HealthResponse> {
      return request('/health', { schema: healthResponseSchema, ...(signal ? { signal } : {}) });
    },
    getReadiness(signal?: AbortSignal): Promise<ReadinessResponse> {
      return request('/health/ready', {
        schema: readinessResponseSchema,
        acceptStatus: [503],
        ...(signal ? { signal } : {}),
      });
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
