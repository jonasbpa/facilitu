import { dateOnlySchema, monthSchema } from '@facilitu/contracts';
import { centsFromDb, type Prisma } from '@facilitu/db';
import { foldText, toDateOnly, todayIn } from '@facilitu/domain';
import { createI18n } from '@facilitu/i18n';
import type { LlmTool, LlmToolCall, LlmToolOutcome } from '@facilitu/llm';
import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { AuthContext } from '../auth/auth.context.js';
import { AccountsService } from '../finance/accounts.service.js';
import { CardsService } from '../finance/cards.service.js';
import { CategoriesService } from '../finance/categories.service.js';
import { scopeOf } from '../finance/serializers.js';
import { transactionWhere } from '../finance/transactions.service.js';
import { InsightsService } from '../insights/insights.service.js';
import { PlanningService } from '../planning/planning.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { type PresentLookups, presentForModel } from './present.js';

const SEARCH_DEFAULT_LIMIT = 30;
const SEARCH_MAX_LIMIT = 50;
const FORECAST_DEFAULT_DAYS = 60;
const FORECAST_MAX_DAYS = 365;

const i18n = createI18n({ escapeValue: false });

const nullableString = { type: ['string', 'null'] };
const noParameters = {
  type: 'object',
  properties: {},
  required: [],
  additionalProperties: false,
};
const monthParameters = {
  type: 'object',
  properties: {
    month: { ...nullableString, description: 'YYYY-MM. Null for the current month.' },
  },
  required: ['month'],
  additionalProperties: false,
};

/** Read-only by construction: nothing here writes, so a misled model cannot change any data. */
export const assistantTools: readonly LlmTool[] = [
  {
    name: 'get_month_report',
    description:
      "One month's income and spending by category, person and card, top merchants, comparison with the previous month, a 12-month trend, budgets and their use, and fees paid.",
    parameters: monthParameters,
  },
  {
    name: 'search_transactions',
    description:
      'Finds individual transactions, newest first, with the count and totals of everything that matched. Use for questions about a merchant, a purchase or a specific period. Transfers between own accounts and ignored rows are left out.',
    parameters: {
      type: 'object',
      properties: {
        from: { ...nullableString, description: 'First day, YYYY-MM-DD.' },
        to: { ...nullableString, description: 'Last day, YYYY-MM-DD.' },
        text: { ...nullableString, description: 'Part of the description or merchant name.' },
        category: {
          ...nullableString,
          description: 'A name from list_categories; includes its subcategories.',
        },
        direction: {
          type: ['string', 'null'],
          enum: ['in', 'out', null],
          description: 'in = money received, out = money spent.',
        },
        limit: {
          type: ['integer', 'null'],
          description: `Rows to return, at most ${String(SEARCH_MAX_LIMIT)}. Totals always cover every match.`,
        },
      },
      required: ['from', 'to', 'text', 'category', 'direction', 'limit'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_accounts',
    description: 'Accounts this member can see, with balances and credit limits.',
    parameters: noParameters,
  },
  {
    name: 'list_categories',
    description: 'The names of the categories, with their kind and parent.',
    parameters: noParameters,
  },
  {
    name: 'list_cards',
    description:
      'Credit cards: open and upcoming bills, amounts already committed to future months, and the best day to buy.',
    parameters: noParameters,
  },
  {
    name: 'get_card',
    description: "One card's bills and installment purchases in progress.",
    parameters: {
      type: 'object',
      properties: { card: { type: 'string', description: 'The name from list_accounts.' } },
      required: ['card'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_forecast',
    description:
      'Day-by-day projection of the cash balance through recurring entries and unpaid card bills.',
    parameters: {
      type: 'object',
      properties: {
        days: {
          type: ['integer', 'null'],
          description: `Days ahead, at most ${String(FORECAST_MAX_DAYS)}.`,
        },
      },
      required: ['days'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_goals',
    description: 'Savings goals and the emergency fund, with progress.',
    parameters: noParameters,
  },
  {
    name: 'list_recurring',
    description: 'Income and expenses the household marked as recurring.',
    parameters: noParameters,
  },
  {
    name: 'get_net_worth',
    description: 'Assets, debts and net worth now, with the monthly history.',
    parameters: noParameters,
  },
  {
    name: 'get_irpf',
    description:
      'Expenses marked as deductible for the Brazilian income tax (IRPF) in one year, and likely ones not yet marked.',
    parameters: {
      type: 'object',
      properties: {
        year: { type: ['integer', 'null'], description: 'Null for last year.' },
      },
      required: ['year'],
      additionalProperties: false,
    },
  },
];

const monthInput = z.object({ month: monthSchema.nullable() });
const searchInput = z.object({
  from: dateOnlySchema.nullable(),
  to: dateOnlySchema.nullable(),
  text: z.string().trim().max(80).nullable(),
  category: z.string().trim().max(80).nullable(),
  direction: z.enum(['in', 'out']).nullable(),
  limit: z.number().int().min(1).max(SEARCH_MAX_LIMIT).nullable(),
});
const cardInput = z.object({ card: z.string().trim().min(1).max(80) });
const forecastInput = z.object({ days: z.number().int().min(1).max(FORECAST_MAX_DAYS).nullable() });
const irpfInput = z.object({ year: z.number().int().min(2000).max(2100).nullable() });

interface ToolContext {
  auth: AuthContext;
  lookups: Promise<PresentLookups>;
}

/**
 * Answers the model's tool calls through the same services as the screens, as the member asking:
 * RLS applies, so other members' private accounts do not exist here either.
 */
@Injectable()
export class AssistantToolsService {
  private readonly logger = new Logger(AssistantToolsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly cards: CardsService,
    private readonly categories: CategoriesService,
    private readonly insights: InsightsService,
    private readonly planning: PlanningService,
  ) {}

  /** A runner for one question: names are read at most once, when the first tool needs them. */
  runnerFor(auth: AuthContext): (call: LlmToolCall) => Promise<LlmToolOutcome> {
    let lookups: Promise<PresentLookups> | undefined;
    const context = (): ToolContext => {
      lookups ??= this.loadLookups(auth);
      return { auth, lookups };
    };
    return async (call) => {
      try {
        const current = context();
        const result = await this.run(call, current);
        return {
          content: JSON.stringify(presentForModel(result, await current.lookups)),
          isError: false,
        };
      } catch (error) {
        if (error instanceof z.ZodError) {
          return { content: 'Invalid arguments for this tool.', isError: true };
        }
        if (error instanceof ToolInputError) return { content: error.message, isError: true };
        // Only the type: an error from the data layer can carry financial values.
        this.logger.warn(`Assistant tool ${call.name} failed: ${(error as Error).name}`);
        return { content: 'This data could not be read right now.', isError: true };
      }
    };
  }

  private run(call: LlmToolCall, { auth, lookups }: ToolContext): Promise<unknown> {
    switch (call.name) {
      case 'get_month_report':
        return this.insights.report(auth, {
          month: monthInput.parse(call.input).month ?? undefined,
        });
      case 'search_transactions':
        return this.search(auth, searchInput.parse(call.input));
      case 'list_accounts':
        return this.accounts.listAccounts(auth);
      case 'list_categories':
        return this.listCategories(auth);
      case 'list_cards':
        return this.cards.overview(auth);
      case 'get_card':
        return this.card(auth, cardInput.parse(call.input).card, lookups);
      case 'get_forecast':
        return this.planning.forecast(
          auth,
          forecastInput.parse(call.input).days ?? FORECAST_DEFAULT_DAYS,
        );
      case 'list_goals':
        return this.planning.goals(auth);
      case 'list_recurring':
        return this.planning.recurring(auth);
      case 'get_net_worth':
        return this.planning.netWorth(auth);
      case 'get_irpf':
        return this.insights.irpf(auth, irpfInput.parse(call.input).year ?? undefined);
      default:
        throw new ToolInputError('Unknown tool.');
    }
  }

  private async loadLookups(auth: AuthContext): Promise<PresentLookups> {
    const scope = scopeOf(auth);
    const [categories, accounts, members] = await Promise.all([
      this.categories.list(auth),
      this.accounts.listAccounts(auth),
      this.prisma.tenant(scope, (tx) =>
        tx.membership.findMany({
          where: { workspaceId: scope.workspaceId },
          select: { userId: true, user: { select: { name: true } } },
        }),
      ),
    ]);
    return {
      categories: new Map(categories.map((row) => [row.id, categoryName(row)])),
      accounts: new Map(accounts.map((row) => [row.id, row.name])),
      people: new Map(members.map((row) => [row.userId, row.user.name])),
    };
  }

  private async listCategories(auth: AuthContext) {
    const categories = await this.categories.list(auth);
    const names = new Map(categories.map((row) => [row.id, categoryName(row)]));
    return categories
      .filter((row) => !row.archived)
      .map((row) => ({
        name: categoryName(row),
        kind: row.kind,
        parent: row.parentId ? (names.get(row.parentId) ?? null) : null,
      }));
  }

  private async card(auth: AuthContext, name: string, lookups: Promise<PresentLookups>) {
    const wanted = foldText(name);
    const { accounts } = await lookups;
    const matches = [...accounts].filter(([, accountName]) => foldText(accountName) === wanted);
    const [match] = matches;
    if (!match || matches.length > 1) {
      throw new ToolInputError('No single card has this name. Check list_accounts.');
    }
    return this.cards.detail(auth, match[0]);
  }

  private async search(auth: AuthContext, input: z.infer<typeof searchInput>) {
    const scope = scopeOf(auth);
    const categoryIds = input.category ? await this.categoryTree(auth, input.category) : null;
    const base = transactionWhere(scope.workspaceId, {
      ...(input.from ? { from: input.from } : {}),
      ...(input.to ? { to: input.to } : {}),
      ...(input.text ? { q: input.text } : {}),
      ...(input.direction ? { direction: input.direction } : {}),
      includeIgnored: false,
      includeTransfers: false,
    });
    const where: Prisma.TransactionWhereInput = categoryIds
      ? { AND: [base, { categoryId: { in: categoryIds } }] }
      : base;
    const [rows, totals] = await this.prisma.tenant(scope, (tx) =>
      Promise.all([
        tx.transaction.findMany({
          where,
          orderBy: [{ date: 'desc' }, { id: 'desc' }],
          take: input.limit ?? SEARCH_DEFAULT_LIMIT,
        }),
        tx.transaction.aggregate({ where, _count: true, _sum: { amountCents: true } }),
      ]),
    );
    return {
      today: todayIn(),
      matched: totals._count,
      netCents: centsFromDb(totals._sum.amountCents ?? 0n),
      items: rows.map((row) => ({
        date: toDateOnly(row.date),
        amountCents: centsFromDb(row.amountCents),
        description: row.description,
        merchantName: row.merchantName,
        categoryId: row.categoryId,
        accountId: row.accountId,
        spentById: row.spentById,
        status: row.status,
        installment:
          row.installmentNumber && row.totalInstallments
            ? `${String(row.installmentNumber)}/${String(row.totalInstallments)}`
            : null,
      })),
    };
  }

  private async categoryTree(auth: AuthContext, name: string): Promise<string[]> {
    const wanted = foldText(name);
    const categories = await this.categories.list(auth);
    const roots = categories.filter((row) => foldText(categoryName(row)) === wanted);
    if (roots.length === 0) {
      throw new ToolInputError('No category has this name. Check list_categories.');
    }
    const ids = new Set(roots.map((row) => row.id));
    for (const row of categories) {
      if (row.parentId && ids.has(row.parentId)) ids.add(row.id);
    }
    return [...ids];
  }
}

/** The model picked something that does not exist; it reads this and tries again. */
class ToolInputError extends Error {}

function categoryName(category: { key: string | null; name: string | null }): string {
  if (category.name) return category.name;
  return category.key ? i18n.t(`categories:${category.key}` as 'categories:groceries') : '';
}
