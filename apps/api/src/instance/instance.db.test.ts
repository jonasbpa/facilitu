import { authResponseSchema, instanceStatusSchema } from '@facilitu/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { WEBHOOK_SECRET_HEADER } from '../finance/webhooks.controller.js';
import { createTestApp, hasServices, type TestApp, TestClient } from '../testing/test-app.js';

describe.skipIf(!hasServices)('instance administration', () => {
  let test: TestApp;
  const client = () => new TestClient(test.baseUrl);

  beforeAll(async () => {
    test = await createTestApp({
      INSTANCE_CONFIG_KEY: 'fixture-encryption-key'.padEnd(48, 'x'),
      VAPID_PUBLIC_KEY: 'fixture-public-key',
    });
  });

  beforeEach(async () => test.reset());
  afterAll(async () => test.close());

  async function signUp(session: TestClient, email: string) {
    return authResponseSchema.parse(
      (
        await session.signup({
          name: 'Example',
          email,
          password: 'example-password-456',
          workspaceName: 'Example',
        })
      ).body,
    );
  }

  it('checks instance authorization independently of household ownership', async () => {
    const owner = client();
    const otherHousehold = client();
    expect((await signUp(owner, 'first@example.test')).instanceOwner).toBe(true);
    const later = await signUp(otherHousehold, 'second@example.test');
    expect(later.workspace?.role).toBe('OWNER');
    expect(later.instanceOwner).toBe(false);
    expect((await client().get('/api/instance')).status).toBe(401);
    for (const path of ['/api/instance', '/api/instance/events']) {
      expect((await otherHousehold.get(path)).status).toBe(403);
    }
    expect(
      (await otherHousehold.request('PUT', '/api/instance/settings', { pluggy: null })).status,
    ).toBe(403);
    expect((await otherHousehold.request('POST', '/api/instance/update')).status).toBe(403);
    expect((await owner.get('/api/instance')).status).toBe(200);
  });

  it('stores sealed settings and reports neither credential values nor ciphertext', async () => {
    const owner = client();
    await signUp(owner, 'first@example.test');
    const pluggy = {
      clientId: 'fixture-client',
      clientSecret: 'fixture-credential',
      webhookSecret: 'fixture-webhook',
    };
    expect((await owner.request('PUT', '/api/instance/settings', { pluggy })).status).toBe(204);
    const settings = await test.prisma.instanceSettings.findUniqueOrThrow({ where: { id: 1 } });
    expect(settings.pluggy).toMatch(/^v1\./);
    const status = await owner.get('/api/instance');
    expect(instanceStatusSchema.parse(status.body)).toMatchObject({
      pluggy: 'saved',
      webhookConfigured: true,
      schedule: null,
    });
    const history = await owner.get('/api/instance/events?type=admin');
    expect(history.status).toBe(200);
    expect(history.text).toContain('settings_saved');
    for (const value of Object.values(pluggy)) {
      expect(settings.pluggy).not.toContain(value);
      expect(status.text).not.toContain(value);
      expect(history.text).not.toContain(value);
    }
    expect((await owner.request('POST', '/api/instance/update')).body).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });

  it('uses saved Pluggy credentials for webhooks at once and records refusals sparingly', async () => {
    const owner = client();
    await signUp(owner, 'first@example.test');
    const event = { event: 'item/updated', eventId: 'fixture-event', clientId: 'fixture-client' };
    const deliver = (secret: string, clientId = 'fixture-client') =>
      client().post(
        '/api/webhooks/pluggy',
        { ...event, clientId },
        { [WEBHOOK_SECRET_HEADER]: secret },
      );
    expect((await deliver('webhook-secret')).status).toBe(200);
    const pluggy = {
      clientId: 'fixture-client',
      clientSecret: 'fixture-credential',
      webhookSecret: 'fixture-webhook',
    };
    await owner.request('PUT', '/api/instance/settings', { pluggy });
    expect((await deliver('webhook-secret')).status).toBe(401);
    expect((await deliver('fixture-webhook', 'another-client')).status).toBe(401);
    expect((await deliver('fixture-webhook')).status).toBe(200);
    expect(
      await test.prisma.instanceEvent.count({
        where: { code: 'pluggy_rejected', result: 'failed' },
      }),
    ).toBe(1);
    await owner.request('PUT', '/api/instance/settings', { pluggy: null });
    expect((await deliver('webhook-secret')).status).toBe(200);
  });

  it('refuses to save credentials the server cannot seal, and never falls back from unreadable ones', async () => {
    const owner = client();
    await signUp(owner, 'first@example.test');
    await test.prisma.instanceSettings.update({ where: { id: 1 }, data: { pluggy: 'v1.broken' } });
    expect(instanceStatusSchema.parse((await owner.get('/api/instance')).body).pluggy).toBe(
      'unreadable',
    );
    expect((await owner.request('POST', '/api/instance/pluggy/test')).status).toBe(400);
  });

  it('keeps update controls during a long step and drops them without a host agent', async () => {
    const owner = client();
    await signUp(owner, 'first@example.test');
    const updaterStatus = {
      phase: 'pull',
      result: 'started',
      version: '1.0.0',
      timezone: 'America/Sao_Paulo',
      nextRun: null,
      lastBackup: null,
      diskFreeBytes: 1,
      recovery: [],
    };
    const seen = (minutes: number, result: string) =>
      test.prisma.instanceSettings.update({
        where: { id: 1 },
        data: {
          updaterSeenAt: new Date(Date.now() - minutes * 60_000),
          updaterStatus: { ...updaterStatus, result },
        },
      });
    const schedule = async () =>
      instanceStatusSchema.parse((await owner.get('/api/instance')).body).schedule;
    const change = () =>
      owner.request('PUT', '/api/instance/schedule', { autoUpdate: true, time: '04:00' });
    await seen(10, 'started');
    expect(await schedule()).not.toBeNull();
    expect((await change()).status).toBe(204);
    await seen(10, 'succeeded');
    expect(await schedule()).toBeNull();
    await seen(61, 'started');
    expect(await schedule()).toBeNull();
    expect((await change()).body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it('sends a test notification only to a browser of the current session', async () => {
    const owner = client();
    const stranger = client();
    await signUp(owner, 'first@example.test');
    await signUp(stranger, 'second@example.test');
    const endpoint = 'https://fcm.googleapis.com/fcm/send/fixture';
    const point = Buffer.alloc(65, 1);
    point[0] = 4;
    const keys = {
      p256dh: point.toString('base64url'),
      auth: Buffer.alloc(16, 1).toString('base64url'),
    };
    expect(
      (await owner.post('/api/auth/push-devices/web', { endpoint, keys })).status,
    ).toBeLessThan(300);
    const status = (who: TestClient) => who.post('/api/auth/push-devices/web/status', { endpoint });
    expect((await status(owner)).body).toEqual({ active: true });
    expect((await status(stranger)).body).toEqual({ active: false });
    const send = (who: TestClient) => who.post('/api/auth/push-devices/web/test', { endpoint });
    expect((await send(stranger)).body).toEqual({ accepted: false });
    expect(test.jobs.filter((job) => job.name === 'testWebPush')).toHaveLength(0);
    expect((await send(owner)).body).toEqual({ accepted: true });
    expect(test.jobs.filter((job) => job.name === 'testWebPush')).toHaveLength(1);
  });

  it('accepts bounded scheduling and update requests with a current updater heartbeat', async () => {
    const owner = client();
    await signUp(owner, 'first@example.test');
    await test.prisma.instanceSettings.update({
      where: { id: 1 },
      data: { updaterSeenAt: new Date() },
    });
    expect(
      (await owner.request('PUT', '/api/instance/schedule', { autoUpdate: true, time: '24:00' }))
        .status,
    ).toBe(400);
    expect(
      (await owner.request('PUT', '/api/instance/schedule', { autoUpdate: false, time: '02:30' }))
        .status,
    ).toBe(204);
    const updates = await Promise.all(
      Array.from({ length: 8 }, () => owner.request('POST', '/api/instance/update')),
    );
    expect(updates.map((update) => update.status)).toEqual(Array(8).fill(204));
    expect((await owner.request('POST', '/api/instance/update')).status).toBe(204);
    expect(await test.prisma.instanceEvent.count({ where: { code: 'update_request' } })).toBe(1);
    expect(instanceStatusSchema.parse((await owner.get('/api/instance')).body)).toMatchObject({
      schedule: { autoUpdate: false, time: '02:30' },
      updateRequested: true,
    });
  });
});
