import { createDbClient, ensureSystemCategories, type PrismaClient } from '@facilitu/db';
import { prepareTestDatabase, testDatabaseUrl, truncateAll } from '@facilitu/db/testing';
import type { Mailer, RenderedMail } from '@facilitu/mail';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseEnv } from '../config/env.js';
import type { RealtimePublisher } from '../realtime/realtime.publisher.js';
import { AlertsService } from './alerts.service.js';
import { MonthlyReportService } from './monthly-report.service.js';
import type { PushMessage } from './push.js';

const base = process.env.TEST_DATABASE_URL;
const url = base ? testDatabaseUrl(base, 'worker') : undefined;
const now = new Date('2026-11-20T15:00:00Z');

describe.skipIf(!url)('alerts and monthly reports (PostgreSQL)', () => {
  let db: PrismaClient;
  let alerts: AlertsService;
  let reports: MonthlyReportService;
  const mails: RenderedMail[] = [];
  const events: { event: string; payload: unknown }[] = [];
  const pushes: PushMessage[] = [];
  let workspaceId: string;
  let ana: string;
  let bia: string;

  beforeAll(async () => {
    await prepareTestDatabase(url ?? '');
    db = createDbClient(url ?? '');
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  beforeEach(async () => {
    await truncateAll(db);
    mails.length = 0;
    events.length = 0;
    pushes.length = 0;
    const mailer: Mailer = {
      send: (mail) => {
        mails.push(mail);
        return Promise.resolve(true);
      },
    };
    const realtime = {
      publish: (_: string, event: string, payload: unknown) => {
        events.push({ event, payload });
        return Promise.resolve();
      },
    } as unknown as RealtimePublisher;
    const env = parseEnv({
      REDIS_URL: 'redis://x:1',
      DATABASE_URL: url,
      APP_ORIGIN: 'https://app.example.com',
    });
    alerts = new AlertsService(db, mailer, env, realtime, {
      send: (messages) => {
        pushes.push(...messages);
        return Promise.resolve({ invalidTokens: [] });
      },
    });
    reports = new MonthlyReportService(db, mailer, env);

    const user = (email: string, name: string) =>
      db.user
        .create({ data: { email, name, passwordHash: 'x', emailVerifiedAt: now } })
        .then((row) => row.id);
    ana = await user('ana@example.com', 'Ana');
    bia = await user('bia@example.com', 'Bia');
    workspaceId = (await db.workspace.create({ data: { name: 'Casa' } })).id;
    await db.membership.createMany({
      data: [
        { workspaceId, userId: ana, role: 'OWNER' },
        { workspaceId, userId: bia, role: 'MEMBER' },
      ],
    });
  });

  async function setup() {
    const categories = await ensureSystemCategories(db, workspaceId);
    const account = (name: string, visibility: 'SHARED' | 'PRIVATE') =>
      db.account
        .create({
          data: { workspaceId, ownerId: ana, source: 'MANUAL', type: 'CHECKING', name, visibility },
        })
        .then((row) => row.id);
    const shared = await account('Conta', 'SHARED');
    const secret = await account('Particular', 'PRIVATE');
    const add = (
      accountId: string,
      date: string,
      amountCents: number,
      description: string,
      key?: string,
    ) =>
      db.transaction.create({
        data: {
          workspaceId,
          accountId,
          source: 'MANUAL',
          date: new Date(`${date}T00:00:00Z`),
          amountCents: BigInt(amountCents),
          descriptionRaw: description,
          description,
          merchantKey: description.toLowerCase(),
          categoryId: key ? (categories.get(key) ?? null) : null,
        },
      });
    await db.budget.create({
      data: { workspaceId, categoryId: categories.get('eating_out') ?? '', amountCents: 50_000n },
    });
    await add(shared, '2026-11-05', -60_000, 'Restaurante', 'eating_out');
    await add(shared, '2026-11-10', -12_990, 'Loja', 'shopping');
    await add(shared, '2026-11-10', -12_990, 'Loja', 'shopping');
    await add(secret, '2026-11-12', -4_500, 'Juros do rotativo');
    await add(shared, '2026-10-08', -80_000, 'Mercado', 'groceries');
    await add(shared, '2026-10-05', 900_000, 'Salário', 'salary');
  }

  it('alerts each member with their own view, once, and emails the important ones', async () => {
    await setup();
    expect(await alerts.evaluate(workspaceId, now)).toBeGreaterThan(0);

    const kinds = async (userId: string) =>
      (await db.notification.findMany({ where: { userId } })).map((row) => row.kind).sort();
    expect(await kinds(ana)).toEqual(['BUDGET_EXCEEDED', 'DUPLICATE_CHARGE', 'FEE_CHARGED']);
    // Bia cannot see Ana's private account, so its interest charge is not hers to know.
    expect(await kinds(bia)).toEqual(['BUDGET_EXCEEDED', 'DUPLICATE_CHARGE']);

    expect(mails.map((mail) => mail.to).sort()).toEqual(['ana@example.com', 'bia@example.com']);
    const anaMail = mails.find((mail) => mail.to === 'ana@example.com');
    expect(anaMail?.subject).toBe('Facilitu: 3 alertas novos');
    expect(anaMail?.text).toContain('Juros: Juros do rotativo');
    expect(anaMail?.text).toContain('https://app.example.com/notifications');
    expect(events.filter((event) => event.event === 'notification:new')).toHaveLength(2);

    mails.length = 0;
    expect(await alerts.evaluate(workspaceId, now)).toBe(0);
    expect(mails).toHaveLength(0);
  });

  it('keeps alerts in-app when the member turned emails off', async () => {
    await db.user.update({ where: { id: bia }, data: { notifyByEmail: false } });
    await setup();
    await alerts.evaluate(workspaceId, now);
    expect(mails.map((mail) => mail.to)).toEqual(['ana@example.com']);
  });

  describe('push', () => {
    async function device(userId: string, token: string, revokedAt: Date | null = null) {
      const session = await db.session.create({
        data: {
          userId,
          refreshTokenHash: token,
          expiresAt: new Date('2027-01-01T00:00:00Z'),
          revokedAt,
        },
      });
      await db.pushDevice.create({
        data: { userId, sessionId: session.id, token, platform: 'android' },
      });
    }

    it('sends one message per evaluation, with no amounts or names in it', async () => {
      await device(ana, 'ExponentPushToken[ana]');
      await setup();
      await alerts.evaluate(workspaceId, now);
      expect(pushes).toEqual([
        {
          to: 'ExponentPushToken[ana]',
          title: 'Facilitu',
          body: 'Você tem 3 novos alertas.',
          url: '/notifications',
        },
      ]);

      pushes.length = 0;
      await alerts.evaluate(workspaceId, now);
      expect(pushes).toHaveLength(0);
    });

    it('hands over the encryption keys of a browser', async () => {
      await device(ana, 'https://web.push.apple.com/ana');
      await db.pushDevice.update({
        where: { token: 'https://web.push.apple.com/ana' },
        data: { platform: 'web', webP256dh: 'p256dh', webAuth: 'auth' },
      });
      await setup();
      await alerts.evaluate(workspaceId, now);
      expect(pushes).toMatchObject([
        {
          to: 'https://web.push.apple.com/ana',
          webKeys: { p256dh: 'p256dh', auth: 'auth' },
        },
      ]);
    });

    it('skips members who turned push off and phones that signed out', async () => {
      await device(ana, 'ExponentPushToken[signed-out]', now);
      await device(bia, 'ExponentPushToken[bia]');
      await db.user.update({ where: { id: bia }, data: { notifyByPush: false } });
      await setup();
      await alerts.evaluate(workspaceId, now);
      expect(pushes).toHaveLength(0);
    });

    it('forgets tokens that no longer reach a device, and survives a failed send', async () => {
      await device(ana, 'ExponentPushToken[dead]');
      await setup();
      const env = parseEnv({
        REDIS_URL: 'redis://x:1',
        DATABASE_URL: url,
        APP_ORIGIN: 'https://app.example.com',
      });
      const mailer: Mailer = { send: () => Promise.resolve(true) };
      const realtime = { publish: () => Promise.resolve() } as unknown as RealtimePublisher;
      const dead = new AlertsService(db, mailer, env, realtime, {
        send: (messages) => Promise.resolve({ invalidTokens: messages.map((m) => m.to) }),
      });
      await dead.evaluate(workspaceId, now);
      expect(await db.pushDevice.count()).toBe(0);

      await db.notification.deleteMany();
      await device(ana, 'ExponentPushToken[flaky]');
      const failing = new AlertsService(db, mailer, env, realtime, {
        send: () => Promise.reject(new Error('Expo answered 500')),
      });
      expect(await failing.evaluate(workspaceId, now)).toBeGreaterThan(0);
    });
  });

  it('emails last month’s summary once per member who wants it', async () => {
    await db.user.update({ where: { id: bia }, data: { monthlyReportEmail: false } });
    await setup();
    expect(await reports.sendAll(new Date('2026-11-01T11:00:00Z'))).toBe(1);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.subject).toBe('Facilitu: o resumo de outubro de 2026 da casa Casa');
    expect(mails[0]?.text).toContain('Entradas: R$ 9.000,00');
    expect(mails[0]?.text).toContain('Mercado: R$ 800,00');
    expect(mails[0]?.text).toContain('https://app.example.com/report?month=2026-10');
    expect(await reports.sendAll(new Date('2026-11-01T12:00:00Z'))).toBe(0);
  });

  it('does not repeat an email whose answer was lost when the job runs again', async () => {
    await setup();
    const env = parseEnv({
      REDIS_URL: 'redis://x:1',
      DATABASE_URL: url,
      APP_ORIGIN: 'https://app.example.com',
    });
    const contacted: string[] = [];
    const mailer: Mailer = {
      send: ({ to }, tag) => {
        contacted.push(`${tag} ${to}`);
        return Promise.resolve(false);
      },
    };
    const monthly = new MonthlyReportService(db, mailer, env);
    await monthly.sendAll(new Date('2026-11-01T11:00:00Z'));
    await monthly.sendAll(new Date('2026-11-01T12:00:00Z'));
    const realtime = { publish: () => Promise.resolve() } as unknown as RealtimePublisher;
    const digest = new AlertsService(db, mailer, env, realtime, {
      send: () => Promise.resolve({ invalidTokens: [] }),
    });
    await digest.evaluate(workspaceId, now);
    await digest.evaluate(workspaceId, now);
    expect(contacted.sort()).toEqual([
      'alerts ana@example.com',
      'alerts bia@example.com',
      'monthlyReport ana@example.com',
      'monthlyReport bia@example.com',
    ]);
  });

  it('sends one email when a job runs again before the first run ended', async () => {
    await setup();
    await Promise.all([alerts.evaluate(workspaceId, now), alerts.evaluate(workspaceId, now)]);
    expect(mails.map((mail) => mail.to).sort()).toEqual(['ana@example.com', 'bia@example.com']);
    mails.length = 0;
    const first = new Date('2026-11-01T11:00:00Z');
    await Promise.all([reports.sendAll(first), reports.sendAll(first)]);
    expect(mails.map((mail) => mail.to).sort()).toEqual(['ana@example.com', 'bia@example.com']);
  });
});
