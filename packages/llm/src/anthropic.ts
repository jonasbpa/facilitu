import Anthropic from '@anthropic-ai/sdk';

import type { CreateLlmClientOptions } from './client.js';
import {
  codeForStatus,
  LlmError,
  type LlmChatRequest,
  type LlmChatResult,
  type LlmClient,
  type LlmJsonRequest,
  type LlmJsonResult,
  type LlmStop,
  type LlmTool,
  MAX_RETRIES,
  parseJsonAnswer,
  REQUEST_TIMEOUT_MS,
} from './types.js';

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;

/** Models with the server-side fallback: a declined request is retried on another model. */
const SERVER_FALLBACK = /^claude-(fable-5-1|opus-5-5|opus-5|sonnet-5-5)$/;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Models that accept `output_config.effort`; older ones answer 400 to it. */
const HAS_EFFORT = /^claude-(fable|opus|sonnet|haiku)-5/;
/** An unparseable tool input from eager streaming is re-issued this many times in a row. */
const JSON_RETRIES = 2;

function toLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  if (error instanceof Anthropic.APIUserAbortError) throw error;
  if (error instanceof Anthropic.APIError)
    return new LlmError(codeForStatus(error.status as number | undefined));
  return new LlmError('UNAVAILABLE');
}

function fallbackOptions(model: string) {
  return SERVER_FALLBACK.test(model)
    ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const }
    : {};
}

function effortOption(model: string, effort: 'low' | 'medium') {
  return HAS_EFFORT.test(model) ? { effort } : {};
}

function toTool(tool: LlmTool): Anthropic.Beta.Messages.BetaTool {
  return {
    name: tool.name,
    description: tool.description,
    eager_input_streaming: true,
    input_schema: tool.parameters as Anthropic.Beta.Messages.BetaTool.InputSchema,
  };
}

function textOf(message: BetaMessage): string {
  return message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
}

function stopOf(message: BetaMessage): LlmStop {
  if (message.stop_reason === 'refusal') return 'refusal';
  if (message.stop_reason === 'max_tokens') return 'max_tokens';
  return 'end';
}

/** How the SDK reports a tool input it could not parse when eager streaming is on. */
function isJsonError(error: unknown): boolean {
  return error instanceof Error && error.name === 'SyntaxError';
}

export function createAnthropicClient(apiKey: string, options: CreateLlmClientOptions): LlmClient {
  const client = new Anthropic({
    apiKey,
    maxRetries: MAX_RETRIES,
    timeout: REQUEST_TIMEOUT_MS,
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  return {
    async listModels(signal) {
      try {
        const ids: string[] = [];
        for await (const model of client.models.list({ limit: 100 }, signal ? { signal } : {})) {
          ids.push(model.id);
        }
        return ids;
      } catch (error) {
        throw toLlmError(error);
      }
    },

    async chat(request: LlmChatRequest): Promise<LlmChatResult> {
      const messages: Anthropic.Beta.Messages.BetaMessageParam[] = request.messages.map(
        (message) => ({ role: message.role, content: message.content }),
      );
      const tools = request.tools.map(toTool);
      const usage = { inputTokens: 0, outputTokens: 0 };
      let jsonRetries = 0;
      let turn = 1;
      try {
        for (;;) {
          const stream = client.beta.messages.stream(
            {
              model: request.model,
              max_tokens: request.maxTokens,
              system: request.system,
              cache_control: { type: 'ephemeral' },
              messages,
              tools,
              // The last turn must answer: the tools stay declared because history uses them.
              tool_choice: { type: turn >= request.maxTurns ? 'none' : 'auto' },
              output_config: effortOption(request.model, 'medium'),
              ...fallbackOptions(request.model),
            },
            request.signal ? { signal: request.signal } : {},
          );
          stream.on('text', (delta) => request.onText?.(delta));

          let message: BetaMessage;
          try {
            message = await stream.finalMessage();
            jsonRetries = 0;
          } catch (error) {
            if (!isJsonError(error) || jsonRetries >= JSON_RETRIES) throw error;
            jsonRetries += 1;
            continue;
          }
          usage.inputTokens +=
            message.usage.input_tokens +
            (message.usage.cache_creation_input_tokens ?? 0) +
            (message.usage.cache_read_input_tokens ?? 0);
          usage.outputTokens += message.usage.output_tokens;

          const stop = stopOf(message);
          const calls = message.content.flatMap((block) =>
            block.type === 'tool_use' ? [block] : [],
          );
          // A refusal or the token cap can cut a call off mid-input: never run that turn's tools.
          if (stop !== 'end' || calls.length === 0) {
            return { text: stop === 'refusal' ? '' : textOf(message), stop, usage };
          }

          // Appended unchanged, thinking blocks included: the API checks them on the next turn.
          messages.push({ role: 'assistant', content: message.content });
          const results = await Promise.all(
            calls.map(async (call): Promise<Anthropic.Beta.Messages.BetaToolResultBlockParam> => {
              request.onToolCall?.(call.name);
              const outcome = await request.runTool({ name: call.name, input: call.input });
              return {
                type: 'tool_result',
                tool_use_id: call.id,
                content: outcome.content,
                is_error: outcome.isError,
              };
            }),
          );
          messages.push({ role: 'user', content: results });
          turn += 1;
        }
      } catch (error) {
        throw toLlmError(error);
      }
    },

    async completeJson(request: LlmJsonRequest): Promise<LlmJsonResult> {
      try {
        const stream = client.beta.messages.stream(
          {
            model: request.model,
            max_tokens: request.maxTokens,
            system: request.system,
            messages: [{ role: 'user', content: request.user }],
            output_config: {
              ...effortOption(request.model, 'low'),
              format: { type: 'json_schema', schema: request.schema },
            },
            ...fallbackOptions(request.model),
          },
          request.signal ? { signal: request.signal } : {},
        );
        const message = await stream.finalMessage();
        if (stopOf(message) !== 'end') throw new LlmError('BAD_RESPONSE');
        return {
          json: parseJsonAnswer(textOf(message)),
          usage: {
            inputTokens: message.usage.input_tokens,
            outputTokens: message.usage.output_tokens,
          },
        };
      } catch (error) {
        throw toLlmError(error);
      }
    },
  };
}
