import { z } from 'zod';

import { serverErrorCodeSchema } from './errors.js';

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

export const aiMessageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['USER', 'ASSISTANT']),
  content: z.string(),
  /** The assistant could not answer, or not fully. Clients translate it. */
  errorCode: serverErrorCodeSchema.nullable(),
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
