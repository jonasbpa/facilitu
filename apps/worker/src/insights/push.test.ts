import { describe, expect, it, vi } from 'vitest';

import { createExpoPushSender } from './push.js';

const message = (to: string) => ({ to, title: 'Facilitu', body: 'Alerta', url: '/notifications' });

function answering(data: unknown, status = 200) {
  return vi.fn<typeof fetch>(() =>
    Promise.resolve(new Response(JSON.stringify({ data }), { status })),
  );
}

describe('createExpoPushSender', () => {
  it('sends the message on the alerts channel with the screen to open', async () => {
    const fetchImpl = answering([{ status: 'ok' }]);
    await createExpoPushSender(fetchImpl).send([message('ExponentPushToken[a]')]);
    const body = JSON.parse(fetchImpl.mock.calls[0]?.[1]?.body as string) as unknown[];
    expect(body[0]).toMatchObject({
      to: 'ExponentPushToken[a]',
      channelId: 'alerts',
      data: { url: '/notifications' },
    });
  });

  it('reports tokens that no longer reach a device', async () => {
    const fetchImpl = answering([
      { status: 'ok' },
      { status: 'error', details: { error: 'DeviceNotRegistered' } },
      { status: 'error', details: { error: 'MessageRateExceeded' } },
    ]);
    const { invalidTokens } = await createExpoPushSender(fetchImpl).send(
      ['a', 'b', 'c'].map(message),
    );
    expect(invalidTokens).toEqual(['b']);
  });

  it('splits large sends into batches', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(JSON.stringify({ data: [] }))),
    );
    await createExpoPushSender(fetchImpl).send(
      Array.from({ length: 101 }, (_, i) => message(String(i))),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('fails when Expo refuses the request', async () => {
    await expect(createExpoPushSender(answering([], 500)).send([message('a')])).rejects.toThrow(
      'Expo answered 500',
    );
  });
});
