import { createAnthropicClient } from './anthropic.js';
import { createDeepSeekClient } from './deepseek.js';
import { createOpenAiClient } from './openai.js';
import type { LlmClient, LlmProviderName } from './types.js';

export interface CreateLlmClientOptions {
  /** Tests only: a stand-in for the provider's API. */
  fetch?: typeof fetch;
  baseURL?: string;
}

/** A client for one household's key. Cheap: build one per request and do not keep it. */
export function createLlmClient(
  provider: LlmProviderName,
  apiKey: string,
  options: CreateLlmClientOptions = {},
): LlmClient {
  switch (provider) {
    case 'ANTHROPIC':
      return createAnthropicClient(apiKey, options);
    case 'OPENAI':
      return createOpenAiClient(apiKey, options);
    case 'DEEPSEEK':
      return createDeepSeekClient(apiKey, options);
  }
}
