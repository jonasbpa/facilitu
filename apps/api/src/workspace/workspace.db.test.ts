import {
  createInviteResponseSchema,
  meResponseSchema,
  workspaceDetailSchema,
} from '@facilitoo/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createTestApp,
  hasServices,
  type TestApp,
  TestClient,
  tokenFromUrl,
} from '../testing/test-app.js';

const password = 'senha-forte-123';

describe.skipIf(!hasServices)('workspace, members and invites', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ SIGNUP_MODE: 'invite' });
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await t.reset();
  });

  async function owner() {
    const c = new TestClient(t.baseUrl);
    await c.post('/api/auth/signup', {
      name: 'Ana',
      email: 'ana@example.com',
      password,
      workspaceName: 'Casa',
    });
    return c;
  }

  /** Invites `email` with `role` and signs them up through the link. */
  async function join(inviter: TestClient, email: string, role: string) {
    const created = await inviter.post('/api/workspace/invites', { email, role });
    expect(created.status).toBe(201);
    const { url } = createInviteResponseSchema.parse(created.body);
    const c = new TestClient(t.baseUrl);
    const signup = await c.post('/api/auth/signup', {
      name: email.split('@')[0],
      email,
      password,
      inviteToken: tokenFromUrl(url),
    });
    expect(signup.status).toBe(201);
    return c;
  }

  it('invites by email and link; the invitee joins with the invited role', async () => {
    const ana = await owner();
    const created = await ana.post('/api/workspace/invites', {
      email: 'Bia@Example.com',
      role: 'MEMBER',
    });
    const { url, invite } = createInviteResponseSchema.parse(created.body);
    expect(url).toMatch(/^http:\/\/localhost:5173\/invite\//);
    expect(invite.email).toBe('bia@example.com');
    expect(t.mails.at(-1)).toMatchObject({ template: 'invite', to: 'bia@example.com', url });

    const token = tokenFromUrl(url);
    const preview = await new TestClient(t.baseUrl).get(`/api/invites/${token}`);
    expect(preview.body).toMatchObject({
      workspaceName: 'Casa',
      invitedByName: 'Ana',
      status: 'PENDING',
    });

    const wrongEmail = await new TestClient(t.baseUrl).post('/api/auth/signup', {
      name: 'Caio',
      email: 'caio@example.com',
      password,
      inviteToken: token,
    });
    expect(wrongEmail.body).toMatchObject({ code: 'INVITE_EMAIL_MISMATCH' });

    const bia = new TestClient(t.baseUrl);
    const signup = await bia.post('/api/auth/signup', {
      name: 'Bia',
      email: 'bia@example.com',
      password,
      inviteToken: token,
    });
    const me = meResponseSchema.parse(signup.body);
    expect(me.workspace).toMatchObject({ name: 'Casa', role: 'MEMBER' });
    expect(me.user.emailVerified).toBe(true);

    const detail = workspaceDetailSchema.parse((await ana.get('/api/workspace')).body);
    expect(detail.members.map((member) => member.role)).toEqual(['OWNER', 'MEMBER']);
    expect(detail.invites).toEqual([]);
    expect((await new TestClient(t.baseUrl).get(`/api/invites/${token}`)).body).toMatchObject({
      status: 'ACCEPTED',
    });
  });

  it('lets an existing user accept an invite and switch households', async () => {
    const ana = await owner();
    const caio = await join(ana, 'caio@example.com', 'VIEWER');

    // Caio opens a second household of his own and moves the session there.
    const created = await caio.post('/api/workspaces', { name: 'Apartamento' });
    expect(created.status).toBe(201);
    const workspaceId = (created.body as { id: string }).id;
    const switched = await caio.post('/api/auth/workspace', { workspaceId });
    const me = meResponseSchema.parse(switched.body);
    expect(me.workspace).toMatchObject({ name: 'Apartamento', role: 'OWNER' });
    expect(me.workspaces).toHaveLength(2);

    // Then Caio invites Ana, who accepts while signed in and lands in the new household.
    const invite = createInviteResponseSchema.parse(
      (await caio.post('/api/workspace/invites', { email: 'ana@example.com', role: 'MEMBER' }))
        .body,
    );
    const accepted = await ana.post(`/api/invites/${tokenFromUrl(invite.url)}/accept`);
    expect(meResponseSchema.parse(accepted.body).workspace).toMatchObject({
      name: 'Apartamento',
      role: 'MEMBER',
    });

    // Inviting someone who is already a member is refused.
    const again = await ana.post('/api/workspace/invites', {
      email: 'caio@example.com',
      role: 'MEMBER',
    });
    expect(again.status).toBe(403);
  });

  it('enforces roles: viewers read, admins manage, only owners touch owners', async () => {
    const ana = await owner();
    const bia = await join(ana, 'bia@example.com', 'ADMIN');
    const caio = await join(ana, 'caio@example.com', 'VIEWER');
    const detail = workspaceDetailSchema.parse((await ana.get('/api/workspace')).body);
    const id = (email: string) => detail.members.find((m) => m.email === email)?.userId ?? '';

    expect((await caio.get('/api/workspace')).status).toBe(200);
    expect(
      (await caio.post('/api/workspace/invites', { email: 'x@example.com', role: 'VIEWER' }))
        .status,
    ).toBe(403);
    expect((await caio.patch('/api/workspace', { name: 'Minha' })).status).toBe(403);

    // Admin can promote a viewer to member, but not grant or touch OWNER.
    expect(
      (await bia.patch(`/api/workspace/members/${id('caio@example.com')}`, { role: 'MEMBER' }))
        .status,
    ).toBe(204);
    expect(
      (await bia.patch(`/api/workspace/members/${id('caio@example.com')}`, { role: 'OWNER' }))
        .status,
    ).toBe(403);
    expect((await bia.delete(`/api/workspace/members/${id('ana@example.com')}`)).status).toBe(403);
    expect(
      (await bia.post('/api/workspace/invites', { email: 'x@example.com', role: 'OWNER' })).status,
    ).toBe(403);

    // The last owner can neither be demoted nor leave.
    expect(
      (await ana.patch(`/api/workspace/members/${id('ana@example.com')}`, { role: 'ADMIN' })).body,
    ).toMatchObject({ code: 'LAST_OWNER' });
    expect(
      (await ana.delete(`/api/workspace/members/${id('ana@example.com')}`)).body,
    ).toMatchObject({ code: 'LAST_OWNER' });

    // A member can leave on their own.
    expect((await caio.delete(`/api/workspace/members/${id('caio@example.com')}`)).status).toBe(
      204,
    );
  });

  it('revokes pending invites', async () => {
    const ana = await owner();
    const created = createInviteResponseSchema.parse(
      (await ana.post('/api/workspace/invites', { email: 'bia@example.com', role: 'MEMBER' })).body,
    );
    expect((await ana.delete(`/api/workspace/invites/${created.invite.id}`)).status).toBe(204);
    const signup = await new TestClient(t.baseUrl).post('/api/auth/signup', {
      name: 'Bia',
      email: 'bia@example.com',
      password,
      inviteToken: tokenFromUrl(created.url),
    });
    expect(signup.body).toMatchObject({ code: 'INVALID_TOKEN' });
  });
});
