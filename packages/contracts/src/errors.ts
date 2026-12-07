import { z } from 'zod';

/**
 * The API never sends sentences: it sends an error code plus parameters and each client
 * translates them through the `errors` namespace of `@facilitu/i18n` (ADR 0007).
 */
export const serverErrorCodes = [
  'BAD_REQUEST',
  'VALIDATION_FAILED',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'PAYLOAD_TOO_LARGE',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
  // Auth and workspace (Phase 2)
  'INVALID_CREDENTIALS',
  'EMAIL_TAKEN',
  'INVALID_TOKEN',
  'SIGNUP_CLOSED',
  'BOOTSTRAP_TOKEN_REQUIRED',
  'NO_WORKSPACE',
  'LAST_OWNER',
  'INVITE_EMAIL_MISMATCH',
  'ALREADY_MEMBER',
  'EMAIL_UNCHANGED',
  'IMAGE_UNREADABLE',
  'INVALID_MFA_CODE',
  'MFA_NOT_ENABLED',
  'MFA_ALREADY_ENABLED',
  'OAUTH_NOT_CONFIGURED',
  'OAUTH_FAILED',
  'OAUTH_EMAIL_UNVERIFIED',
  'OAUTH_ACCOUNT_IN_USE',
  'LAST_SIGN_IN_METHOD',
  'PASSKEY_FAILED',
  // Finance data (Phases 3 and 4)
  'CONNECTION_EXISTS',
  'NOT_EDITABLE',
  'INVALID_SPLIT',
  'IMPORT_UNREADABLE',
  'CATEGORY_KIND_MISMATCH',
  // Planning (Phase 6)
  'BUDGET_OVERLAP',
  // AI assistant
  'AI_NOT_CONFIGURED',
  'AI_INVALID_KEY',
  'AI_MODEL_UNAVAILABLE',
  'AI_RATE_LIMITED',
  'AI_UNAVAILABLE',
  'AI_BAD_RESPONSE',
  'AI_REFUSED',
  'AI_TRUNCATED',
  'ASSISTANT_ACTION_CLOSED',
  'ASSISTANT_ACTION_STALE',
  'ASSISTANT_ACTION_LIMIT',
] as const;

/** Produced by clients (see `@facilitu/api-client`), never sent by the API. */
export const clientErrorCodes = ['NETWORK_ERROR', 'INVALID_RESPONSE'] as const;

export const errorCodes = [...serverErrorCodes, ...clientErrorCodes] as const;

export const serverErrorCodeSchema = z.enum(serverErrorCodes);
export const errorCodeSchema = z.enum(errorCodes);

export type ServerErrorCode = z.infer<typeof serverErrorCodeSchema>;
export type ClientErrorCode = (typeof clientErrorCodes)[number];
export type ErrorCode = z.infer<typeof errorCodeSchema>;

/** HTTP status the API uses for each error code. */
export const errorStatus = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
  INVALID_CREDENTIALS: 401,
  EMAIL_TAKEN: 409,
  INVALID_TOKEN: 400,
  SIGNUP_CLOSED: 403,
  BOOTSTRAP_TOKEN_REQUIRED: 403,
  NO_WORKSPACE: 403,
  LAST_OWNER: 409,
  INVITE_EMAIL_MISMATCH: 403,
  ALREADY_MEMBER: 409,
  EMAIL_UNCHANGED: 400,
  IMAGE_UNREADABLE: 400,
  INVALID_MFA_CODE: 401,
  MFA_NOT_ENABLED: 409,
  MFA_ALREADY_ENABLED: 409,
  OAUTH_NOT_CONFIGURED: 404,
  OAUTH_FAILED: 502,
  OAUTH_EMAIL_UNVERIFIED: 403,
  OAUTH_ACCOUNT_IN_USE: 409,
  LAST_SIGN_IN_METHOD: 409,
  PASSKEY_FAILED: 401,
  CONNECTION_EXISTS: 409,
  NOT_EDITABLE: 409,
  INVALID_SPLIT: 400,
  IMPORT_UNREADABLE: 400,
  CATEGORY_KIND_MISMATCH: 422,
  BUDGET_OVERLAP: 409,
  AI_NOT_CONFIGURED: 409,
  AI_INVALID_KEY: 422,
  AI_MODEL_UNAVAILABLE: 422,
  AI_RATE_LIMITED: 429,
  AI_UNAVAILABLE: 502,
  AI_BAD_RESPONSE: 502,
  AI_REFUSED: 422,
  AI_TRUNCATED: 422,
  ASSISTANT_ACTION_CLOSED: 409,
  ASSISTANT_ACTION_STALE: 409,
  ASSISTANT_ACTION_LIMIT: 429,
} as const satisfies Record<ServerErrorCode, number>;

/** Interpolation values for a translated message. Keep them free of personal data. */
export const errorParamsSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);
export type ErrorParams = z.infer<typeof errorParamsSchema>;

/** Field-level validation problems, translated through `errors:validation.<code>`. */
export const validationIssueCodes = [
  'REQUIRED',
  'INVALID_TYPE',
  'INVALID_FORMAT',
  'INVALID_VALUE',
  'TOO_SMALL',
  'TOO_BIG',
  'UNRECOGNIZED_KEYS',
  'INVALID',
] as const;
export const validationIssueCodeSchema = z.enum(validationIssueCodes);
export type ValidationIssueCode = z.infer<typeof validationIssueCodeSchema>;

export const validationIssueSchema = z.object({
  path: z.array(z.union([z.string(), z.number()])),
  code: validationIssueCodeSchema,
  params: errorParamsSchema.optional(),
});
export type ValidationIssue = z.infer<typeof validationIssueSchema>;

/** Body of every non-2xx API response. */
export const apiErrorSchema = z.object({
  statusCode: z.number().int().min(400).max(599),
  code: serverErrorCodeSchema,
  params: errorParamsSchema.optional(),
  issues: z.array(validationIssueSchema).optional(),
});
export type ApiErrorBody = z.infer<typeof apiErrorSchema>;

function toParam(value: unknown): string | number | boolean | null {
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'boolean':
      return value;
    case 'bigint':
      return Number(value);
    default:
      return null;
  }
}

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let current = input;
  for (const segment of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<PropertyKey, unknown>)[segment];
  }
  return current;
}

/**
 * Maps zod issues to translatable validation issues. Messages from zod are dropped on purpose:
 * they are English sentences, and clients render their own copy from the code and params.
 *
 * zod does not keep the offending value on its issues, so pass the parsed `input` to tell a
 * missing field (`REQUIRED`) from a wrong one.
 */
export function toValidationIssues(error: z.ZodError, input: unknown): ValidationIssue[] {
  return error.issues.map((issue): ValidationIssue => {
    const path = issue.path.map((segment) =>
      typeof segment === 'symbol' ? String(segment) : segment,
    );
    const missing = valueAt(input, issue.path) === undefined;
    switch (issue.code) {
      case 'invalid_type':
        return {
          path,
          code: missing ? 'REQUIRED' : 'INVALID_TYPE',
          params: { expected: issue.expected },
        };
      case 'too_small':
        return { path, code: 'TOO_SMALL', params: { minimum: toParam(issue.minimum) } };
      case 'too_big':
        return { path, code: 'TOO_BIG', params: { maximum: toParam(issue.maximum) } };
      case 'invalid_format':
        return { path, code: 'INVALID_FORMAT', params: { format: issue.format } };
      case 'invalid_value':
        return { path, code: missing ? 'REQUIRED' : 'INVALID_VALUE' };
      case 'unrecognized_keys':
        return { path, code: 'UNRECOGNIZED_KEYS', params: { keys: issue.keys.join(', ') } };
      case 'not_multiple_of':
      case 'invalid_union':
      case 'invalid_key':
      case 'invalid_element':
      case 'custom':
        return { path, code: 'INVALID' };
    }
  });
}
