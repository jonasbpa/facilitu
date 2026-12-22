import {
  type AiConversation,
  type DateRange,
  type AiAction,
  aiActionSchema,
  type AiConversationDetail,
  aiConversationDetailSchema,
  aiConversationSchema,
  aiModelsResponseSchema,
  type AiProvider,
  type AiSettings,
  aiSettingsSchema,
  type AiStreamEvent,
  aiStreamEventSchema,
  type ConfirmAiActionRequest,
  imagePath,
  isMfaChallenge,
  type LoginResponse,
  loginResponseSchema,
  type OAuthProviderName,
  oauthProvidersResponseSchema,
  type OAuthStartRequest,
  oauthStartResponseSchema,
  type Passkey,
  passkeyListSchema,
  passkeyOptionsResponseSchema,
  type RecoveryCodesResponse,
  recoveryCodesResponseSchema,
  type TotpSetupResponse,
  totpSetupResponseSchema,
  type SaveAiCredentialRequest,
  type SendAiMessageRequest,
  type UpdateAiSettingsRequest,
  type Account,
  accountSchema,
  API_PREFIX,
  BILL_STATUS_HEADER,
  BILL_STATUS_VERSION,
  NATIVE_CLIENT_HEADER,
  type NativeTokens,
  apiErrorSchema,
  type AuthResponse,
  authResponseSchema,
  type SignupRequest,
  signupStatusSchema,
  type Irpf,
  irpfSchema,
  type MonthlyReport,
  monthlyReportSchema,
  type MonthSummary,
  monthSummarySchema,
  type NotificationsResponse,
  notificationsResponseSchema,
  type Preferences,
  type PushDeviceRequest,
  type WebPushSubscriptionRequest,
  webPushKeyResponseSchema,
  instanceStatusSchema,
  type InstanceSettingsRequest,
  operationalEventsSchema,
  type OperationFilters,
  type UpdateSchedule,
  type BudgetOverview,
  budgetOverviewSchema,
  type CreateGoalRequest,
  type CreateRecurringEntryRequest,
  type Forecast,
  forecastSchema,
  type Goal,
  goalSchema,
  type GoalsResponse,
  goalsResponseSchema,
  type NetWorth,
  netWorthSchema,
  type RecurringEntry,
  recurringEntrySchema,
  type UpdateGoalRequest,
  type UpdateRecurringEntryRequest,
  type BulkUpdateTransactionsRequest,
  bulkUpdateResponseSchema,
  type CardDetail,
  cardDetailSchema,
  type CardsOverview,
  cardsOverviewSchema,
  type Category,
  type CategoryKind,
  type CategoryRule,
  categoryRuleSchema,
  categorySchema,
  type Connection,
  connectionSchema,
  type CreateAccountRequest,
  type CreateCategoryRuleRequest,
  createCategoryRuleResponseSchema,
  type CreateInviteResponse,
  createInviteResponseSchema,
  type CreateTransactionRequest,
  type ErrorCode,
  type ErrorParams,
  healthResponseSchema,
  type HealthResponse,
  type ImportBatch,
  importBatchSchema,
  type ImportResult,
  importResultSchema,
  type InvitePreview,
  invitePreviewSchema,
  type MeResponse,
  meResponseSchema,
  readinessResponseSchema,
  type ReadinessResponse,
  type Role,
  type SessionInfo,
  sessionListSchema,
  type SplitTransactionRequest,
  type Transaction,
  type TransactionPage,
  transactionPageSchema,
  type TransactionQuery,
  transactionSchema,
  type UpdateAccountRequest,
  type UpdateTransactionRequest,
  type ValidationIssue,
  type WorkspaceDetail,
  workspaceDetailSchema,
  type WorkspacePhotoSlot,
  type WorkspaceSummary,
  workspaceSummarySchema,
} from '@facilitu/contracts';
import { z } from 'zod';

/**
 * Error thrown for every failed call. It carries a code and params from the contracts; the UI
 * translates them through `@facilitu/i18n` and never shows raw server text.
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
  /** Extra headers on every request. */
  headers?: Record<string, string>;
  /**
   * Native apps keep the session here instead of in cookies: requests carry `Authorization: Bearer`
   * and the `x-facilitu-client` header, and refresh sends the refresh token in the body.
   */
  tokens?: TokenStore;
  /** Wraps each refresh. The web runs one at a time across its tabs, which share the cookie. */
  refreshLock?: <T>(refresh: () => Promise<T>) => Promise<T>;
  /** Called when a refresh fails: the session is over and the app should show the login. */
  onSessionExpired?: () => void;
}

/** Where a native app keeps its tokens. Synchronous: load them before the first request. */
export interface TokenStore {
  get(): NativeTokens | null;
  set(tokens: NativeTokens | null): void;
}

export interface RequestOptions<Schema extends z.ZodType> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** JSON-serializable body, or FormData for uploads. */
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

/** Routes where a 401 is an answer (wrong password, expired link), not an expired session. */
const NO_REFRESH =
  /^\/auth\/(login|signup|refresh|logout|password\/(forgot|reset)|verify-email$|email\/confirm$|mfa\/verify$|oauth\/exchange$|passkeys\/login(\/options)?$)/;

const empty = z.unknown().transform(() => undefined);

/** The assistant stream's event types this client knows (`aiStreamEventSchema`). */
const STREAM_EVENT_TYPES: ReadonlySet<string> = new Set<string>(
  aiStreamEventSchema.options.map((option) => option.shape.type.value),
);

function photoForm(file: Blob, fileName: string): FormData {
  const form = new FormData();
  // append, not set: React Native's FormData has no set.
  form.append('file', file, fileName);
  return form;
}

/** Query string from defined values only. */
export function toQueryString(
  params: Record<string, string | number | boolean | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/**
 * `url` without trailing slashes. A loop, not `/\/+$/`: that regex rescans a run of slashes once per
 * start position, which is quadratic on a base URL with many slashes.
 */
function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charAt(end - 1) === '/') end -= 1;
  return url.slice(0, end);
}

export function createApiClient({
  baseUrl = API_PREFIX,
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  headers = {},
  onSessionExpired,
  tokens,
  refreshLock = (refresh) => refresh(),
}: ApiClientOptions = {}) {
  const root = withoutTrailingSlashes(baseUrl);
  let refreshing: Promise<'ok' | 'rejected' | 'unavailable'> | null = null;

  /** Read per attempt: a retry after a refresh must carry the new access token. */
  function sessionHeaders(): Record<string, string> {
    if (!tokens) return {};
    const accessToken = tokens.get()?.accessToken;
    return {
      [NATIVE_CLIENT_HEADER]: 'native',
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    };
  }

  async function send(path: string, init: RequestInit): Promise<Response> {
    const headers = {
      // This client knows the UNCONFIRMED bill status (older apps get CLOSED instead).
      [BILL_STATUS_HEADER]: BILL_STATUS_VERSION,
      ...(init.headers as Record<string, string>),
      ...sessionHeaders(),
    };
    try {
      return await fetchImpl(`${root}${path.startsWith('/') ? path : `/${path}`}`, {
        ...init,
        headers,
      });
    } catch (cause) {
      if (init.signal?.aborted) throw cause;
      throw new ApiError('NETWORK_ERROR', 0, { cause });
    }
  }

  /**
   * One refresh at a time, shared by every request that hit a 401 meanwhile. Only an answer from
   * the API ends a session: being offline or a failing server must not sign anybody out.
   */
  function refreshSession(): Promise<'ok' | 'rejected' | 'unavailable'> {
    const refreshToken = tokens?.get()?.refreshToken;
    refreshing ??= refreshLock(() =>
      send('/auth/refresh', {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', ...headers },
        body: JSON.stringify(refreshToken ? { refreshToken } : {}),
        credentials: 'same-origin',
      }),
    )
      .then(async (response) => {
        if (response.status >= 500) return 'unavailable' as const;
        if (!response.ok) return 'rejected' as const;
        if (tokens) {
          const parsed = authResponseSchema.safeParse(await readJson(response));
          if (!parsed.success || !parsed.data.tokens) return 'rejected' as const;
          tokens.set(parsed.data.tokens);
        }
        return 'ok' as const;
      })
      .catch(() => 'unavailable' as const)
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  }

  async function request<Schema extends z.ZodType>(
    path: string,
    { method = 'GET', body, schema, acceptStatus = [], signal }: RequestOptions<Schema>,
  ): Promise<z.infer<Schema>> {
    const form = typeof FormData !== 'undefined' && body instanceof FormData;
    const init: RequestInit = {
      method,
      headers: {
        accept: 'application/json',
        ...(body === undefined || form ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      credentials: 'same-origin',
    };
    if (body !== undefined) init.body = form ? body : JSON.stringify(body);
    if (signal) init.signal = signal;

    const response = await sendAuthenticated(path, init);
    const payload = await readJson(response);

    if (response.ok || acceptStatus.includes(response.status)) {
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        throw new ApiError('INVALID_RESPONSE', response.status, { cause: parsed.error });
      }
      return parsed.data;
    }
    throw failure(response.status, payload);
  }

  /** Sends, and on a 401 refreshes the session once and sends again. */
  async function sendAuthenticated(path: string, init: RequestInit): Promise<Response> {
    let response = await send(path, init);
    if (response.status === 401 && !NO_REFRESH.test(path)) {
      const refreshed = await refreshSession();
      if (refreshed === 'unavailable') throw new ApiError('NETWORK_ERROR', 0);
      if (refreshed === 'ok') response = await send(path, init);
      if (response.status === 401) {
        tokens?.set(null);
        onSessionExpired?.();
      }
    }
    return response;
  }

  function failure(status: number, payload: unknown): ApiError {
    const error = apiErrorSchema.safeParse(payload);
    if (error.success) {
      const details: { params?: ErrorParams; issues?: ValidationIssue[] } = {};
      if (error.data.params) details.params = error.data.params;
      if (error.data.issues) details.issues = error.data.issues;
      return new ApiError(error.data.code, status, details);
    }
    // A proxy or the platform answered (e.g. 502 from nginx, 5xx from Cloudflare).
    return new ApiError(status >= 500 ? 'SERVICE_UNAVAILABLE' : 'INVALID_RESPONSE', status);
  }

  const get = <Schema extends z.ZodType>(path: string, schema: Schema, signal?: AbortSignal) =>
    request(path, { schema, ...(signal ? { signal } : {}) });
  const post = <Schema extends z.ZodType>(path: string, body: unknown, schema: Schema) =>
    request(path, { method: 'POST', body, schema });
  const patch = <Schema extends z.ZodType>(path: string, body: unknown, schema: Schema) =>
    request(path, { method: 'PATCH', body, schema });
  const del = (path: string) => request(path, { method: 'DELETE', schema: empty });

  function keepTokens(response: AuthResponse): AuthResponse {
    if (response.tokens) tokens?.set(response.tokens);
    return response;
  }

  /** The access token names the workspace: native sessions fetch a new one after changing it. */
  async function renewAccess(me: MeResponse): Promise<MeResponse> {
    if (tokens) await refreshSession();
    return me;
  }

  return {
    request,
    /** Headers a native download or socket must add by hand to act as this session. */
    sessionHeaders,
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

    // --- Auth --------------------------------------------------------------------------------
    getSignupStatus(signal?: AbortSignal) {
      return get('/auth/signup/status', signupStatusSchema, signal);
    },
    signup(body: SignupRequest): Promise<AuthResponse> {
      return post('/auth/signup', body, authResponseSchema).then(keepTokens);
    },
    /** A session, or a challenge to finish with `verifyMfa` when the account has 2FA on. */
    login(body: { email: string; password: string }): Promise<LoginResponse> {
      return post('/auth/login', body, loginResponseSchema).then((response) =>
        isMfaChallenge(response) ? response : keepTokens(response),
      );
    },
    verifyMfa(mfaToken: string, code: string): Promise<AuthResponse> {
      return post('/auth/mfa/verify', { mfaToken, code }, authResponseSchema).then(keepTokens);
    },
    getOAuthProviders(signal?: AbortSignal): Promise<OAuthProviderName[]> {
      return get('/auth/oauth/providers', oauthProvidersResponseSchema, signal).then(
        (body) => body.providers,
      );
    },
    /** URL to open for signing in with, or linking, a Google or GitHub account. */
    oauthUrl(provider: OAuthProviderName, body: OAuthStartRequest): Promise<string> {
      return post(`/auth/oauth/${provider}/url`, body, oauthStartResponseSchema).then(
        (response) => response.url,
      );
    },
    /** Trades the code the callback page received; answered like `login`. */
    oauthExchange(code: string): Promise<LoginResponse> {
      return post('/auth/oauth/exchange', { code }, loginResponseSchema).then((response) =>
        isMfaChallenge(response) ? response : keepTokens(response),
      );
    },
    unlinkOAuth(provider: OAuthProviderName): Promise<MeResponse> {
      return request(`/auth/oauth/${provider}`, { method: 'DELETE', schema: meResponseSchema });
    },
    listPasskeys(signal?: AbortSignal): Promise<Passkey[]> {
      return get('/auth/passkeys', passkeyListSchema, signal).then((body) => body.passkeys);
    },
    /** WebAuthn creation options, as JSON, for `startRegistration` or the native API. */
    passkeyRegistrationOptions(): Promise<Record<string, unknown>> {
      return post('/auth/passkeys/register/options', {}, passkeyOptionsResponseSchema).then(
        (body) => body.options,
      );
    },
    registerPasskey(credential: Record<string, unknown>, name: string): Promise<Passkey[]> {
      return post('/auth/passkeys/register', { credential, name }, passkeyListSchema).then(
        (body) => body.passkeys,
      );
    },
    renamePasskey(id: string, name: string): Promise<Passkey[]> {
      return patch(`/auth/passkeys/${id}`, { name }, passkeyListSchema).then(
        (body) => body.passkeys,
      );
    },
    removePasskey(id: string): Promise<Passkey[]> {
      return request(`/auth/passkeys/${id}`, { method: 'DELETE', schema: passkeyListSchema }).then(
        (body) => body.passkeys,
      );
    },
    passkeyLoginOptions(): Promise<Record<string, unknown>> {
      return post('/auth/passkeys/login/options', {}, passkeyOptionsResponseSchema).then(
        (body) => body.options,
      );
    },
    /** Answered like `login`. */
    passkeyLogin(credential: Record<string, unknown>): Promise<LoginResponse> {
      return post('/auth/passkeys/login', { credential }, loginResponseSchema).then((response) =>
        isMfaChallenge(response) ? response : keepTokens(response),
      );
    },
    setupTotp(): Promise<TotpSetupResponse> {
      return post('/auth/mfa/totp/setup', {}, totpSetupResponseSchema);
    },
    enableTotp(code: string): Promise<RecoveryCodesResponse> {
      return post('/auth/mfa/totp/enable', { code }, recoveryCodesResponseSchema);
    },
    disableMfa(code: string): Promise<void> {
      return post('/auth/mfa/disable', { code }, empty);
    },
    regenerateRecoveryCodes(code: string): Promise<RecoveryCodesResponse> {
      return post('/auth/mfa/recovery-codes', { code }, recoveryCodesResponseSchema);
    },
    async logout(): Promise<void> {
      const refreshToken = tokens?.get()?.refreshToken;
      try {
        await request('/auth/logout', {
          method: 'POST',
          body: refreshToken ? { refreshToken } : {},
          schema: empty,
        });
      } finally {
        tokens?.set(null);
      }
    },
    getMe(signal?: AbortSignal): Promise<MeResponse> {
      return get('/auth/me', meResponseSchema, signal);
    },
    switchWorkspace(workspaceId: string): Promise<MeResponse> {
      return post('/auth/workspace', { workspaceId }, meResponseSchema).then(renewAccess);
    },
    listSessions(signal?: AbortSignal): Promise<SessionInfo[]> {
      return get('/auth/sessions', sessionListSchema, signal).then((body) => body.sessions);
    },
    revokeSession(id: string): Promise<void> {
      return del(`/auth/sessions/${id}`);
    },
    verifyEmail(token: string): Promise<void> {
      return post('/auth/verify-email', { token }, empty);
    },
    resendVerification(): Promise<void> {
      return post('/auth/verify-email/resend', {}, empty);
    },
    forgotPassword(email: string): Promise<void> {
      return post('/auth/password/forgot', { email }, empty);
    },
    resetPassword(token: string, password: string): Promise<void> {
      return post('/auth/password/reset', { token, password }, empty);
    },
    /** `currentPassword` is undefined only for an account that has no password yet. */
    changePassword(currentPassword: string | undefined, newPassword: string): Promise<void> {
      return post(
        '/auth/password/change',
        currentPassword === undefined ? { newPassword } : { currentPassword, newPassword },
        empty,
      );
    },
    updateProfile(body: { name: string }): Promise<MeResponse> {
      return patch('/auth/profile', body, meResponseSchema);
    },
    /** Sends a confirmation link to `newEmail`; `me.user.pendingEmail` shows it until opened. */
    requestEmailChange(body: { newEmail: string; password?: string }): Promise<MeResponse> {
      return post('/auth/email/change', body, meResponseSchema);
    },
    cancelEmailChange(): Promise<MeResponse> {
      return request('/auth/email/change', { method: 'DELETE', schema: meResponseSchema });
    },
    confirmEmailChange(token: string): Promise<void> {
      return post('/auth/email/confirm', { token }, empty);
    },
    uploadAvatar(file: Blob, fileName: string): Promise<MeResponse> {
      return request('/auth/avatar', {
        method: 'POST',
        body: photoForm(file, fileName),
        schema: meResponseSchema,
      });
    },
    removeAvatar(): Promise<MeResponse> {
      return request('/auth/avatar', { method: 'DELETE', schema: meResponseSchema });
    },
    /** Absolute URL of a stored photo; null passes through for "no photo". */
    imageUrl(id: string | null): string | null {
      return id ? `${root}${imagePath(id)}` : null;
    },

    // --- Workspace ---------------------------------------------------------------------------
    getWorkspace(signal?: AbortSignal): Promise<WorkspaceDetail> {
      return get('/workspace', workspaceDetailSchema, signal);
    },
    uploadWorkspacePhoto(
      slot: WorkspacePhotoSlot,
      file: Blob,
      fileName: string,
    ): Promise<WorkspaceDetail> {
      return request(`/workspace/photos/${slot}`, {
        method: 'POST',
        body: photoForm(file, fileName),
        schema: workspaceDetailSchema,
      });
    },
    removeWorkspacePhoto(slot: WorkspacePhotoSlot): Promise<WorkspaceDetail> {
      return request(`/workspace/photos/${slot}`, {
        method: 'DELETE',
        schema: workspaceDetailSchema,
      });
    },
    renameWorkspace(name: string): Promise<WorkspaceDetail> {
      return patch('/workspace', { name }, workspaceDetailSchema);
    },
    createWorkspace(name: string): Promise<WorkspaceSummary> {
      return post('/workspaces', { name }, workspaceSummarySchema);
    },
    updateMember(userId: string, role: Role): Promise<void> {
      return patch(`/workspace/members/${userId}`, { role }, empty);
    },
    removeMember(userId: string): Promise<void> {
      return del(`/workspace/members/${userId}`);
    },
    createInvite(email: string, role: Role): Promise<CreateInviteResponse> {
      return post('/workspace/invites', { email, role }, createInviteResponseSchema);
    },
    revokeInvite(id: string): Promise<void> {
      return del(`/workspace/invites/${id}`);
    },
    previewInvite(token: string, signal?: AbortSignal): Promise<InvitePreview> {
      return get(`/invites/${encodeURIComponent(token)}`, invitePreviewSchema, signal);
    },
    acceptInvite(token: string): Promise<MeResponse> {
      return post(`/invites/${encodeURIComponent(token)}/accept`, {}, meResponseSchema).then(
        renewAccess,
      );
    },

    // --- Connections and accounts ------------------------------------------------------------
    listConnections(signal?: AbortSignal): Promise<Connection[]> {
      return get('/connections', z.array(connectionSchema), signal);
    },
    createConnection(itemId: string): Promise<Connection> {
      return post('/connections', { itemId }, connectionSchema);
    },
    syncConnection(id: string): Promise<void> {
      return post(`/connections/${id}/sync`, {}, empty);
    },
    deleteConnection(id: string): Promise<void> {
      return del(`/connections/${id}`);
    },
    listAccounts(signal?: AbortSignal): Promise<Account[]> {
      return get('/accounts', z.array(accountSchema), signal);
    },
    createAccount(body: CreateAccountRequest): Promise<Account> {
      return post('/accounts', body, accountSchema);
    },
    updateAccount(id: string, body: UpdateAccountRequest): Promise<Account> {
      return patch(`/accounts/${id}`, body, accountSchema);
    },
    deleteAccount(id: string): Promise<void> {
      return del(`/accounts/${id}`);
    },

    // --- Categories and rules ----------------------------------------------------------------
    listCategories(signal?: AbortSignal): Promise<Category[]> {
      return get('/categories', z.array(categorySchema), signal);
    },
    createCategory(body: {
      name: string;
      kind: CategoryKind;
      parentId?: string;
    }): Promise<Category> {
      return post('/categories', body, categorySchema);
    },
    updateCategory(
      id: string,
      body: { name?: string | null; archived?: boolean },
    ): Promise<Category> {
      return patch(`/categories/${id}`, body, categorySchema);
    },
    listRules(signal?: AbortSignal): Promise<CategoryRule[]> {
      return get('/category-rules', z.array(categoryRuleSchema), signal);
    },
    createRule(
      body: CreateCategoryRuleRequest,
    ): Promise<{ rule: CategoryRule; updatedTransactions: number }> {
      return post('/category-rules', body, createCategoryRuleResponseSchema);
    },
    deleteRule(id: string): Promise<void> {
      return del(`/category-rules/${id}`);
    },

    // --- Transactions ------------------------------------------------------------------------
    listTransactions(query: TransactionQuery, signal?: AbortSignal): Promise<TransactionPage> {
      return get(`/transactions${toQueryString({ ...query })}`, transactionPageSchema, signal);
    },
    /** Same-origin URL of the CSV or XLSX export for these filters (a plain link downloads it). */
    exportTransactionsUrl(
      query: Omit<TransactionQuery, 'cursor' | 'limit'>,
      format: 'csv' | 'xlsx' = 'csv',
    ): string {
      return `${root}/transactions/export.${format}${toQueryString({ ...query })}`;
    },
    createTransaction(body: CreateTransactionRequest): Promise<Transaction> {
      return post('/transactions', body, transactionSchema);
    },
    updateTransaction(id: string, body: UpdateTransactionRequest): Promise<Transaction> {
      return patch(`/transactions/${id}`, body, transactionSchema);
    },
    bulkUpdateTransactions(body: BulkUpdateTransactionsRequest): Promise<number> {
      return post('/transactions/bulk', body, bulkUpdateResponseSchema).then((r) => r.updated);
    },
    splitTransaction(id: string, body: SplitTransactionRequest): Promise<Transaction[]> {
      return post(`/transactions/${id}/split`, body, z.array(transactionSchema));
    },
    unsplitTransaction(id: string): Promise<Transaction> {
      return request(`/transactions/${id}/split`, { method: 'DELETE', schema: transactionSchema });
    },
    unlinkTransfer(id: string): Promise<void> {
      return del(`/transactions/${id}/transfer`);
    },
    deleteTransaction(id: string): Promise<void> {
      return del(`/transactions/${id}`);
    },

    // --- Credit cards ------------------------------------------------------------------------
    getCards(signal?: AbortSignal): Promise<CardsOverview> {
      return get('/cards', cardsOverviewSchema, signal);
    },
    getCard(accountId: string, signal?: AbortSignal): Promise<CardDetail> {
      return get(`/cards/${accountId}`, cardDetailSchema, signal);
    },

    // --- Insights ----------------------------------------------------------------------------
    getSummary(period: DateRange, signal?: AbortSignal): Promise<MonthSummary> {
      return get(`/insights/summary${toQueryString({ ...period })}`, monthSummarySchema, signal);
    },
    getReport(period: DateRange, signal?: AbortSignal): Promise<MonthlyReport> {
      return get(`/insights/report${toQueryString({ ...period })}`, monthlyReportSchema, signal);
    },
    getIrpf(year: number, signal?: AbortSignal): Promise<Irpf> {
      return get(`/insights/irpf?year=${String(year)}`, irpfSchema, signal);
    },
    /** Same-origin URL of the year's deductible expenses as CSV. */
    irpfExportUrl(year: number): string {
      return `${root}/insights/irpf/export.csv?year=${String(year)}`;
    },
    getNotifications(signal?: AbortSignal): Promise<NotificationsResponse> {
      return get('/notifications', notificationsResponseSchema, signal);
    },
    /** Marks these notifications read, or every one when `ids` is omitted. */
    markNotificationsRead(ids?: string[]): Promise<void> {
      return post('/notifications/read', ids ? { ids } : {}, empty);
    },
    updatePreferences(body: Partial<Preferences>): Promise<MeResponse> {
      return patch('/auth/preferences', body, meResponseSchema);
    },

    registerPushDevice(body: PushDeviceRequest): Promise<void> {
      return post('/auth/push-devices', body, empty);
    },
    removePushDevice(token: string): Promise<void> {
      return request('/auth/push-devices', { method: 'DELETE', body: { token }, schema: empty });
    },

    getInstanceStatus(signal?: AbortSignal) {
      return get('/instance', instanceStatusSchema, signal);
    },
    getInstanceEvents(filters: OperationFilters, signal?: AbortSignal) {
      const query = new URLSearchParams();
      if (filters.type) query.set('type', filters.type);
      if (filters.result) query.set('result', filters.result);
      return get(`/instance/events?${query}`, operationalEventsSchema, signal);
    },
    saveInstanceSettings(body: InstanceSettingsRequest) {
      return request('/instance/settings', { method: 'PUT', body, schema: empty });
    },
    testInstancePluggy() {
      return post('/instance/pluggy/test', {}, z.object({ ok: z.boolean() }));
    },
    requestInstanceUpdate() {
      return request('/instance/update', { method: 'POST', schema: empty });
    },
    saveInstanceSchedule(body: UpdateSchedule) {
      return request('/instance/schedule', { method: 'PUT', body, schema: empty });
    },
    getWebPushKey(signal?: AbortSignal): Promise<string | null> {
      return get('/auth/push-devices/web-key', webPushKeyResponseSchema, signal).then(
        (body) => body.publicKey,
      );
    },
    webPushStatus(endpoint: string) {
      return post('/auth/push-devices/web/status', { endpoint }, z.object({ active: z.boolean() }));
    },
    testWebPush(endpoint: string) {
      return post('/auth/push-devices/web/test', { endpoint }, z.object({ accepted: z.boolean() }));
    },
    registerWebPush(body: WebPushSubscriptionRequest): Promise<void> {
      return post('/auth/push-devices/web', body, empty);
    },
    removeWebPush(endpoint: string): Promise<void> {
      return request('/auth/push-devices/web', {
        method: 'DELETE',
        body: { endpoint },
        schema: empty,
      });
    },

    // --- Assistant ---------------------------------------------------------------------------
    getAiSettings(signal?: AbortSignal): Promise<AiSettings> {
      return get('/assistant/settings', aiSettingsSchema, signal);
    },
    updateAiSettings(body: UpdateAiSettingsRequest): Promise<AiSettings> {
      return patch('/assistant/settings', body, aiSettingsSchema);
    },
    saveAiCredential(provider: AiProvider, body: SaveAiCredentialRequest): Promise<AiSettings> {
      return request(`/assistant/credentials/${provider}`, {
        method: 'PUT',
        body,
        schema: aiSettingsSchema,
      });
    },
    removeAiCredential(provider: AiProvider): Promise<AiSettings> {
      return request(`/assistant/credentials/${provider}`, {
        method: 'DELETE',
        schema: aiSettingsSchema,
      });
    },
    async getAiModels(provider: AiProvider, signal?: AbortSignal): Promise<string[]> {
      const { models } = await get(
        `/assistant/credentials/${provider}/models`,
        aiModelsResponseSchema,
        signal,
      );
      return models;
    },
    getAiConversations(signal?: AbortSignal): Promise<AiConversation[]> {
      return get('/assistant/conversations', z.array(aiConversationSchema), signal);
    },
    getAiConversation(id: string, signal?: AbortSignal): Promise<AiConversationDetail> {
      return get(`/assistant/conversations/${id}`, aiConversationDetailSchema, signal);
    },
    deleteAiConversation(id: string): Promise<void> {
      return del(`/assistant/conversations/${id}`);
    },
    /** Applies a change the assistant proposed; the result carries its new status. */
    confirmAiAction(id: string, body: ConfirmAiActionRequest): Promise<AiAction> {
      return post(`/assistant/actions/${id}/confirm`, body, aiActionSchema);
    },
    discardAiAction(id: string): Promise<AiAction> {
      return post(`/assistant/actions/${id}/discard`, {}, aiActionSchema);
    },
    undoAiAction(id: string): Promise<AiAction> {
      return post(`/assistant/actions/${id}/undo`, {}, aiActionSchema);
    },
    /**
     * Asks a question and calls `onEvent` as the answer streams. Resolves when it ends. A refusal
     * before the stream rejects like any other call; so does a connection lost before `done`.
     */
    async sendAiMessage(
      body: SendAiMessageRequest,
      onEvent: (event: AiStreamEvent) => void,
      signal?: AbortSignal,
    ): Promise<void> {
      const init: RequestInit = {
        method: 'POST',
        headers: {
          accept: 'text/event-stream',
          'content-type': 'application/json',
          ...headers,
        },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      };
      if (signal) init.signal = signal;
      const response = await sendAuthenticated('/assistant/messages', init);
      if (!response.ok) throw failure(response.status, await readJson(response));
      if (!response.body) throw new ApiError('INVALID_RESPONSE', response.status);

      let finished = false;
      const handle = (chunk: string) => {
        if (!chunk.startsWith('data: ')) return; // heartbeats are comments
        const raw: unknown = JSON.parse(chunk.slice('data: '.length));
        const parsed = aiStreamEventSchema.safeParse(raw);
        if (!parsed.success) {
          // An event type added after this client was built is skipped, so an older app keeps
          // working against a newer server; a known type that does not parse is an error.
          const type = (raw as { type?: unknown } | null)?.type;
          if (typeof type === 'string' && !STREAM_EVENT_TYPES.has(type)) return;
          throw new ApiError('INVALID_RESPONSE', response.status);
        }
        if (parsed.data.type === 'error') throw new ApiError(parsed.data.code, response.status);
        if (parsed.data.type === 'done') finished = true;
        onEvent(parsed.data);
      };

      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += value;
          const chunks = buffer.split('\n\n');
          buffer = chunks.pop() ?? '';
          chunks.forEach(handle);
        }
      } catch (cause) {
        if (cause instanceof ApiError || signal?.aborted) throw cause;
        throw new ApiError('NETWORK_ERROR', 0, { cause });
      }
      if (!finished) throw new ApiError('NETWORK_ERROR', 0);
    },

    // --- Planning ----------------------------------------------------------------------------
    getBudgets(month: string | undefined, signal?: AbortSignal): Promise<BudgetOverview> {
      return get(`/budgets${toQueryString({ month })}`, budgetOverviewSchema, signal);
    },
    setBudget(categoryId: string, amountCents: number): Promise<void> {
      return request(`/budgets/${categoryId}`, {
        method: 'PUT',
        body: { amountCents },
        schema: empty,
      });
    },
    deleteBudget(categoryId: string): Promise<void> {
      return del(`/budgets/${categoryId}`);
    },
    getGoals(signal?: AbortSignal): Promise<GoalsResponse> {
      return get('/goals', goalsResponseSchema, signal);
    },
    createGoal(body: CreateGoalRequest): Promise<Goal> {
      return post('/goals', body, goalSchema);
    },
    updateGoal(id: string, body: UpdateGoalRequest): Promise<Goal> {
      return patch(`/goals/${id}`, body, goalSchema);
    },
    deleteGoal(id: string): Promise<void> {
      return del(`/goals/${id}`);
    },
    listRecurring(signal?: AbortSignal): Promise<RecurringEntry[]> {
      return get('/recurring', z.array(recurringEntrySchema), signal);
    },
    createRecurring(body: CreateRecurringEntryRequest): Promise<RecurringEntry> {
      return post('/recurring', body, recurringEntrySchema);
    },
    updateRecurring(id: string, body: UpdateRecurringEntryRequest): Promise<RecurringEntry> {
      return patch(`/recurring/${id}`, body, recurringEntrySchema);
    },
    deleteRecurring(id: string): Promise<void> {
      return del(`/recurring/${id}`);
    },
    getForecast(days: number, signal?: AbortSignal): Promise<Forecast> {
      return get(`/forecast?days=${String(days)}`, forecastSchema, signal);
    },
    getNetWorth(signal?: AbortSignal): Promise<NetWorth> {
      return get('/net-worth', netWorthSchema, signal);
    },

    // --- Imports -----------------------------------------------------------------------------
    listImports(signal?: AbortSignal): Promise<ImportBatch[]> {
      return get('/imports', z.array(importBatchSchema), signal);
    },
    importStatement(accountId: string, file: Blob, fileName: string): Promise<ImportResult> {
      const form = new FormData();
      // append, not set: React Native's FormData has no set.
      form.append('accountId', accountId);
      form.append('file', file, fileName);
      return request('/imports', { method: 'POST', body: form, schema: importResultSchema });
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
