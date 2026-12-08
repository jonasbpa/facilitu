import { describe, expect, it } from 'vitest';

import { createLlmClient } from './client.js';
import { maskSensitive } from './mask.js';
import { openSecret, sealSecret } from './secrets.js';
import { LlmError, type LlmProviderName, type LlmToolCall } from './types.js';

const SECRET = 'x'.repeat(64);

function sse(events: readonly unknown[], named: boolean): Response {
  const body = events
    .map((event) => {
      const type = (event as { type?: string }).type;
      return `${named && type ? `event: ${type}\n` : ''}data: ${JSON.stringify(event)}\n\n`;
    })
    .join('');
  return new Response(named ? body : `${body}data: [DONE]\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

/** Answers each POST with the next scripted response and records the bodies it was sent. */
function scripted(responses: (() => Response)[]) {
  const bodies: Record<string, unknown>[] = [];
  const urls: string[] = [];
  const fetchStub = ((input: string | URL | Request, init?: RequestInit) => {
    urls.push(input instanceof Request ? input.url : String(input));
    bodies.push(
      JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>,
    );
    const next = responses.shift();
    if (!next) throw new Error('Unexpected request');
    return Promise.resolve(next());
  }) as typeof fetch;
  return { fetchStub, bodies, urls };
}

function anthropicMessage(
  blocks: { type: string; [key: string]: unknown }[],
  stop_reason: string,
): Response {
  const events: unknown[] = [
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [],
        stop_reason: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
  ];
  blocks.forEach((block, index) => {
    if (block.type === 'text') {
      events.push({
        type: 'content_block_start',
        index,
        content_block: { type: 'text', text: '' },
      });
      events.push({
        type: 'content_block_delta',
        index,
        delta: { type: 'text_delta', text: block.text },
      });
    } else {
      events.push({
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      });
      events.push({
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
      });
    }
    events.push({ type: 'content_block_stop', index });
  });
  events.push({ type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: 5 } });
  events.push({ type: 'message_stop' });
  return sse(events, true);
}

function openAiResponse(output: unknown[], text: string): Response {
  const response = {
    id: 'resp_1',
    object: 'response',
    status: 'completed',
    output,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
  return sse(
    [
      ...(text ? [{ type: 'response.output_text.delta', delta: text }] : []),
      { type: 'response.completed', response },
    ],
    true,
  );
}

function deepSeekToolCall(): Response {
  return sse(
    [
      {
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'get_accounts', arguments: '{"a":' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { arguments: '1}' } }] },
            finish_reason: 'tool_calls',
          },
        ],
      },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
    ],
    false,
  );
}

function deepSeekText(text: string, finish = 'stop'): Response {
  return sse(
    [
      { choices: [{ index: 0, delta: { content: text }, finish_reason: finish }] },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
    ],
    false,
  );
}

const tool = {
  name: 'get_accounts',
  description: 'Accounts.',
  parameters: {
    type: 'object',
    properties: { a: { type: ['number', 'null'] } },
    required: ['a'],
    additionalProperties: false,
  },
};

function chatRequest(calls: LlmToolCall[], deltas: string[], model = 'test-model') {
  return {
    model,
    system: 'Be brief.',
    messages: [{ role: 'user' as const, content: 'Quanto tenho?' }],
    tools: [tool],
    maxTurns: 3,
    maxTokens: 100,
    runTool: (call: LlmToolCall) => {
      calls.push(call);
      return Promise.resolve({ content: '{"balance":10}', isError: false });
    },
    onText: (delta: string) => deltas.push(delta),
  };
}

function errorResponse(status: number): Response {
  return new Response(JSON.stringify({ error: { message: 'bad key sk-secret-123' } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('chat loop', () => {
  it('Anthropic: runs a tool, returns its result and replays the assistant turn unchanged', async () => {
    const { fetchStub, bodies } = scripted([
      () =>
        anthropicMessage(
          [{ type: 'tool_use', id: 'toolu_1', name: 'get_accounts', input: { a: 1 } }],
          'tool_use',
        ),
      () => anthropicMessage([{ type: 'text', text: 'R$ 10,00' }], 'end_turn'),
    ]);
    const calls: LlmToolCall[] = [];
    const deltas: string[] = [];
    const client = createLlmClient('ANTHROPIC', 'key', { fetch: fetchStub, baseURL: 'http://x' });
    const result = await client.chat(chatRequest(calls, deltas, 'claude-opus-5-5'));

    expect(result).toEqual({
      text: 'R$ 10,00',
      stop: 'end',
      usage: { inputTokens: 20, outputTokens: 10 },
    });
    expect(calls).toEqual([{ name: 'get_accounts', input: { a: 1 } }]);
    expect(deltas.join('')).toBe('R$ 10,00');
    expect(bodies[0]).toMatchObject({
      model: 'claude-opus-5-5',
      fallbacks: 'default',
      output_config: { effort: 'medium' },
    });
    const replay = bodies[1]?.['messages'] as { role: string; content: unknown }[];
    expect(replay[1]?.role).toBe('assistant');
    expect(replay[2]?.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'toolu_1',
        content: '{"balance":10}',
        is_error: false,
      },
    ]);
  });

  it('Anthropic: asks no fallback from a model without one, and refuses the last tool turn', async () => {
    const { fetchStub, bodies } = scripted([
      () => anthropicMessage([{ type: 'text', text: 'ok' }], 'end_turn'),
    ]);
    const client = createLlmClient('ANTHROPIC', 'key', { fetch: fetchStub, baseURL: 'http://x' });
    await client.chat({ ...chatRequest([], [], 'claude-haiku-5-5'), maxTurns: 1 });
    expect(bodies[0]?.['fallbacks']).toBeUndefined();
    expect(bodies[0]?.['tool_choice']).toEqual({ type: 'none' });
  });

  it('Anthropic: a refusal runs no tools and gives no text', async () => {
    const { fetchStub } = scripted([
      () =>
        anthropicMessage(
          [{ type: 'tool_use', id: 'toolu_1', name: 'get_accounts', input: {} }],
          'refusal',
        ),
    ]);
    const calls: LlmToolCall[] = [];
    const client = createLlmClient('ANTHROPIC', 'key', { fetch: fetchStub, baseURL: 'http://x' });
    const result = await client.chat(chatRequest(calls, []));
    expect(result.stop).toBe('refusal');
    expect(result.text).toBe('');
    expect(calls).toEqual([]);
  });

  it('OpenAI: uses Responses without storage and passes reasoning back', async () => {
    const reasoning = { id: 'rs_1', type: 'reasoning', summary: [], encrypted_content: 'enc' };
    const { fetchStub, bodies, urls } = scripted([
      () =>
        openAiResponse(
          [
            reasoning,
            {
              id: 'fc_1',
              type: 'function_call',
              call_id: 'call_1',
              name: 'get_accounts',
              arguments: '{"a":1}',
            },
          ],
          '',
        ),
      () =>
        openAiResponse(
          [
            {
              id: 'm_1',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'R$ 10,00', annotations: [] }],
            },
          ],
          'R$ 10,00',
        ),
    ]);
    const calls: LlmToolCall[] = [];
    const client = createLlmClient('OPENAI', 'key', { fetch: fetchStub, baseURL: 'http://x' });
    const result = await client.chat(chatRequest(calls, [], 'gpt-6.1-terra'));

    expect(result.text).toBe('R$ 10,00');
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
    expect(urls[0]).toContain('/responses');
    expect(bodies[0]).toMatchObject({
      store: false,
      include: ['reasoning.encrypted_content'],
      instructions: 'Be brief.',
    });
    const input = bodies[1]?.['input'] as unknown[];
    expect(input).toContainEqual(reasoning);
    expect(input).toContainEqual({
      type: 'function_call_output',
      call_id: 'call_1',
      output: '{"balance":10}',
    });
  });

  it('DeepSeek: joins streamed tool arguments and keeps thinking off', async () => {
    const { fetchStub, bodies, urls } = scripted([
      () => deepSeekToolCall(),
      () => deepSeekText('R$ 10,00'),
    ]);
    const calls: LlmToolCall[] = [];
    const client = createLlmClient('DEEPSEEK', 'key', { fetch: fetchStub, baseURL: 'http://x' });
    const result = await client.chat(chatRequest(calls, [], 'deepseek-flash'));

    expect(calls).toEqual([{ name: 'get_accounts', input: { a: 1 } }]);
    expect(result).toEqual({
      text: 'R$ 10,00',
      stop: 'end',
      usage: { inputTokens: 20, outputTokens: 10 },
    });
    expect(urls[0]).toContain('/chat/completions');
    expect(bodies[0]?.['thinking']).toEqual({ type: 'disabled' });
    expect(bodies[1]?.['messages']).toContainEqual({
      role: 'tool',
      tool_call_id: 'call_1',
      content: '{"balance":10}',
    });
  });

  it('DeepSeek: reports a truncated answer', async () => {
    const { fetchStub } = scripted([() => deepSeekText('parte', 'length')]);
    const client = createLlmClient('DEEPSEEK', 'key', { fetch: fetchStub, baseURL: 'http://x' });
    const result = await client.chat(chatRequest([], []));
    expect(result).toMatchObject({ text: 'parte', stop: 'max_tokens' });
  });
});

describe('errors', () => {
  it.each<[LlmProviderName, number, string]>([
    ['ANTHROPIC', 401, 'INVALID_KEY'],
    ['OPENAI', 401, 'INVALID_KEY'],
    ['DEEPSEEK', 402, 'RATE_LIMITED'],
    ['OPENAI', 404, 'MODEL_UNAVAILABLE'],
  ])('%s %i becomes %s, without the provider message', async (provider, status, code) => {
    const { fetchStub } = scripted([() => errorResponse(status)]);
    const client = createLlmClient(provider, 'key', { fetch: fetchStub, baseURL: 'http://x' });
    const error = await client.chat(chatRequest([], [])).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).code).toBe(code);
    expect((error as LlmError).message).not.toContain('sk-secret');
  });
});

describe('completeJson', () => {
  it('asks each provider for JSON in its own way', async () => {
    const json = '{"items":[]}';
    const request = {
      model: 'm',
      system: 'Classify.',
      user: 'x',
      schema: { type: 'object' },
      schemaName: 'answer',
      maxTokens: 100,
    };

    const deepseek = scripted([
      () =>
        new Response(
          JSON.stringify({
            choices: [
              { index: 0, message: { role: 'assistant', content: json }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 2 },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    ]);
    const fromDeepSeek = await createLlmClient('DEEPSEEK', 'key', {
      fetch: deepseek.fetchStub,
      baseURL: 'http://x',
    }).completeJson(request);
    expect(fromDeepSeek.json).toEqual({ items: [] });
    expect(deepseek.bodies[0]?.['response_format']).toEqual({ type: 'json_object' });

    const openai = scripted([
      () =>
        new Response(
          JSON.stringify({
            id: 'resp_1',
            object: 'response',
            status: 'completed',
            output: [
              {
                id: 'm_1',
                type: 'message',
                role: 'assistant',
                content: [{ type: 'output_text', text: json, annotations: [] }],
              },
            ],
            usage: { input_tokens: 1, output_tokens: 2 },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    ]);
    const fromOpenAi = await createLlmClient('OPENAI', 'key', {
      fetch: openai.fetchStub,
      baseURL: 'http://x',
    }).completeJson(request);
    expect(fromOpenAi.json).toEqual({ items: [] });
    expect(openai.bodies[0]?.['text']).toMatchObject({ format: { type: 'json_schema' } });

    const anthropic = scripted([
      () => anthropicMessage([{ type: 'text', text: json }], 'end_turn'),
    ]);
    const fromAnthropic = await createLlmClient('ANTHROPIC', 'key', {
      fetch: anthropic.fetchStub,
      baseURL: 'http://x',
    }).completeJson({ ...request, model: 'claude-haiku-5-5' });
    expect(fromAnthropic.json).toEqual({ items: [] });
    expect(anthropic.bodies[0]?.['output_config']).toEqual({
      effort: 'low',
      format: { type: 'json_schema', schema: { type: 'object' } },
    });
  });

  it('fails cleanly on an answer that is not JSON', async () => {
    const { fetchStub } = scripted([
      () => anthropicMessage([{ type: 'text', text: 'not json' }], 'end_turn'),
    ]);
    const client = createLlmClient('ANTHROPIC', 'key', { fetch: fetchStub, baseURL: 'http://x' });
    const error = await client
      .completeJson({
        model: 'm',
        system: 's',
        user: 'u',
        schema: {},
        schemaName: 'a',
        maxTokens: 10,
      })
      .catch((caught: unknown) => caught);
    expect((error as LlmError).code).toBe('BAD_RESPONSE');
  });
});

describe('sealed keys', () => {
  it('opens only with the same secret and context', () => {
    const sealed = sealSecret('sk-household', SECRET, 'w1:OPENAI');
    expect(sealed).not.toContain('sk-household');
    expect(openSecret(sealed, SECRET, 'w1:OPENAI')).toBe('sk-household');
    expect(() => openSecret(sealed, SECRET, 'w2:OPENAI')).toThrow();
    expect(() => openSecret(sealed, 'y'.repeat(64), 'w1:OPENAI')).toThrow();
  });

  it('never repeats a ciphertext', () => {
    expect(sealSecret('a', SECRET, 'c')).not.toBe(sealSecret('a', SECRET, 'c'));
  });
});

describe('maskSensitive', () => {
  it.each([
    ['PIX 123.456.789-09 MARIA', 'PIX *** MARIA'],
    ['TED 12.345.678/0001-90', 'TED ***'],
    ['PIX ana@example.com', 'PIX ***'],
    ['AG 1234 CC 0012345-6', 'AG 1234 CC ***'],
    ['UBER *TRIP 12/11', 'UBER *TRIP 12/11'],
    ['IFOOD PARCELA 3/12', 'IFOOD PARCELA 3/12'],
  ])('%s', (input, expected) => {
    expect(maskSensitive(input)).toBe(expected);
  });

  it('masks emails exactly where the email regex matches', () => {
    const reference = (text: string) =>
      text.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '***').replace(/\d(?:[\s./-]?\d){5,}/g, '***');
    // Fragments, not single characters, so most strings hold one or more emails.
    const pieces = [
      'a',
      'b_',
      'x-y',
      '.',
      '+',
      '-',
      '@',
      'u@d_x.com',
      'n.m@x-y.z_w',
      'mail.com',
      ' ',
      'é',
      ':',
    ];
    // mulberry32: integer-safe, unlike a float LCG whose products exceed 2^53.
    let seed = 7;
    const next = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return (value ^ (value >>> 14)) >>> 0;
    };
    let masked = 0;
    for (let round = 0; round < 5000; round += 1) {
      let text = '';
      const length = 1 + (next() % 10);
      for (let index = 0; index < length; index += 1) text += pieces[next() % pieces.length];
      const expected = reference(text);
      if (expected !== text) masked += 1;
      expect(maskSensitive(text), JSON.stringify(text)).toBe(expected);
    }
    expect(masked).toBeGreaterThan(1000);
    expect(maskSensitive('a@b.c@d.e x+y@mail.com.br.')).toBe('***@d.e ***.');
  });

  it('stays linear on adversarial input', () => {
    const inputs = ['+'.repeat(100_000), `${'a'.repeat(100_000)}@`, `x@${'a'.repeat(100_000)}`];
    for (const input of inputs) {
      const started = performance.now();
      expect(maskSensitive(input)).toBe(input);
      expect(performance.now() - started).toBeLessThan(500);
    }
  });
});
