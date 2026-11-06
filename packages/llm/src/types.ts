export type LlmProviderName = 'OPENAI' | 'ANTHROPIC' | 'DEEPSEEK';

/**
 * Why a call failed, without the provider's message: those can quote part of the API key, so they
 * never reach logs or clients.
 */
export type LlmErrorCode =
  /** The key was refused. */
  | 'INVALID_KEY'
  /** Too many requests, or the account ran out of credit. */
  | 'RATE_LIMITED'
  /** The account cannot use this model, or it does not exist. */
  | 'MODEL_UNAVAILABLE'
  /** The provider is down or could not be reached. */
  | 'UNAVAILABLE'
  /** The provider answered with something unusable. */
  | 'BAD_RESPONSE';

export class LlmError extends Error {
  constructor(readonly code: LlmErrorCode) {
    super(`LLM request failed: ${code}`);
    this.name = 'LlmError';
  }
}

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * A tool the model may call. `parameters` is JSON Schema in the strict subset every provider
 * accepts: `additionalProperties: false`, every property listed in `required`, and optional values
 * expressed as a null type.
 */
export interface LlmTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmToolCall {
  name: string;
  /** Parsed arguments, unvalidated. `undefined` when the model sent unparseable JSON. */
  input: unknown;
}

export interface LlmToolOutcome {
  content: string;
  isError: boolean;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

/** `end` is a complete answer; the others mean `text` is partial or empty. */
export type LlmStop = 'end' | 'max_tokens' | 'refusal';

export interface LlmChatRequest {
  model: string;
  system: string;
  /** Oldest first, ending with the user's question. */
  messages: readonly LlmMessage[];
  tools: readonly LlmTool[];
  /** Runs one tool call; must not throw. */
  runTool: (call: LlmToolCall) => Promise<LlmToolOutcome>;
  /** Model turns with tools before it must answer with what it has. */
  maxTurns: number;
  /** Per model turn. */
  maxTokens: number;
  onText?: (delta: string) => void;
  onToolCall?: (name: string) => void;
  signal?: AbortSignal;
}

export interface LlmChatResult {
  /** The final turn's text. Text streamed in earlier turns or before a fallback is left out. */
  text: string;
  stop: LlmStop;
  /** Across every turn of the run. */
  usage: LlmUsage;
}

export interface LlmJsonRequest {
  model: string;
  system: string;
  user: string;
  /** JSON Schema of the answer, in the same strict subset as tool parameters. */
  schema: Record<string, unknown>;
  schemaName: string;
  maxTokens: number;
  signal?: AbortSignal;
}

export interface LlmJsonResult {
  /** Parsed, unvalidated. */
  json: unknown;
  usage: LlmUsage;
}

export interface LlmClient {
  /** Model ids this key can use. Free on every provider, so it also checks the key. */
  listModels(signal?: AbortSignal): Promise<string[]>;
  chat(request: LlmChatRequest): Promise<LlmChatResult>;
  completeJson(request: LlmJsonRequest): Promise<LlmJsonResult>;
}

/** One mapping from HTTP status to a code, for every provider. */
export function codeForStatus(status: number | undefined): LlmErrorCode {
  if (status === 401 || status === 403) return 'INVALID_KEY';
  if (status === 402 || status === 429) return 'RATE_LIMITED';
  if (status === 400 || status === 404 || status === 422) return 'MODEL_UNAVAILABLE';
  return 'UNAVAILABLE';
}

export function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function parseJsonAnswer(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new LlmError('BAD_RESPONSE');
  }
}

export const REQUEST_TIMEOUT_MS = 120_000;
export const MAX_RETRIES = 2;
