import type { AiStreamEvent } from '@facilitu/contracts';
import { describe, expect, it } from 'vitest';

import { ApiError, createApiClient } from './index.js';

const message = {
  id: '01890a5d-ac96-774b-bcce-b302099a8057',
  role: 'ASSISTANT',
  content: 'Olá',
  errorCode: null,
  createdAt: '2026-11-06T12:00:00.000Z',
} as const;

const data = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

/** A response whose body arrives in these exact pieces, split wherever the test wants. */
function streamed(chunks: readonly string[], status = 200): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

async function collect(response: Response) {
  const client = createApiClient({ fetch: () => Promise.resolve(response) });
  const events: AiStreamEvent[] = [];
  await client.sendAiMessage({ content: 'Oi' }, (event) => events.push(event));
  return events;
}

describe('sendAiMessage', () => {
  it('reads events, even split across chunks, and skips heartbeats', async () => {
    const full =
      data({ type: 'text', delta: 'Ol' }) + ': ping\n\n' + data({ type: 'text', delta: 'á' });
    const events = await collect(
      streamed([full.slice(0, 10), full.slice(10), data({ type: 'done', message })]),
    );
    expect(events).toEqual([
      { type: 'text', delta: 'Ol' },
      { type: 'text', delta: 'á' },
      // An answer from a server without proposals reads as one with none.
      { type: 'done', message: { ...message, actions: [] } },
    ]);
  });

  it('skips event types it does not know, so a newer server does not break it', async () => {
    const events = await collect(
      streamed([data({ type: 'something_new', x: 1 }), data({ type: 'done', message })]),
    );
    expect(events.map((event) => event.type)).toEqual(['done']);
  });

  it('rejects with the code of a refusal before the stream', async () => {
    const response = new Response(JSON.stringify({ statusCode: 409, code: 'AI_NOT_CONFIGURED' }), {
      status: 409,
      headers: { 'content-type': 'application/json' },
    });
    await expect(collect(response)).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED' });
  });

  it('rejects with the code of an error inside the stream', async () => {
    await expect(
      collect(streamed([data({ type: 'error', code: 'INTERNAL_ERROR' })])),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('treats a stream that ends without an answer as a lost connection', async () => {
    const error = await collect(streamed([data({ type: 'text', delta: 'Ol' })])).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('NETWORK_ERROR');
  });

  it('refreshes an expired session and asks again', async () => {
    const responses = [
      new Response(JSON.stringify({ statusCode: 401, code: 'UNAUTHORIZED' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
      new Response('{}', { status: 200 }),
      streamed([data({ type: 'done', message })]),
    ];
    const paths: string[] = [];
    const client = createApiClient({
      fetch: (input) => {
        paths.push(input instanceof Request ? input.url : String(input));
        const next = responses.shift();
        return next ? Promise.resolve(next) : Promise.reject(new Error('Unexpected request'));
      },
    });
    const events: AiStreamEvent[] = [];
    await client.sendAiMessage({ content: 'Oi' }, (event) => events.push(event));
    expect(paths).toEqual([
      '/api/assistant/messages',
      '/api/auth/refresh',
      '/api/assistant/messages',
    ]);
    expect(events).toEqual([{ type: 'done', message: { ...message, actions: [] } }]);
  });
});
