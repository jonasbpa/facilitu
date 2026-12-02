import { z } from 'zod';

import { serverErrorCodeSchema } from './errors.js';
import { monthSchema } from './cards.js';
import { centsSchema, dateOnlySchema } from './finance.js';

export const aiProviders = ['OPENAI', 'ANTHROPIC', 'DEEPSEEK'] as const;
export const aiProviderSchema = z.enum(aiProviders);
export type AiProvider = z.infer<typeof aiProviderSchema>;

/**
 * What the settings screen offers before a key lists the real models. The first of each is the
 * default, and the cheapest: the household pays per token. Any model id the key can use is
 * accepted: providers add models faster than we deploy.
 */
export const aiModelSuggestions: Record<AiProvider, readonly [string, ...string[]]> = {
  OPENAI: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.1-sol'],
  ANTHROPIC: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'],
  DEEPSEEK: ['deepseek-flash', 'deepseek-v4-pro'],
};

const modelIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\w.:/-]+$/);

export const aiCredentialSchema = z.object({
  provider: aiProviderSchema,
  model: z.string(),
  /** Last characters of the key. The key itself never comes back. */
  keyHint: z.string(),
  updatedAt: z.iso.datetime(),
});
export type AiCredential = z.infer<typeof aiCredentialSchema>;

export const aiSettingsSchema = z.object({
  /** False when the server has no AI_KEY_SECRET: keys cannot be stored, so nothing can be set. */
  available: z.boolean(),
  /** The active provider. Null means off, and no data leaves the server. */
  provider: aiProviderSchema.nullable(),
  /** The active model, so every member can see where their questions go. */
  model: z.string().nullable(),
  categorizationEnabled: z.boolean(),
  categorizationErrorCode: serverErrorCodeSchema.nullable(),
  /** Saved keys. Empty for members who cannot manage them. */
  credentials: z.array(aiCredentialSchema),
});
export type AiSettings = z.infer<typeof aiSettingsSchema>;

export const saveAiCredentialRequestSchema = z.object({
  /** Omitted to change only the model of a saved key. */
  apiKey: z.string().trim().min(8).max(500).optional(),
  model: modelIdSchema,
});
export type SaveAiCredentialRequest = z.infer<typeof saveAiCredentialRequestSchema>;

export const updateAiSettingsRequestSchema = z.object({
  provider: aiProviderSchema.nullable().optional(),
  categorizationEnabled: z.boolean().optional(),
});
export type UpdateAiSettingsRequest = z.infer<typeof updateAiSettingsRequestSchema>;

export const aiModelsResponseSchema = z.object({ models: z.array(z.string()) });
export type AiModelsResponse = z.infer<typeof aiModelsResponseSchema>;

/** The stable codes of `LlmError` (packages/llm) as API error codes. */
export const llmErrorToApiCode = {
  INVALID_KEY: 'AI_INVALID_KEY',
  RATE_LIMITED: 'AI_RATE_LIMITED',
  MODEL_UNAVAILABLE: 'AI_MODEL_UNAVAILABLE',
  UNAVAILABLE: 'AI_UNAVAILABLE',
  BAD_RESPONSE: 'AI_BAD_RESPONSE',
} as const;

// --- Conversations ------------------------------------------------------------------------------

export const AI_MESSAGE_MAX_LENGTH = 4000;

export const aiConversationSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AiConversation = z.infer<typeof aiConversationSchema>;

// --- Proposed changes ---------------------------------------------------------------------------

export const aiActionKinds = [
  'RECURRING_CREATE',
  'RECURRING_UPDATE',
  'RECURRING_REMOVE',
  'GOAL_CREATE',
  'GOAL_UPDATE',
  'GOAL_ARCHIVE',
  'GOAL_REMOVE',
  'BUDGET_SET',
  'BUDGET_REMOVE',
  'TRANSACTION_CATEGORY',
  'CATEGORY_RULE_CREATE',
] as const;
export const aiActionKindSchema = z.enum(aiActionKinds);
export type AiActionKind = z.infer<typeof aiActionKindSchema>;

/** EXPIRED: proposed and never decided in time. */
export const aiActionStatusSchema = z.enum([
  'PROPOSED',
  'APPLIED',
  'DISCARDED',
  'EXPIRED',
  'FAILED',
  'UNDONE',
]);
export type AiActionStatus = z.infer<typeof aiActionStatusSchema>;

/** One value shown on a proposal card; clients format it (money honors "Ocultar valores"). */
export const aiActionValueSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('money'), cents: centsSchema }),
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('date'), date: dateOnlySchema }),
  z.object({ type: z.literal('month'), month: monthSchema }),
  z.object({ type: z.literal('number'), value: z.number() }),
  z.object({ type: z.literal('boolean'), value: z.boolean() }),
  /** Several different values, e.g. the categories of the transactions a change covers. */
  z.object({ type: z.literal('mixed') }),
  /** A system category has a `key` (translated by clients) unless the household renamed it. */
  z.object({
    type: z.literal('category'),
    key: z.string().nullable(),
    name: z.string().nullable(),
  }),
]);
export type AiActionValue = z.infer<typeof aiActionValueSchema>;

export const aiActionFields = [
  'name',
  'amount',
  'direction',
  'dayOfMonth',
  'category',
  'account',
  'startMonth',
  'endMonth',
  'target',
  'targetDate',
  'saved',
  'goalKind',
  'limit',
  'matchText',
] as const;
export const aiActionFieldSchema = z.object({
  field: z.enum(aiActionFields),
  before: aiActionValueSchema.nullable(),
  after: aiActionValueSchema.nullable(),
});
export type AiActionField = z.infer<typeof aiActionFieldSchema>;

/** Most rows one category change touches (the bulk edit's limit). */
export const AI_ACTION_MAX_TRANSACTIONS = 500;
/** Rows a proposal card lists; the rest are counted. */
export const AI_ACTION_SHOWN_TRANSACTIONS = 20;

/**
 * A change the assistant proposed. The card is built by the server from the database, never from
 * the model's words; nothing is written until the member confirms it.
 */
export const aiActionSchema = z.object({
  id: z.uuid(),
  kind: aiActionKindSchema,
  status: aiActionStatusSchema,
  errorCode: serverErrorCodeSchema.nullable(),
  /** What it is about: a goal's or recurring entry's name, a budget's category, a rule's text. */
  subject: aiActionValueSchema.nullable(),
  fields: z.array(aiActionFieldSchema),
  /** For category changes: the first rows it changes (`transactionCount` counts them all). */
  transactions: z.array(
    z.object({ date: dateOnlySchema, description: z.string(), amountCents: centsSchema }),
  ),
  transactionCount: z.number().int(),
  /** Installments of the same purchases that follow the change. */
  siblingCount: z.number().int(),
  /** For rules: existing rows it would recategorize if applied to them. */
  matchCount: z.number().int().nullable(),
  /** Choices the member makes on the card, sent with the confirmation. */
  asks: z.object({ rememberMerchant: z.boolean(), applyToExisting: z.boolean() }),
  expiresAt: z.iso.datetime(),
  /** Until when an applied change can be undone; null when it cannot (any more). */
  undoUntil: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type AiAction = z.infer<typeof aiActionSchema>;

export const confirmAiActionRequestSchema = z.object({
  /** Category changes: also use this category for the merchant's next transactions. */
  rememberMerchant: z.boolean().optional(),
  /** Rules: also recategorize existing transactions that match. */
  applyToExisting: z.boolean().optional(),
});
export type ConfirmAiActionRequest = z.infer<typeof confirmAiActionRequestSchema>;

export const aiMessageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['USER', 'ASSISTANT']),
  content: z.string(),
  /** The assistant could not answer, or not fully. Clients translate it. */
  errorCode: serverErrorCodeSchema.nullable(),
  /** Changes this answer proposed, with their current status. */
  actions: z.array(aiActionSchema).default([]),
  createdAt: z.iso.datetime(),
});
export type AiMessage = z.infer<typeof aiMessageSchema>;

export const aiConversationDetailSchema = aiConversationSchema.extend({
  messages: z.array(aiMessageSchema),
});
export type AiConversationDetail = z.infer<typeof aiConversationDetailSchema>;

export const sendAiMessageRequestSchema = z.object({
  /** Omitted to start a new conversation. */
  conversationId: z.uuid().optional(),
  content: z.string().trim().min(1).max(AI_MESSAGE_MAX_LENGTH),
});
export type SendAiMessageRequest = z.infer<typeof sendAiMessageRequestSchema>;

/**
 * Server-sent events of `POST /assistant/messages`, in order: one `start`, any number of `tool` and
 * `text`, then `done` with the saved answer. `text` is a preview: `tool` resets it, and `done`
 * replaces it with the final text.
 */
export const aiStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('start'), conversationId: z.uuid(), message: aiMessageSchema }),
  z.object({ type: z.literal('tool'), name: z.string() }),
  z.object({ type: z.literal('text'), delta: z.string() }),
  z.object({ type: z.literal('done'), message: aiMessageSchema }),
  z.object({ type: z.literal('error'), code: serverErrorCodeSchema }),
]);
export type AiStreamEvent = z.infer<typeof aiStreamEventSchema>;
