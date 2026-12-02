import type {
  Category,
  CategoryKind,
  CategoryRule,
  CreateCategoryRuleRequest,
} from '@facilitu/contracts';
import { type CategorySource, centsFromDb, ensureSystemCategories, type Tx } from '@facilitu/db';
import { type CategoryRuleLike, categoryFitsAmount, foldText, ruleMatches } from '@facilitu/domain';
import { Injectable } from '@nestjs/common';

import type { AuthContext } from '../auth/auth.context.js';
import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { scopeOf, toCategory, toCategoryRule } from './serializers.js';

/** A transaction a rule recategorized, with what it had before. */
export interface RuleChange {
  id: string;
  categoryId: string | null;
  categorySource: CategorySource | null;
}

/** Most rows a rule recategorizes at once when created with `applyToExisting`. */
const RULE_BACKFILL_LIMIT = 20_000;

@Injectable()
export class CategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
  ) {}

  async list(auth: AuthContext): Promise<Category[]> {
    const scope = scopeOf(auth);
    const rows = await this.prisma.tenant(scope, async (tx) => {
      await ensureSystemCategories(tx, scope.workspaceId);
      return tx.category.findMany({
        where: { workspaceId: scope.workspaceId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
    });
    return rows.map(toCategory);
  }

  async create(
    auth: AuthContext,
    input: { name: string; kind: CategoryKind; parentId?: string | undefined },
  ): Promise<Category> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, async (tx) => {
      if (input.parentId) {
        const parent = await tx.category.findFirst({
          where: { id: input.parentId, workspaceId: scope.workspaceId },
        });
        // Two levels only, and a child has its parent's kind.
        if (!parent || parent.parentId || parent.kind !== input.kind) {
          throw new ApiException('VALIDATION_FAILED', undefined, [
            { path: ['parentId'], code: 'INVALID' },
          ]);
        }
      }
      return tx.category.create({
        data: {
          workspaceId: scope.workspaceId,
          name: input.name,
          kind: input.kind,
          parentId: input.parentId ?? null,
        },
      });
    });
    return toCategory(row);
  }

  /** Renames (null restores a system category's own name) or archives a category. */
  async update(
    auth: AuthContext,
    categoryId: string,
    input: { name?: string | null | undefined; archived?: boolean | undefined },
  ): Promise<Category> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, async (tx) => {
      const category = await this.find(tx, scope.workspaceId, categoryId);
      if (input.name === null && !category.key) {
        throw new ApiException('VALIDATION_FAILED', undefined, [
          { path: ['name'], code: 'REQUIRED' },
        ]);
      }
      return tx.category.update({
        where: { id: category.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.archived !== undefined
            ? { archivedAt: input.archived ? new Date() : null }
            : {}),
        },
      });
    });
    return toCategory(row);
  }

  async listRules(auth: AuthContext): Promise<CategoryRule[]> {
    const scope = scopeOf(auth);
    const rows = await this.prisma.tenant(scope, (tx) =>
      tx.categoryRule.findMany({
        where: { workspaceId: scope.workspaceId },
        orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      }),
    );
    return rows.map(toCategoryRule);
  }

  /**
   * Creates a rule and, by default, applies it to existing transactions whose category was not
   * chosen by hand.
   */
  async createRule(
    auth: AuthContext,
    input: CreateCategoryRuleRequest,
  ): Promise<{ rule: CategoryRule; updatedTransactions: number }> {
    const { rule, changed } = await this.createRuleWithChanges(auth, input);
    return { rule, updatedTransactions: changed.length };
  }

  /** `createRule`, also returning what each recategorized transaction had before. */
  async createRuleWithChanges(
    auth: AuthContext,
    input: CreateCategoryRuleRequest,
  ): Promise<{ rule: CategoryRule; changed: RuleChange[] }> {
    const scope = scopeOf(auth);
    const matchText = foldText(input.matchText);
    const result = await this.prisma.tenant(
      scope,
      async (tx) => {
        const category = await this.find(tx, scope.workspaceId, input.categoryId);
        if (input.accountId) {
          const account = await tx.account.findFirst({
            where: { id: input.accountId, workspaceId: scope.workspaceId },
          });
          if (!account) throw new ApiException('NOT_FOUND');
        }
        const rule = await tx.categoryRule.create({
          data: {
            workspaceId: scope.workspaceId,
            categoryId: input.categoryId,
            matchText,
            accountId: input.accountId ?? null,
          },
        });
        if (input.applyToExisting === false) return { rule, changed: [] };

        const changed = await this.ruleCandidates(tx, scope.workspaceId, rule, category.kind);
        if (changed.length > 0) {
          await tx.transaction.updateMany({
            where: { id: { in: changed.map((row) => row.id) } },
            data: { categoryId: rule.categoryId, categorySource: 'RULE' },
          });
        }
        return { rule, changed };
      },
      { timeout: 60_000 },
    );
    if (result.changed.length > 0) {
      this.realtime.emit(scope.workspaceId, 'transactions:changed', { reason: 'edit' });
    }
    return { rule: toCategoryRule(result.rule), changed: result.changed };
  }

  /** How many existing transactions a rule would recategorize, without creating it. */
  async countRuleMatches(
    auth: AuthContext,
    input: { categoryId: string; matchText: string; accountId?: string | null | undefined },
  ): Promise<number> {
    const scope = scopeOf(auth);
    return this.prisma.tenant(scope, async (tx) => {
      const category = await this.find(tx, scope.workspaceId, input.categoryId);
      const matches = await this.ruleCandidates(
        tx,
        scope.workspaceId,
        {
          id: '',
          categoryId: input.categoryId,
          matchText: foldText(input.matchText),
          accountId: input.accountId ?? null,
          priority: 100,
        },
        category.kind,
      );
      return matches.length;
    });
  }

  /**
   * Removes a rule and puts back the categories it gave to existing transactions, on the rows
   * that still have it. Returns how many went back.
   */
  async undoRule(auth: AuthContext, ruleId: string, changed: readonly RuleChange[]) {
    const scope = scopeOf(auth);
    const restored = await this.prisma.tenant(
      scope,
      async (tx) => {
        const rule = await tx.categoryRule.findFirst({
          where: { id: ruleId, workspaceId: scope.workspaceId },
        });
        if (!rule) return null;
        await tx.categoryRule.delete({ where: { id: rule.id } });
        const still = await tx.transaction.findMany({
          where: {
            workspaceId: scope.workspaceId,
            id: { in: changed.map((row) => row.id) },
            categoryId: rule.categoryId,
            categorySource: 'RULE',
          },
          select: { id: true },
        });
        const ids = new Set(still.map((row) => row.id));
        for (const row of changed) {
          if (!ids.has(row.id)) continue;
          await tx.transaction.update({
            where: { id: row.id },
            data: { categoryId: row.categoryId, categorySource: row.categorySource },
          });
        }
        return ids.size;
      },
      { timeout: 60_000 },
    );
    if (restored) this.realtime.emit(scope.workspaceId, 'transactions:changed', { reason: 'edit' });
    return restored;
  }

  /** Rows a rule recategorizes: not chosen by hand, matching, and fitting the category's kind. */
  private async ruleCandidates(
    tx: Tx,
    workspaceId: string,
    rule: CategoryRuleLike,
    kind: CategoryKind,
  ): Promise<RuleChange[]> {
    const candidates = await tx.transaction.findMany({
      where: {
        workspaceId,
        isSplit: false,
        transferPairId: null,
        OR: [{ categorySource: null }, { categorySource: { not: 'USER' } }],
        ...(rule.accountId ? { accountId: rule.accountId } : {}),
      },
      select: {
        id: true,
        description: true,
        descriptionRaw: true,
        accountId: true,
        amountCents: true,
        categoryId: true,
        categorySource: true,
      },
      orderBy: { date: 'desc' },
      take: RULE_BACKFILL_LIMIT,
    });
    return candidates
      .filter(
        (row) =>
          categoryFitsAmount(kind, centsFromDb(row.amountCents)) &&
          ruleMatches(rule, {
            description: row.description,
            descriptionRaw: row.descriptionRaw,
            accountId: row.accountId,
            merchantKey: null,
            providerCategory: null,
          }),
      )
      .map((row) => ({
        id: row.id,
        categoryId: row.categoryId,
        categorySource: row.categorySource,
      }));
  }

  async deleteRule(auth: AuthContext, ruleId: string): Promise<void> {
    const scope = scopeOf(auth);
    const deleted = await this.prisma.tenant(scope, (tx) =>
      tx.categoryRule.deleteMany({ where: { id: ruleId, workspaceId: scope.workspaceId } }),
    );
    if (deleted.count === 0) throw new ApiException('NOT_FOUND');
  }

  private async find(tx: Tx, workspaceId: string, categoryId: string) {
    const category = await tx.category.findFirst({ where: { id: categoryId, workspaceId } });
    if (!category) throw new ApiException('NOT_FOUND');
    return category;
  }
}
