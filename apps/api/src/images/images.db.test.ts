import {
  imagePath,
  invitePreviewSchema,
  meResponseSchema,
  workspaceDetailSchema,
} from '@facilitu/contracts';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createTestApp,
  hasServices,
  type TestApp,
  TestClient,
  tokenFromUrl,
} from '../testing/test-app.js';

const password = 'senha-forte-123';

/** A landscape JPEG that says, through EXIF, it was shot rotated and where. */
async function phonePhoto(): Promise<Uint8Array> {
  const jpeg = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: { r: 30, g: 120, b: 80 } },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .withExif({ IFD0: { Make: 'Phone', Copyright: 'Ana' } })
    .toBuffer();
  return new Uint8Array(jpeg);
}

function form(bytes: Uint8Array | string, name = 'foto.jpg'): FormData {
  const data = new FormData();
  data.set('file', new Blob([bytes]), name);
  return data;
}

describe.skipIf(!hasServices)('photos of people and households', () => {
  let t: TestApp;
  let ana: TestClient;

  async function signup(email: string, extra: object = {}) {
    const c = new TestClient(t.baseUrl);
    await c.post('/api/auth/signup', {
      name: 'Ana',
      email,
      password,
      workspaceName: 'Casa da Ana',
      ...extra,
    });
    return c;
  }

  async function fetchImage(id: string) {
    const response = await fetch(`${t.baseUrl}/api${imagePath(id)}`);
    return { response, bytes: Buffer.from(await response.arrayBuffer()) };
  }

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await t.reset();
    ana = await signup('ana@example.com');
  });

  it('stores the profile photo as an upright WebP without metadata, served publicly', async () => {
    const uploaded = await ana.upload('/api/auth/avatar', form(await phonePhoto()));
    expect(uploaded.status).toBe(200);
    const { avatarId } = meResponseSchema.parse(uploaded.body).user;
    expect(avatarId).toBeTruthy();

    const { response, bytes } = await fetchImage(avatarId ?? '');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/webp');
    expect(response.headers.get('cache-control')).toContain('immutable');
    const metadata = await sharp(bytes).metadata();
    expect(metadata).toMatchObject({ format: 'webp', width: 512, height: 512 });
    expect(metadata.exif).toBeUndefined();
    expect(metadata.orientation).toBeUndefined();
  });

  it('replaces and removes the profile photo, deleting the old file', async () => {
    const first = meResponseSchema.parse(
      (await ana.upload('/api/auth/avatar', form(await phonePhoto()))).body,
    ).user.avatarId;
    const second = meResponseSchema.parse(
      (await ana.upload('/api/auth/avatar', form(await phonePhoto()))).body,
    ).user.avatarId;
    expect(second).not.toBe(first);
    expect((await fetchImage(first ?? '')).response.status).toBe(404);

    const removed = await ana.delete('/api/auth/avatar');
    expect(meResponseSchema.parse(removed.body).user.avatarId).toBeNull();
    expect((await fetchImage(second ?? '')).response.status).toBe(404);
    expect(await t.prisma.image.count()).toBe(0);
  });

  it('refuses files that are not images, and requires the file', async () => {
    const fake = await ana.upload('/api/auth/avatar', form('<svg onload=alert(1)>', 'a.svg'));
    expect(fake.body).toMatchObject({ code: 'IMAGE_UNREADABLE' });
    const missing = await ana.upload('/api/auth/avatar', new FormData());
    expect(missing.body).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect((await new TestClient(t.baseUrl).get('/api/images/not-a-uuid')).status).toBe(400);
  });

  it('lets admins set the household photo and banner, shown in me and the invite preview', async () => {
    const avatar = await ana.upload('/api/workspace/photos/avatar', form(await phonePhoto()));
    const cover = await ana.upload('/api/workspace/photos/cover', form(await phonePhoto()));
    expect(cover.status).toBe(200);
    const detail = workspaceDetailSchema.parse(cover.body);
    expect(detail.avatarId).toBe(workspaceDetailSchema.parse(avatar.body).avatarId);
    const banner = await sharp((await fetchImage(detail.coverId ?? '')).bytes).metadata();
    expect(banner).toMatchObject({ width: 1800, height: 600 });

    const me = meResponseSchema.parse((await ana.get('/api/auth/me')).body);
    expect(me.workspace).toMatchObject({ avatarId: detail.avatarId, coverId: detail.coverId });

    await ana.post('/api/workspace/invites', { email: 'bia@example.com', role: 'MEMBER' });
    const token = tokenFromUrl(t.mails.find((mail) => mail.template === 'invite')?.url ?? '');
    const preview = invitePreviewSchema.parse(
      (await new TestClient(t.baseUrl).get(`/api/invites/${token}`)).body,
    );
    expect(preview).toMatchObject({
      workspaceAvatarId: detail.avatarId,
      workspaceCoverId: detail.coverId,
    });

    // A member cannot change them.
    const bia = await signup('bia@example.com', { inviteToken: token, workspaceName: undefined });
    const denied = await bia.upload('/api/workspace/photos/cover', form(await phonePhoto()));
    expect(denied.status).toBe(403);
    expect((await bia.delete('/api/workspace/photos/cover')).status).toBe(403);

    const cleared = await ana.delete('/api/workspace/photos/cover');
    expect(workspaceDetailSchema.parse(cleared.body).coverId).toBeNull();
    expect((await ana.upload('/api/workspace/photos/other', form('x'))).status).toBe(400);
  });
});
