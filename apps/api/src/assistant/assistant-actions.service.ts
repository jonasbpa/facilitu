import {
  AI_ACTION_SHOWN_TRANSACTIONS,
  type AiAction,
  type AiActionField,
  type AiActionKind,
  type AiActionValue,
  aiActionFieldSchema,
  aiActionValueSchema,
  type ConfirmAiActionRequest,
  createGoalRequestSchema,
  createRecurringEntryRequestSchema,
  type RecurringEntry,
  serverErrorCodeSchema,
  updateGoalRequestSchema,
  updateRecurringEntryRequestSchema,
} from '@facilitu/contracts';
import { centsFromDb, type Prisma, type Tx } from '@facilitu/db';
import { toDateOnly } from '@facilitu/domain';
import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { AuthContext } from '../auth/auth.context.js';
import { RateLimiterService } from '../auth/rate-limiter.service.js';
import { ApiException } from '../errors/api.exception.js';
import { CategoriesService } from '../finance/categories.service.js';
import { scopeOf } from '../finance/serializers.js';
import { type CategoryChange, TransactionsService } from '../finance/transactions.service.js';
import { PlanningService } from '../planning/planning.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** A proposal nobody decides on stops being confirmable after this long. */
const PROPOSAL_TTL_MS = 24 * 3_600_000;
/** An applied change can be undone for this long, while its target is as it was left. */
const UNDO_WINDOW_MS = 7 * 24 * 3_600_000;
/** Proposals still waiting for a decision in one conversation. */
export const MAX_OPEN_PER_CONVERSATION = 10;
/** Confirmations, discards and undos per member per hour. */
const DECISIONS_PER_HOUR = 60;

type ActionRow = Prisma.AssistantActionGetPayload<object>;

/** What the chat card shows, before the row exists. */
export type Preview = Pick<
  AiAction,
  | 'subject'
  | 'fields'
  | 'transactions'
  | 'transactionCount'
  | 'siblingCount'
  | 'matchCount'
  | 'asks'
>;

export interface Draft {
  kind: AiActionKind;
  payload: unknown;
  before: unknown;
  preview: Preview;
}

// --- Stored shapes ------------------------------------------------------------------------------

const idPayload = z.object({ id: z.uuid() });
const goalSnapshot = z.object({
  name: z.string(),
  kind: z.enum(['SAVINGS', 'EMERGENCY_FUND']),
  targetCents: z.number().int(),
  targetDate: z.string().nullable(),
  accountId: z.uuid().nullable(),
  savedCents: z.number().int(),
  archived: z.boolean(),
});
type GoalSnapshot = z.infer<typeof goalSnapshot>;
const recurringSnapshot = z.object({
  name: z.string(),
  amountCents: z.number().int(),
  dayOfMonth: z.number().int(),
  categoryId: z.uuid().nullable(),
  accountId: z.uuid().nullable(),
  startMonth: z.string().nullable(),
  endMonth: z.string().nullable(),
});
type RecurringSnapshot = z.infer<typeof recurringSnapshot>;

const payloads = {
  RECURRING_CREATE: createRecurringEntryRequestSchema,
  RECURRING_UPDATE: idPayload.extend({ patch: updateRecurringEntryRequestSchema }),
  RECURRING_REMOVE: idPayload,
  GOAL_CREATE: createGoalRequestSchema,
  GOAL_UPDATE: idPayload.extend({ patch: updateGoalRequestSchema }),
  GOAL_ARCHIVE: idPayload,
  GOAL_REMOVE: idPayload,
  BUDGET_SET: z.object({ categoryId: z.uuid(), amountCents: z.number().int().positive() }),
  BUDGET_REMOVE: z.object({ categoryId: z.uuid() }),
  TRANSACTION_CATEGORY: z.object({ ids: z.array(z.uuid()).min(1), categoryId: z.uuid() }),
  CATEGORY_RULE_CREATE: z.object({
    categoryId: z.uuid(),
    matchText: z.string().min(1),
    accountId: z.uuid().nullable(),
  }),
} satisfies Record<AiActionKind, z.ZodType>;

const budgetBefore = z.object({ amountCents: z.number().int().nullable() });
const categoryBefore = z.object({ categories: z.record(z.string(), z.uuid().nullable()) });
const categoryUndo = z.object({
  categoryId: z.uuid(),
  rows: z.array(
    z.object({
      id: z.uuid(),
      categoryId: z.uuid().nullable(),
      categorySource: z.enum(['USER', 'RULE', 'MEMORY', 'PROVIDER', 'LLM']).nullable(),
      llmCategorizedAt: z.string().nullable(),
    }),
  ),
  memory: z.array(z.object({ merchantKey: z.string(), categoryId: z.uuid().nullable() })),
});
const ruleUndo = z.object({
  ruleId: z.uuid(),
  changed: z.array(
    z.object({
      id: z.uuid(),
      categoryId: z.uuid().nullable(),
      categorySource: z.enum(['USER', 'RULE', 'MEMORY', 'PROVIDER', 'LLM']).nullable(),
    }),
  ),
});
const createdUndo = z.object({ id: z.uuid() });

const previewSchema = z.object({
  subject: aiActionValueSchema.nullable(),
  fields: z.array(aiActionFieldSchema),
  transactions: z.array(
    z.object({ date: z.string(), description: z.string(), amountCents: z.number().int() }),
  ),
  transactionCount: z.number().int(),
  siblingCount: z.number().int(),
  matchCount: z.number().int().nullable(),
  asks: z.object({ rememberMerchant: z.boolean(), applyToExisting: z.boolean() }),
});

// --- Snapshots ----------------------------------------------------------------------------------

export function goalSnapshotOf(row: Prisma.GoalGetPayload<object>): GoalSnapshot {
  return {
    name: row.name,
    kind: row.kind,
    targetCents: centsFromDb(row.targetCents),
    targetDate: row.targetDate ? toDateOnly(row.targetDate) : null,
    accountId: row.accountId,
    savedCents: centsFromDb(row.savedCents),
    archived: row.archivedAt !== null,
  };
}

export function recurringSnapshotOf(
  row: Prisma.RecurringEntryGetPayload<object> | RecurringEntry,
): RecurringSnapshot {
  return {
    name: row.name,
    amountCents:
      typeof row.amountCents === 'bigint' ? centsFromDb(row.amountCents) : row.amountCents,
    dayOfMonth: row.dayOfMonth,
    categoryId: row.categoryId,
    accountId: row.accountId,
    startMonth: row.startMonth,
    endMonth: row.endMonth,
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Changes the assistant proposed (ADR 0013 follow-up): the model only ever creates a row here,
 * and the member who asked applies it with a click. Applying, discarding and undoing run as that
 * member through the same services as the screens, so RLS and every validation apply. The rows
 * are also the record of what the assistant changed; logs carry only kinds, statuses and ids.
 */
@Injectable()
export class AssistantActionsService {
  private readonly logger = new Logger(AssistantActionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly planning: PlanningService,
    private readonly transactions: TransactionsService,
    private readonly categories: CategoriesService,
    private readonly rateLimiter: RateLimiterService,
  ) {}

  // --- Proposals ----------------------------------------------------------------------------

  /** Stores a proposal for the member who asked. Nothing else is written. */
  async propose(auth: AuthContext, conversationId: string, draft: Draft): Promise<string> {
    const scope = scopeOf(auth);
    const parsed = payloads[draft.kind].parse(draft.payload);
    return this.prisma.tenant(scope, async (tx) => {
      const open = await tx.assistantAction.count({
        where: {
          workspaceId: scope.workspaceId,
          userId: auth.userId,
          conversationId,
          status: 'PROPOSED',
          expiresAt: { gt: new Date() },
        },
      });
      if (open >= MAX_OPEN_PER_CONVERSATION) throw new ApiException('ASSISTANT_ACTION_LIMIT');
      const row = await tx.assistantAction.create({
        data: {
          workspaceId: scope.workspaceId,
          userId: auth.userId,
          conversationId,
          kind: draft.kind,
          payload: parsed,
          ...(draft.before === undefined ? {} : { before: draft.before as Prisma.InputJsonValue }),
          preview: draft.preview,
          expiresAt: new Date(Date.now() + PROPOSAL_TTL_MS),
        },
      });
      this.logger.log(`Assistant proposed ${draft.kind} (${row.id})`);
      return row.id;
    });
  }

  /** Ties the proposals of one answer to the stored answer. */
  async attach(auth: AuthContext, ids: readonly string[], messageId: string): Promise<void> {
    if (ids.length === 0) return;
    const scope = scopeOf(auth);
    await this.prisma.tenant(scope, (tx) =>
      tx.assistantAction.updateMany({
        where: { workspaceId: scope.workspaceId, userId: auth.userId, id: { in: [...ids] } },
        data: { messageId },
      }),
    );
  }

  /** The answer was abandoned: its proposals go with it, as nothing half-written is kept. */
  async drop(auth: AuthContext, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const scope = scopeOf(auth);
    await this.prisma.tenant(scope, (tx) =>
      tx.assistantAction.deleteMany({
        where: {
          workspaceId: scope.workspaceId,
          userId: auth.userId,
          id: { in: [...ids] },
          status: 'PROPOSED',
        },
      }),
    );
  }

  toAction(row: ActionRow, now = new Date()): AiAction {
    const preview = previewSchema.parse(row.preview);
    const expired = row.status === 'PROPOSED' && row.expiresAt <= now;
    const undoUntil =
      row.status === 'APPLIED' && row.decidedAt && !row.undoneAt
        ? new Date(row.decidedAt.getTime() + UNDO_WINDOW_MS)
        : null;
    const code = serverErrorCodeSchema.safeParse(row.errorCode);
    return {
      id: row.id,
      kind: row.kind,
      status: expired ? 'EXPIRED' : row.status,
      errorCode: code.success ? code.data : null,
      ...preview,
      expiresAt: row.expiresAt.toISOString(),
      undoUntil: undoUntil && undoUntil > now ? undoUntil.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  // --- Decisions ----------------------------------------------------------------------------

  async confirm(auth: AuthContext, id: string, options: ConfirmAiActionRequest): Promise<AiAction> {
    await this.rateLimiter.consume(`ai-action:${auth.userId}`, DECISIONS_PER_HOUR, 3600);
    const scope = scopeOf(auth);
    const now = new Date();
    // Claimed once: a second click (or tab) finds it decided.
    const claimed = await this.prisma.tenant(scope, (tx) =>
      tx.assistantAction.updateMany({
        where: {
          id,
          workspaceId: scope.workspaceId,
          userId: auth.userId,
          status: 'PROPOSED',
          decidedAt: null,
          expiresAt: { gt: now },
        },
        data: { decidedAt: now },
      }),
    );
    const row = await this.find(auth, id);
    if (claimed.count === 0) throw new ApiException('ASSISTANT_ACTION_CLOSED');

    try {
      const undo = await this.apply(auth, row, options);
      const saved = await this.update(auth, id, {
        status: 'APPLIED',
        ...(undo === undefined ? {} : { undo: undo as Prisma.InputJsonValue }),
      });
      this.logger.log(`Assistant change applied: ${row.kind} (${id})`);
      return this.toAction(saved);
    } catch (error) {
      const code = error instanceof ApiException ? error.code : 'INTERNAL_ERROR';
      // Only the code: a data-layer error can carry financial values.
      this.logger.warn(`Assistant change failed: ${row.kind} (${id}) ${code}`);
      const saved = await this.update(auth, id, { status: 'FAILED', errorCode: code });
      if (!(error instanceof ApiException)) throw error;
      return this.toAction(saved);
    }
  }

  async discard(auth: AuthContext, id: string): Promise<AiAction> {
    await this.rateLimiter.consume(`ai-action:${auth.userId}`, DECISIONS_PER_HOUR, 3600);
    const scope = scopeOf(auth);
    const { count } = await this.prisma.tenant(scope, (tx) =>
      tx.assistantAction.updateMany({
        where: {
          id,
          workspaceId: scope.workspaceId,
          userId: auth.userId,
          status: 'PROPOSED',
          decidedAt: null,
        },
        data: { status: 'DISCARDED', decidedAt: new Date() },
      }),
    );
    const row = await this.find(auth, id);
    if (count === 0) throw new ApiException('ASSISTANT_ACTION_CLOSED');
    return this.toAction(row);
  }

  async undo(auth: AuthContext, id: string): Promise<AiAction> {
    await this.rateLimiter.consume(`ai-action:${auth.userId}`, DECISIONS_PER_HOUR, 3600);
    const scope = scopeOf(auth);
    const now = new Date();
    // Claimed once, like confirm: a second click (or tab) must not recreate a removed row twice.
    const claimed = await this.prisma.tenant(scope, (tx) =>
      tx.assistantAction.updateMany({
        where: {
          id,
          workspaceId: scope.workspaceId,
          userId: auth.userId,
          status: 'APPLIED',
          undoneAt: null,
          decidedAt: { gt: new Date(now.getTime() - UNDO_WINDOW_MS) },
        },
        data: { undoneAt: now },
      }),
    );
    const row = await this.find(auth, id);
    if (claimed.count === 0) throw new ApiException('ASSISTANT_ACTION_CLOSED');
    try {
      await this.revert(auth, row);
    } catch (error) {
      // Nothing was put back: release the claim so the member can try again.
      await this.update(auth, id, { undoneAt: null });
      throw error;
    }
    const saved = await this.update(auth, id, { status: 'UNDONE' });
    this.logger.log(`Assistant change undone: ${row.kind} (${id})`);
    return this.toAction(saved);
  }

  private async find(auth: AuthContext, id: string): Promise<ActionRow> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, (tx) =>
      tx.assistantAction.findFirst({
        where: { id, workspaceId: scope.workspaceId, userId: auth.userId },
      }),
    );
    if (!row) throw new ApiException('NOT_FOUND');
    return row;
  }

  private update(auth: AuthContext, id: string, data: Prisma.AssistantActionUpdateInput) {
    const scope = scopeOf(auth);
    return this.prisma.tenant(scope, (tx) => tx.assistantAction.update({ where: { id }, data }));
  }

  /** Runs the change through the screens' services. Returns what undo needs. */
  private async apply(
    auth: AuthContext,
    row: ActionRow,
    options: ConfirmAiActionRequest,
  ): Promise<unknown> {
    switch (row.kind) {
      case 'RECURRING_CREATE': {
        const created = await this.planning.createRecurring(
          auth,
          payloads.RECURRING_CREATE.parse(row.payload),
        );
        return { id: created.id };
      }
      case 'RECURRING_UPDATE': {
        const { id, patch } = payloads.RECURRING_UPDATE.parse(row.payload);
        await this.expectRecurring(auth, id, recurringSnapshot.parse(row.before));
        await this.planning.updateRecurring(auth, id, patch);
        return undefined;
      }
      case 'RECURRING_REMOVE': {
        const { id } = payloads.RECURRING_REMOVE.parse(row.payload);
        await this.expectRecurring(auth, id, recurringSnapshot.parse(row.before));
        await this.planning.removeRecurring(auth, id);
        return undefined;
      }
      case 'GOAL_CREATE': {
        const created = await this.planning.createGoal(
          auth,
          payloads.GOAL_CREATE.parse(row.payload),
        );
        return { id: created.id };
      }
      case 'GOAL_UPDATE': {
        const { id, patch } = payloads.GOAL_UPDATE.parse(row.payload);
        await this.expectGoal(auth, id, goalSnapshot.parse(row.before));
        await this.planning.updateGoal(auth, id, patch);
        return undefined;
      }
      case 'GOAL_ARCHIVE': {
        const { id } = payloads.GOAL_ARCHIVE.parse(row.payload);
        await this.expectGoal(auth, id, goalSnapshot.parse(row.before));
        await this.planning.updateGoal(auth, id, { archived: true });
        return undefined;
      }
      case 'GOAL_REMOVE': {
        const { id } = payloads.GOAL_REMOVE.parse(row.payload);
        await this.expectGoal(auth, id, goalSnapshot.parse(row.before));
        await this.planning.removeGoal(auth, id);
        return undefined;
      }
      case 'BUDGET_SET': {
        const { categoryId, amountCents } = payloads.BUDGET_SET.parse(row.payload);
        await this.expectBudget(auth, categoryId, budgetBefore.parse(row.before).amountCents);
        await this.planning.setBudget(auth, categoryId, { amountCents });
        return undefined;
      }
      case 'BUDGET_REMOVE': {
        const { categoryId } = payloads.BUDGET_REMOVE.parse(row.payload);
        await this.expectBudget(auth, categoryId, budgetBefore.parse(row.before).amountCents);
        await this.planning.removeBudget(auth, categoryId);
        return undefined;
      }
      case 'TRANSACTION_CATEGORY': {
        const { ids, categoryId } = payloads.TRANSACTION_CATEGORY.parse(row.payload);
        const { categories } = categoryBefore.parse(row.before);
        return this.transactions.recategorize(auth, {
          ids,
          categoryId,
          rememberMerchant: options.rememberMerchant ?? false,
          expected: new Map(Object.entries(categories)),
        });
      }
      case 'CATEGORY_RULE_CREATE': {
        const payload = payloads.CATEGORY_RULE_CREATE.parse(row.payload);
        const { rule, changed } = await this.categories.createRuleWithChanges(auth, {
          categoryId: payload.categoryId,
          matchText: payload.matchText,
          ...(payload.accountId ? { accountId: payload.accountId } : {}),
          applyToExisting: options.applyToExisting ?? true,
        });
        return { ruleId: rule.id, changed };
      }
    }
  }

  /** Puts things back as they were before `apply`, refusing if the target changed since. */
  private async revert(auth: AuthContext, row: ActionRow): Promise<void> {
    const stale = () => new ApiException('ASSISTANT_ACTION_STALE');
    switch (row.kind) {
      case 'RECURRING_CREATE': {
        const { id } = createdUndo.parse(row.undo);
        const created = payloads.RECURRING_CREATE.parse(row.payload);
        await this.expectRecurring(auth, id, {
          name: created.name,
          amountCents: created.amountCents,
          dayOfMonth: created.dayOfMonth,
          categoryId: created.categoryId ?? null,
          accountId: created.accountId ?? null,
          startMonth: created.startMonth ?? null,
          endMonth: created.endMonth ?? null,
        });
        await this.planning.removeRecurring(auth, id);
        return;
      }
      case 'RECURRING_UPDATE': {
        const { id, patch } = payloads.RECURRING_UPDATE.parse(row.payload);
        const before = recurringSnapshot.parse(row.before);
        await this.expectRecurring(auth, id, { ...before, ...definedOnly(patch) });
        await this.planning.updateRecurring(auth, id, before);
        return;
      }
      case 'RECURRING_REMOVE': {
        const { id } = payloads.RECURRING_REMOVE.parse(row.payload);
        if (await this.recurringOf(auth, id)) throw stale();
        const before = recurringSnapshot.parse(row.before);
        await this.planning.createRecurring(auth, {
          name: before.name,
          amountCents: before.amountCents,
          dayOfMonth: before.dayOfMonth,
          ...(before.categoryId ? { categoryId: before.categoryId } : {}),
          ...(before.accountId ? { accountId: before.accountId } : {}),
          ...(before.startMonth ? { startMonth: before.startMonth } : {}),
          ...(before.endMonth ? { endMonth: before.endMonth } : {}),
        });
        return;
      }
      case 'GOAL_CREATE': {
        const { id } = createdUndo.parse(row.undo);
        const created = payloads.GOAL_CREATE.parse(row.payload);
        await this.expectGoal(auth, id, {
          name: created.name,
          kind: created.kind,
          targetCents: created.targetCents,
          targetDate: created.targetDate ?? null,
          accountId: created.accountId ?? null,
          savedCents: created.savedCents,
          archived: false,
        });
        await this.planning.removeGoal(auth, id);
        return;
      }
      case 'GOAL_UPDATE':
      case 'GOAL_ARCHIVE': {
        const { id } = idPayload.parse(row.payload);
        const before = goalSnapshot.parse(row.before);
        const patch =
          row.kind === 'GOAL_ARCHIVE'
            ? { archived: true }
            : definedOnly(payloads.GOAL_UPDATE.parse(row.payload).patch);
        await this.expectGoal(auth, id, { ...before, ...patch });
        await this.planning.updateGoal(auth, id, before);
        return;
      }
      case 'GOAL_REMOVE': {
        // Recreated from what it was: it comes back under a new id.
        const before = goalSnapshot.parse(row.before);
        const goal = await this.planning.createGoal(auth, {
          name: before.name,
          kind: before.kind,
          targetCents: before.targetCents,
          ...(before.targetDate ? { targetDate: before.targetDate } : {}),
          ...(before.accountId ? { accountId: before.accountId } : {}),
          savedCents: before.savedCents,
        });
        if (before.archived) await this.planning.updateGoal(auth, goal.id, { archived: true });
        return;
      }
      case 'BUDGET_SET': {
        const { categoryId, amountCents } = payloads.BUDGET_SET.parse(row.payload);
        await this.expectBudget(auth, categoryId, amountCents);
        const before = budgetBefore.parse(row.before).amountCents;
        if (before === null) await this.planning.removeBudget(auth, categoryId);
        else await this.planning.setBudget(auth, categoryId, { amountCents: before });
        return;
      }
      case 'BUDGET_REMOVE': {
        const { categoryId } = payloads.BUDGET_REMOVE.parse(row.payload);
        await this.expectBudget(auth, categoryId, null);
        const before = budgetBefore.parse(row.before).amountCents;
        if (before !== null)
          await this.planning.setBudget(auth, categoryId, { amountCents: before });
        return;
      }
      case 'TRANSACTION_CATEGORY': {
        const change: CategoryChange = categoryUndo.parse(row.undo);
        if ((await this.transactions.restoreCategories(auth, change)) === 0) throw stale();
        return;
      }
      case 'CATEGORY_RULE_CREATE': {
        const { ruleId, changed } = ruleUndo.parse(row.undo);
        const restored = await this.categories.undoRule(auth, ruleId, changed);
        if (restored === null) throw stale();
        return;
      }
    }
  }

  // --- Stale checks -------------------------------------------------------------------------

  private async recurringOf(auth: AuthContext, id: string) {
    const scope = scopeOf(auth);
    return this.prisma.tenant(scope, (tx) =>
      tx.recurringEntry.findFirst({ where: { id, workspaceId: scope.workspaceId } }),
    );
  }

  private async expectRecurring(auth: AuthContext, id: string, expected: RecurringSnapshot) {
    const row = await this.recurringOf(auth, id);
    if (!row || !same(recurringSnapshotOf(row), expected)) {
      throw new ApiException('ASSISTANT_ACTION_STALE');
    }
  }

  private async expectGoal(auth: AuthContext, id: string, expected: GoalSnapshot) {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, (tx) =>
      tx.goal.findFirst({ where: { id, workspaceId: scope.workspaceId } }),
    );
    if (!row || !same(goalSnapshotOf(row), expected)) {
      throw new ApiException('ASSISTANT_ACTION_STALE');
    }
  }

  private async expectBudget(auth: AuthContext, categoryId: string, expected: number | null) {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, (tx) =>
      budgetOf(tx, scope.workspaceId, categoryId),
    );
    if ((row ? centsFromDb(row.amountCents) : null) !== expected) {
      throw new ApiException('ASSISTANT_ACTION_STALE');
    }
  }
}

export function budgetOf(tx: Tx, workspaceId: string, categoryId: string) {
  return tx.budget.findUnique({ where: { workspaceId_categoryId: { workspaceId, categoryId } } });
}

/** A patch without its omitted fields, as the services read it. */
function definedOnly<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

// --- Card values ----------------------------------------------------------------------------------

export const value = {
  money: (cents: number): AiActionValue => ({ type: 'money', cents }),
  text: (text: string): AiActionValue => ({ type: 'text', text }),
  date: (date: string): AiActionValue => ({ type: 'date', date }),
  month: (month: string): AiActionValue => ({ type: 'month', month }),
  number: (n: number): AiActionValue => ({ type: 'number', value: n }),
  mixed: (): AiActionValue => ({ type: 'mixed' }),
  category: (category: { key: string | null; name: string | null }): AiActionValue => ({
    type: 'category',
    key: category.name ? null : category.key,
    name: category.name,
  }),
};

/** A field row for the card, left out when nothing changes. */
export function field(
  name: AiActionField['field'],
  before: AiActionValue | null,
  after: AiActionValue | null,
): AiActionField[] {
  return same(before, after) ? [] : [{ field: name, before, after }];
}

export const noAsks = { rememberMerchant: false, applyToExisting: false };
export const emptyPreview: Omit<Preview, 'subject' | 'fields'> = {
  transactions: [],
  transactionCount: 0,
  siblingCount: 0,
  matchCount: null,
  asks: noAsks,
};
export { AI_ACTION_SHOWN_TRANSACTIONS };
