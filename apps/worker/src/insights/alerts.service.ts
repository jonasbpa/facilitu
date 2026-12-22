import type { NotificationKind } from '@facilitu/contracts';
import {
  loadBudgetStatus,
  loadCardStates,
  loadMovements,
  type PrismaClient,
  withTenant,
} from '@facilitu/db';
import {
  addDays,
  findDuplicateCharges,
  findFees,
  findPriceIncreases,
  addMonths,
  monthOf,
  todayIn,
  toDateOnly,
} from '@facilitu/domain';
import { createI18n, notificationMessage } from '@facilitu/i18n';
import { type Mailer, renderAlertDigest } from '@facilitu/mail';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DB } from '../db/db.module.js';
import { RealtimePublisher } from '../realtime/realtime.publisher.js';
import { MAILER } from './mailer.js';
import { PUSH_SENDER, type PushSender } from './push.js';

/** How far back anomalies are looked for: older ones are history, not news. */
const RECENT_DAYS = 45;
/** Price increases need a few months of charges. */
const PRICE_WINDOW_DAYS = 120;
const BILL_DUE_DAYS = 3;
const CONSENT_DAYS = 30;
/** Duplicates below this are usually two coffees, not a double charge. */
const DUPLICATE_MIN_CENTS = 2_000;

/** Kinds worth an email; the rest stay in-app. Fees only when they are interest or late fees. */
const EMAIL_KINDS = new Set<NotificationKind>([
  'BUDGET_EXCEEDED',
  'DUPLICATE_CHARGE',
  'PRICE_INCREASE',
  'BILL_DUE',
  'CONSENT_EXPIRING',
]);
const EMAIL_FEE_KINDS = new Set(['INTEREST', 'LATE_FEE']);
/** The push alerts of the plan: what an email carries, plus a budget reaching 80%. */
const PUSH_KINDS = new Set<NotificationKind>([...EMAIL_KINDS, 'BUDGET_WARNING']);

export interface Finding {
  kind: NotificationKind;
  dedupeKey: string;
  params: Record<string, string | number | null>;
}

/**
 * Turns a workspace's data into notifications for each member (Phase 7): budgets at 80% and
 * past 100%, duplicate charges, subscription price increases, fees, bills due in three days
 * and bank consents about to expire. Each member is evaluated with their own view, so other
 * members' private accounts never show up in their alerts. A finding becomes one notification
 * (dedupe key), new ones go out over the socket and, when wanted, in one email.
 */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(WORKER_CONFIG) private readonly config: Env,
    private readonly realtime: RealtimePublisher,
    @Inject(PUSH_SENDER) private readonly push: PushSender,
  ) {}

  /** Returns how many notifications were created. */
  async evaluate(workspaceId: string, now = new Date()): Promise<number> {
    const workspace = await this.db.workspace.findUnique({
      where: { id: workspaceId },
      include: { memberships: { include: { user: true } } },
    });
    if (!workspace) return 0;
    let created = 0;
    for (const membership of workspace.memberships) {
      const findings = await this.findingsFor(workspaceId, membership.userId, now);
      created += await this.store(workspace.name, workspaceId, membership.user, findings, now);
    }
    return created;
  }

  async findingsFor(workspaceId: string, userId: string, now = new Date()): Promise<Finding[]> {
    const today = todayIn('America/Sao_Paulo', now);
    const month = monthOf(today);
    const { t } = createI18n({ escapeValue: false });
    const data = await withTenant(
      this.db,
      { workspaceId, userId },
      async (tx) => ({
        budgets: await loadBudgetStatus(tx, workspaceId, month),
        categories: await tx.category.findMany({
          where: { workspaceId },
          select: { id: true, key: true, name: true },
        }),
        movements: await loadMovements(tx, workspaceId, addDays(today, -PRICE_WINDOW_DAYS), today),
        cards: await loadCardStates(tx, workspaceId, today),
        connections: await tx.connection.findMany({
          where: {
            workspaceId,
            status: { not: 'DELETED' },
            consentExpiresAt: {
              gte: now,
              lte: new Date(now.getTime() + CONSENT_DAYS * 86_400_000),
            },
          },
        }),
      }),
      { timeout: 60_000 },
    );
    const categoryName = (id: string) => {
      const category = data.categories.find((candidate) => candidate.id === id);
      if (!category) return '';
      return (
        category.name ?? (category.key ? String(t(`categories:${category.key}` as never)) : '')
      );
    };
    const accountName = new Map(data.movements.map((row) => [row.accountId, row.accountName]));
    const recentFrom = addDays(today, -RECENT_DAYS);
    const recent = data.movements.filter((row) => row.date >= recentFrom);
    const findings: Finding[] = [];

    for (const budget of data.budgets.budgets) {
      if (budget.level === 'ok') continue;
      const over = budget.level === 'over';
      findings.push({
        kind: over ? 'BUDGET_EXCEEDED' : 'BUDGET_WARNING',
        dedupeKey: `budget:${budget.categoryId}:${month}:${over ? '100' : '80'}`,
        params: {
          category: categoryName(budget.categoryId),
          categoryId: budget.categoryId,
          spentCents: budget.spentCents,
          limitCents: budget.amountCents,
          month,
        },
      });
    }
    for (const duplicate of findDuplicateCharges(recent)) {
      if (duplicate.amountCents < DUPLICATE_MIN_CENTS) continue;
      const first = recent.find((row) => row.id === duplicate.ids[0]);
      findings.push({
        kind: 'DUPLICATE_CHARGE',
        dedupeKey: duplicate.key,
        params: {
          description: duplicate.description,
          amountCents: duplicate.amountCents,
          account: first ? (accountName.get(first.accountId) ?? '') : '',
          date: duplicate.date,
        },
      });
    }
    const lastMonth = addMonths(month, -1);
    for (const increase of findPriceIncreases(data.movements)) {
      if (increase.month !== month && increase.month !== lastMonth) continue;
      findings.push({
        kind: 'PRICE_INCREASE',
        dedupeKey: increase.key,
        params: {
          description: increase.description,
          previousCents: increase.previousCents,
          currentCents: increase.currentCents,
        },
      });
    }
    for (const fee of findFees(recent)) {
      findings.push({
        kind: 'FEE_CHARGED',
        dedupeKey: fee.key,
        params: {
          feeKind: fee.kind,
          description: fee.description,
          amountCents: fee.amountCents,
          date: fee.date,
        },
      });
    }
    const dueBy = addDays(today, BILL_DUE_DAYS);
    for (const state of data.cards.states) {
      const card = data.cards.accounts.find((account) => account.id === state.accountId);
      for (const bill of state.bills) {
        const owed = bill.totalCents - bill.paidCents;
        if (bill.status !== 'CLOSED' || bill.dueDate < today || bill.dueDate > dueBy || owed <= 0) {
          continue;
        }
        findings.push({
          kind: 'BILL_DUE',
          dedupeKey: `bill:${state.accountId}:${bill.month}`,
          params: { account: card?.name ?? '', amountCents: owed, dueDate: bill.dueDate },
        });
      }
    }
    for (const connection of data.connections) {
      if (!connection.consentExpiresAt) continue;
      const expires = toDateOnly(connection.consentExpiresAt);
      findings.push({
        kind: 'CONSENT_EXPIRING',
        dedupeKey: `consent:${connection.id}:${expires}`,
        params: { institution: connection.institutionName ?? '', expiresDate: expires },
      });
    }
    return findings;
  }

  private async store(
    workspaceName: string,
    workspaceId: string,
    user: {
      id: string;
      name: string;
      email: string;
      notifyByEmail: boolean;
      notifyByPush: boolean;
      emailVerifiedAt: Date | null;
    },
    findings: readonly Finding[],
    now: Date,
  ): Promise<number> {
    if (findings.length === 0) return 0;
    const keys = findings.map((finding) => finding.dedupeKey);
    const fresh = await withTenant(this.db, { workspaceId, userId: null }, async (tx) => {
      const existing = new Set(
        (
          await tx.notification.findMany({
            where: { workspaceId, userId: user.id, dedupeKey: { in: keys } },
            select: { dedupeKey: true },
          })
        ).map((row) => row.dedupeKey),
      );
      const toCreate = findings.filter((finding) => !existing.has(finding.dedupeKey));
      if (toCreate.length === 0) return [];
      const created = await tx.notification.createManyAndReturn({
        data: toCreate.map((finding) => ({
          workspaceId,
          userId: user.id,
          kind: finding.kind,
          dedupeKey: finding.dedupeKey,
          params: finding.params,
        })),
        skipDuplicates: true,
        select: { dedupeKey: true },
      });
      // A second run of the same job may have stored some meanwhile, and it sends those.
      const stored = new Set(created.map((row) => row.dedupeKey));
      return toCreate.filter((finding) => stored.has(finding.dedupeKey));
    });
    if (fresh.length === 0) return 0;
    await this.realtime.publish(workspaceId, 'notification:new', { userId: user.id });

    const emailable = fresh.filter(
      (finding) =>
        EMAIL_KINDS.has(finding.kind) ||
        (finding.kind === 'FEE_CHARGED' && EMAIL_FEE_KINDS.has(String(finding.params.feeKind))),
    );
    if (emailable.length > 0 && user.notifyByEmail && user.emailVerifiedAt) {
      const { t } = createI18n({ escapeValue: false });
      const sent = await this.mailer.send(
        renderAlertDigest({
          to: user.email,
          name: user.name,
          workspace: workspaceName,
          lines: emailable.map((finding) => notificationMessage(t, finding.kind, finding.params)),
          url: `${this.config.APP_ORIGIN}/notifications`,
        }),
        'alerts',
      );
      if (sent) {
        await withTenant(this.db, { workspaceId, userId: null }, (tx) =>
          tx.notification.updateMany({
            where: {
              workspaceId,
              userId: user.id,
              dedupeKey: { in: emailable.map((finding) => finding.dedupeKey) },
            },
            data: { emailedAt: now },
          }),
        );
      }
    }
    await this.sendPush(user, fresh, now);
    this.logger.log(`Created ${String(fresh.length)} notifications in a workspace`);
    return fresh.length;
  }

  /**
   * One message per evaluation, however many alerts it found. The text goes through Expo and the
   * phone's lock screen, so it never carries amounts, names or merchants (ADR 0014). A failed
   * send only costs the push: the alert is already stored and shown in the app.
   */
  private async sendPush(
    user: { id: string; notifyByPush: boolean },
    fresh: readonly Finding[],
    now: Date,
  ): Promise<void> {
    if (!user.notifyByPush) return;
    const worth = fresh.filter(
      (finding) =>
        PUSH_KINDS.has(finding.kind) ||
        (finding.kind === 'FEE_CHARGED' && EMAIL_FEE_KINDS.has(String(finding.params.feeKind))),
    );
    const [first] = worth;
    if (!first) return;
    const devices = await this.db.pushDevice.findMany({
      where: {
        userId: user.id,
        session: { revokedAt: null, expiresAt: { gt: now } },
      },
      select: { token: true, webP256dh: true, webAuth: true },
    });
    if (devices.length === 0) return;
    const { t } = createI18n({ escapeValue: false });
    const translate = t as unknown as (key: string, options?: { count: number }) => string;
    const body =
      worth.length === 1
        ? translate(`notifications.push.${first.kind}`)
        : translate('notifications.push.many', { count: worth.length });
    try {
      const { invalidTokens } = await this.push.send(
        devices.map(({ token, webP256dh, webAuth }) => ({
          to: token,
          title: translate('notifications.push.title'),
          body,
          url: '/notifications',
          ...(webP256dh && webAuth ? { webKeys: { p256dh: webP256dh, auth: webAuth } } : {}),
        })),
      );
      if (invalidTokens.length > 0) {
        await this.db.pushDevice.deleteMany({ where: { token: { in: invalidTokens } } });
      }
    } catch (error) {
      this.logger.warn(`Push not sent: ${error instanceof Error ? error.message : 'unknown'}`);
    }
  }

  /** Every workspace, for the daily evaluation. */
  async workspaceIds(): Promise<string[]> {
    const rows = await this.db.workspace.findMany({ select: { id: true } });
    return rows.map((row) => row.id);
  }
}
