import OpenAI from 'openai';

import type { CreateLlmClientOptions } from './client.js';
import { toOpenAiError } from './openai.js';
import {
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

type Message = OpenAI.Chat.ChatCompletionMessageParam;

const BASE_URL = 'https://api.deepseek.com';

/**
 * Thinking is on by default and, with tools, needs `reasoning_content` sent back on every later
 * request or the API answers 400. These questions do not need it, so it stays off.
 */
const NO_THINKING = { thinking: { type: 'disabled' } };

/** DeepSeek speaks the OpenAI Chat Completions format, not the Responses API. */
export function createDeepSeekClient(apiKey: string, options: CreateLlmClientOptions): LlmClient {
  const client = new OpenAI({
    apiKey,
    baseURL: options.baseURL ?? BASE_URL,
    maxRetries: MAX_RETRIES,
    timeout: REQUEST_TIMEOUT_MS,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  return {
    async listModels(signal) {
      try {
        const ids: string[] = [];
        for await (const model of client.models.list(signal ? { signal } : {})) ids.push(model.id);
        return ids;
      } catch (error) {
        throw toOpenAiError(error);
      }
    },

    async chat(request: LlmChatRequest): Promise<LlmChatResult> {
      const messages: Message[] = [
        { role: 'system', content: request.system },
        ...request.messages.map((message) => ({ role: message.role, content: message.content })),
      ];
      const tools = request.tools.map((tool): OpenAI.Chat.ChatCompletionTool => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }));
      const usage = { inputTokens: 0, outputTokens: 0 };
      try {
        for (let turn = 1; ; turn += 1) {
          const stream = await client.chat.completions.create(
            {
              model: request.model,
              messages,
              tools,
              tool_choice: turn >= request.maxTurns ? 'none' : 'auto',
              max_tokens: request.maxTokens,
              stream: true,
              stream_options: { include_usage: true },
              ...NO_THINKING,
            },
            request.signal ? { signal: request.signal } : {},
          );

          let text = '';
          let finish: string | null = null;
          const pending = new Map<number, { id: string; name: string; args: string }>();
          for await (const chunk of stream) {
            usage.inputTokens += chunk.usage?.prompt_tokens ?? 0;
            usage.outputTokens += chunk.usage?.completion_tokens ?? 0;
            const choice = chunk.choices[0];
            if (!choice) continue;
            finish = choice.finish_reason ?? finish;
            if (choice.delta.content) {
              text += choice.delta.content;
              request.onText?.(choice.delta.content);
            }
            for (const delta of choice.delta.tool_calls ?? []) {
              const call = pending.get(delta.index) ?? { id: '', name: '', args: '' };
              call.id = delta.id ?? call.id;
              call.name += delta.function?.name ?? '';
              call.args += delta.function?.arguments ?? '';
              pending.set(delta.index, call);
            }
          }

          const stop: LlmStop =
            finish === 'length' ? 'max_tokens' : finish === 'content_filter' ? 'refusal' : 'end';
          const calls = [...pending.values()];
          if (stop !== 'end' || calls.length === 0) {
            return { text: stop === 'refusal' ? '' : text, stop, usage };
          }

          messages.push({
            role: 'assistant',
            content: text || null,
            tool_calls: calls.map((call) => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: call.args },
            })),
          });
          const results = await Promise.all(
            calls.map(async (call): Promise<Message> => {
              request.onToolCall?.(call.name);
              const outcome = await request.runTool({
                name: call.name,
                input: parseArguments(call.args),
              });
              return { role: 'tool', tool_call_id: call.id, content: outcome.content };
            }),
          );
          messages.push(...results);
        }
      } catch (error) {
        throw toOpenAiError(error);
      }
    },

    async completeJson(request: LlmJsonRequest): Promise<LlmJsonResult> {
      try {
        const response = await client.chat.completions.create(
          {
            model: request.model,
            // JSON mode needs the word "json" in the prompt, and takes no schema.
            messages: [
              {
                role: 'system',
                content: `${request.system}\n\nAnswer with JSON only, matching this JSON Schema:\n${JSON.stringify(request.schema)}`,
              },
              { role: 'user', content: request.user },
            ],
            max_tokens: request.maxTokens,
            response_format: { type: 'json_object' },
            ...NO_THINKING,
          },
          request.signal ? { signal: request.signal } : {},
        );
        const choice = response.choices[0];
        if (!choice || choice.finish_reason !== 'stop') throw new LlmError('BAD_RESPONSE');
        return {
          json: parseJsonAnswer(choice.message.content ?? ''),
          usage: {
            inputTokens: response.usage?.prompt_tokens ?? 0,
            outputTokens: response.usage?.completion_tokens ?? 0,
          },
        };
      } catch (error) {
        throw toOpenAiError(error);
      }
    },
  };
}
