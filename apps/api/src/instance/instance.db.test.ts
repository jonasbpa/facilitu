import { authResponseSchema, instanceStatusSchema } from '@facilitu/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, hasServices, type TestApp, TestClient } from '../testing/test-app.js';

describe.skipIf(!hasServices)('instance administration', () => {
  let test: TestApp;
  const client = () => new TestClient(test.baseUrl);

  beforeAll(async () => {
    test = await createTestApp({ INSTANCE_CONFIG_KEY: 'fixture-encryption-key'.padEnd(48, 'x') });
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
    expect((await owner.request('POST', '/api/instance/update')).status).toBe(403);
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
    expect((await owner.request('POST', '/api/instance/update')).status).toBe(204);
    expect((await owner.request('POST', '/api/instance/update')).status).toBe(403);
    expect(instanceStatusSchema.parse((await owner.get('/api/instance')).body)).toMatchObject({
      schedule: { autoUpdate: false, time: '02:30' },
      updateRequested: true,
    });
  });
});
