import OpenAI from 'openai';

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
  MAX_RETRIES,
  parseArguments,
  parseJsonAnswer,
  REQUEST_TIMEOUT_MS,
} from './types.js';

type InputItem = OpenAI.Responses.ResponseInputItem;

/** Reasoning models hand back encrypted reasoning; others refuse the `include`. */
const REASONING = /^(gpt-[5-9]|o\d)/;
/** Listed models this interface cannot use. */
const NOT_TEXT = /audio|image|realtime|transcribe|tts|search|embedding|moderation|sora|dall-e/;

export function toOpenAiError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  if (error instanceof OpenAI.APIUserAbortError) throw error;
  if (error instanceof OpenAI.APIError)
    return new LlmError(codeForStatus(error.status as number | undefined));
  return new LlmError('UNAVAILABLE');
}

function stopOf(response: OpenAI.Responses.Response): LlmStop {
  if (response.status === 'incomplete') return 'max_tokens';
  const refused = response.output.some(
    (item) => item.type === 'message' && item.content.some((part) => part.type === 'refusal'),
  );
  return refused ? 'refusal' : 'end';
}

/** The SDK's `output_text` only exists on non-streamed responses. */
function textOf(response: OpenAI.Responses.Response): string {
  return response.output
    .flatMap((item) => (item.type === 'message' ? item.content : []))
    .flatMap((part) => (part.type === 'output_text' ? [part.text] : []))
    .join('');
}

/**
 * The Responses API: the newest models only call tools through it. `store: false` keeps the
 * household's data off OpenAI's conversation storage, so reasoning comes back encrypted and goes
 * back with the tool results.
 */
export function createOpenAiClient(apiKey: string, options: CreateLlmClientOptions): LlmClient {
  const client = new OpenAI({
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
        for await (const model of client.models.list(signal ? { signal } : {})) {
          if (/^(gpt-|o\d)/.test(model.id) && !NOT_TEXT.test(model.id)) ids.push(model.id);
        }
        return ids;
      } catch (error) {
        throw toOpenAiError(error);
      }
    },

    async chat(request: LlmChatRequest): Promise<LlmChatResult> {
      const input: InputItem[] = request.messages.map((message) => ({
        role: message.role,
        content: message.content,
      }));
      const tools = request.tools.map((tool): OpenAI.Responses.FunctionTool => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        strict: true,
      }));
      const usage = { inputTokens: 0, outputTokens: 0 };
      try {
        for (let turn = 1; ; turn += 1) {
          const stream = await client.responses.create(
            {
              model: request.model,
              instructions: request.system,
              input,
              tools,
              tool_choice: turn >= request.maxTurns ? 'none' : 'auto',
              max_output_tokens: request.maxTokens,
              store: false,
              ...(REASONING.test(request.model)
                ? { include: ['reasoning.encrypted_content' as const] }
                : {}),
              stream: true,
            },
            request.signal ? { signal: request.signal } : {},
          );
          let response: OpenAI.Responses.Response | undefined;
          for await (const event of stream) {
            if (event.type === 'response.output_text.delta') request.onText?.(event.delta);
            if (event.type === 'response.completed' || event.type === 'response.incomplete') {
              response = event.response;
            }
            if (event.type === 'response.failed' || event.type === 'error') {
              throw new LlmError('UNAVAILABLE');
            }
          }
          if (!response) throw new LlmError('BAD_RESPONSE');
          usage.inputTokens += response.usage?.input_tokens ?? 0;
          usage.outputTokens += response.usage?.output_tokens ?? 0;

          const stop = stopOf(response);
          const calls = response.output.flatMap((item) =>
            item.type === 'function_call' ? [item] : [],
          );
          if (stop !== 'end' || calls.length === 0) {
            return { text: stop === 'refusal' ? '' : textOf(response), stop, usage };
          }

          input.push(...(response.output as InputItem[]));
          const results = await Promise.all(
            calls.map(async (call): Promise<InputItem> => {
              request.onToolCall?.(call.name);
              const outcome = await request.runTool({
                name: call.name,
                input: parseArguments(call.arguments),
              });
              return {
                type: 'function_call_output',
                call_id: call.call_id,
                output: outcome.content,
              };
            }),
          );
          input.push(...results);
        }
      } catch (error) {
        throw toOpenAiError(error);
      }
    },

    async completeJson(request: LlmJsonRequest): Promise<LlmJsonResult> {
      try {
        const response = await client.responses.create(
          {
            model: request.model,
            instructions: request.system,
            input: request.user,
            max_output_tokens: request.maxTokens,
            store: false,
            text: {
              format: {
                type: 'json_schema',
                name: request.schemaName,
                schema: request.schema,
                strict: true,
              },
            },
          },
          request.signal ? { signal: request.signal } : {},
        );
        if (stopOf(response) !== 'end') throw new LlmError('BAD_RESPONSE');
        return {
          json: parseJsonAnswer(textOf(response)),
          usage: {
            inputTokens: response.usage?.input_tokens ?? 0,
            outputTokens: response.usage?.output_tokens ?? 0,
          },
        };
      } catch (error) {
        throw toOpenAiError(error);
      }
    },
  };
}
