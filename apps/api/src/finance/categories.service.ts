import type {
  Category,
  CategoryKind,
  CategoryRule,
  CreateCategoryRuleRequest,
} from '@facilitoo/contracts';
import { ensureSystemCategories, type Tx } from '@facilitoo/db';
import { foldText, ruleMatches } from '@facilitoo/domain';
import { Injectable } from '@nestjs/common';

import type { AuthContext } from '../auth/auth.context.js';
import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { scopeOf, toCategory, toCategoryRule } from './serializers.js';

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
    const scope = scopeOf(auth);
    const matchText = foldText(input.matchText);
    const result = await this.prisma.tenant(
      scope,
      async (tx) => {
        await this.find(tx, scope.workspaceId, input.categoryId);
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
        if (input.applyToExisting === false) return { rule, updatedTransactions: 0 };

        const candidates = await tx.transaction.findMany({
          where: {
            workspaceId: scope.workspaceId,
            isSplit: false,
            transferPairId: null,
            OR: [{ categorySource: null }, { categorySource: { not: 'USER' } }],
            ...(input.accountId ? { accountId: input.accountId } : {}),
          },
          select: { id: true, description: true, descriptionRaw: true, accountId: true },
          orderBy: { date: 'desc' },
          take: RULE_BACKFILL_LIMIT,
        });
        const ids = candidates
          .filter((row) =>
            ruleMatches(rule, {
              description: row.description,
              descriptionRaw: row.descriptionRaw,
              accountId: row.accountId,
              merchantKey: null,
              providerCategory: null,
            }),
          )
          .map((row) => row.id);
        if (ids.length > 0) {
          await tx.transaction.updateMany({
            where: { id: { in: ids } },
            data: { categoryId: rule.categoryId, categorySource: 'RULE' },
          });
        }
        return { rule, updatedTransactions: ids.length };
      },
      { timeout: 60_000 },
    );
    if (result.updatedTransactions > 0) {
      this.realtime.emit(scope.workspaceId, 'transactions:changed', { reason: 'edit' });
    }
    return { rule: toCategoryRule(result.rule), updatedTransactions: result.updatedTransactions };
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
