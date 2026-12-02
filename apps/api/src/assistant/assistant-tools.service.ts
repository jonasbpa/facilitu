import {
  AI_ACTION_MAX_TRANSACTIONS,
  AI_ACTION_SHOWN_TRANSACTIONS,
  type Category,
  dateOnlySchema,
  monthSchema,
  periodQuerySchema,
} from '@facilitu/contracts';
import { centsFromDb, loadMovements, type Prisma } from '@facilitu/db';
import {
  addMonths,
  categoryFitsAmount,
  findRecurringCandidates,
  foldText,
  monthOf,
  simulateInstallments,
  toDateOnly,
  todayIn,
} from '@facilitu/domain';
import { createI18n } from '@facilitu/i18n';
import type { LlmTool, LlmToolCall, LlmToolOutcome } from '@facilitu/llm';
import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import type { AuthContext } from '../auth/auth.context.js';
import { ApiException } from '../errors/api.exception.js';
import { AccountsService } from '../finance/accounts.service.js';
import { CardsService } from '../finance/cards.service.js';
import { CategoriesService } from '../finance/categories.service.js';
import { scopeOf } from '../finance/serializers.js';
import { TransactionsService, transactionWhere } from '../finance/transactions.service.js';
import { InsightsService } from '../insights/insights.service.js';
import { PlanningService } from '../planning/planning.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AssistantActionsService,
  budgetOf,
  type Draft,
  emptyPreview,
  field,
  goalSnapshotOf,
  noAsks,
  recurringSnapshotOf,
  value,
} from './assistant-actions.service.js';
import { type PresentLookups, presentForModel } from './present.js';

const SEARCH_DEFAULT_LIMIT = 30;
const SEARCH_MAX_LIMIT = 50;
const FORECAST_DEFAULT_DAYS = 60;
const FORECAST_MAX_DAYS = 365;
const ALERTS_LISTED = 30;
const RECURRING_LOOKBACK_MONTHS = 6;
/** Proposals one answer may make: a runaway model cannot flood the chat with cards. */
export const MAX_PROPOSALS_PER_ANSWER = 3;

const i18n = createI18n({ escapeValue: false });

const nullableString = { type: ['string', 'null'] };
const nullableNumber = { type: ['number', 'null'] };
const nullableInteger = { type: ['integer', 'null'] };
const noParameters = {
  type: 'object',
  properties: {},
  required: [],
  additionalProperties: false,
};
const strict = (properties: Record<string, object>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const searchProperties = {
  from: { ...nullableString, description: 'First day, YYYY-MM-DD.' },
  to: { ...nullableString, description: 'Last day, YYYY-MM-DD.' },
  text: { ...nullableString, description: 'Part of the description or merchant name.' },
  category: {
    ...nullableString,
    description: 'A name from list_categories; includes its subcategories.',
  },
  uncategorized: {
    type: ['boolean', 'null'],
    description: 'True for rows without a category only.',
  },
  account: { ...nullableString, description: 'An account or card name from list_accounts.' },
  person: { ...nullableString, description: 'A household member who spent it.' },
  tag: { ...nullableString, description: 'A tag on the transaction.' },
  direction: {
    type: ['string', 'null'],
    enum: ['in', 'out', null],
    description: 'in = money received, out = money spent.',
  },
};

/**
 * The model reads through the read tools and can only propose through the `propose_*` ones:
 * a proposal is an inert row the member confirms (or not) with a click in the chat. No tool here
 * writes the household's data.
 */
export const assistantTools: readonly LlmTool[] = [
  {
    name: 'get_report',
    description:
      'Income and spending by category, person and card for a period, top merchants, comparison with the period before, a 12-month trend, fees paid, and budgets when the period is one month. Give a month, a year, or from and to; all null for the current month.',
    parameters: strict({
      month: { ...nullableString, description: 'YYYY-MM.' },
      year: { ...nullableInteger, description: 'A calendar year.' },
      from: { ...nullableString, description: 'First day, YYYY-MM-DD, with to.' },
      to: { ...nullableString, description: 'Last day, YYYY-MM-DD, with from.' },
    }),
  },
  {
    name: 'search_transactions',
    description:
      'Finds individual transactions, newest first, with the count and totals of everything that matched. Each row has a ref (t1, t2...) that propose_category_change accepts. Transfers between own accounts and ignored rows are left out.',
    parameters: strict({
      ...searchProperties,
      limit: {
        ...nullableInteger,
        description: `Rows to return, at most ${String(SEARCH_MAX_LIMIT)}. Totals always cover every match.`,
      },
    }),
  },
  {
    name: 'list_accounts',
    description: 'Accounts this member can see, with balances and credit limits.',
    parameters: noParameters,
  },
  {
    name: 'list_categories',
    description:
      'The names of the categories, with their kind (EXPENSE, INCOME, TRANSFER) and parent.',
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
    parameters: strict({ card: { type: 'string', description: 'The name from list_accounts.' } }),
  },
  {
    name: 'simulate_purchase',
    description:
      'What a card purchase would do: the bill each installment lands in, those bills with it added, and the credit left. Writes nothing.',
    parameters: strict({
      card: { type: 'string', description: 'The card name from list_accounts.' },
      amountBrl: { type: 'number', description: 'The total price in reais.' },
      installments: { type: 'integer', description: 'Number of installments, 1 to 24.' },
      date: { ...nullableString, description: 'Purchase day, YYYY-MM-DD. Null for today.' },
    }),
  },
  {
    name: 'get_forecast',
    description:
      'Day-by-day projection of the cash balance through recurring entries and unpaid card bills.',
    parameters: strict({
      days: {
        ...nullableInteger,
        description: `Days ahead, at most ${String(FORECAST_MAX_DAYS)}.`,
      },
    }),
  },
  {
    name: 'get_budgets',
    description:
      "Each budget's monthly limit, what was spent and how much of the month has passed.",
    parameters: strict({
      month: { ...nullableString, description: 'YYYY-MM. Null for the current month.' },
    }),
  },
  {
    name: 'list_goals',
    description:
      'Savings goals and the emergency fund, with progress. Each goal has a ref (g1...).',
    parameters: noParameters,
  },
  {
    name: 'list_recurring',
    description:
      'Income and expenses the household marked as recurring. Each entry has a ref (r1...).',
    parameters: noParameters,
  },
  {
    name: 'find_recurring_candidates',
    description:
      'Merchants charged or paying once a month with steady amounts over the last months, and whether a recurring entry already covers them.',
    parameters: noParameters,
  },
  {
    name: 'list_alerts',
    description:
      "This member's recent alerts: duplicate charges, price increases, fees charged, bills due, budgets near or over the limit, bank consents expiring.",
    parameters: noParameters,
  },
  {
    name: 'list_connections',
    description: 'Bank connections: status, last sync, errors and when the consent expires.',
    parameters: noParameters,
  },
  {
    name: 'list_category_rules',
    description: 'Rules that put a category on transactions whose description contains a text.',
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
    parameters: strict({ year: { ...nullableInteger, description: 'Null for last year.' } }),
  },
  {
    name: 'propose_recurring',
    description:
      'Proposes creating, changing or removing a recurring entry. The person confirms it in the chat; nothing changes before that. For update and remove give the ref from list_recurring; null fields stay as they are.',
    parameters: strict({
      action: { type: 'string', enum: ['create', 'update', 'remove'] },
      ref: { ...nullableString, description: 'r1... from list_recurring.' },
      name: nullableString,
      amountBrl: { ...nullableNumber, description: 'Positive, in reais.' },
      direction: { type: ['string', 'null'], enum: ['in', 'out', null] },
      dayOfMonth: nullableInteger,
      category: { ...nullableString, description: 'A name from list_categories.' },
      account: { ...nullableString, description: 'A name from list_accounts.' },
      startMonth: { ...nullableString, description: 'YYYY-MM.' },
      endMonth: { ...nullableString, description: 'YYYY-MM, the last month it happens.' },
    }),
  },
  {
    name: 'propose_goal',
    description:
      'Proposes creating, changing, archiving or deleting a savings goal. The person confirms it in the chat. For anything but create give the ref from list_goals; null fields stay as they are.',
    parameters: strict({
      action: { type: 'string', enum: ['create', 'update', 'archive', 'remove'] },
      ref: { ...nullableString, description: 'g1... from list_goals.' },
      name: nullableString,
      targetBrl: { ...nullableNumber, description: 'Positive, in reais.' },
      targetDate: { ...nullableString, description: 'YYYY-MM-DD.' },
      savedBrl: { ...nullableNumber, description: 'Already saved, in reais.' },
      account: { ...nullableString, description: 'An account whose balance is the progress.' },
      kind: { type: ['string', 'null'], enum: ['SAVINGS', 'EMERGENCY_FUND', null] },
    }),
  },
  {
    name: 'propose_budget',
    description:
      'Proposes setting or removing the monthly budget of an expense category. The person confirms it in the chat.',
    parameters: strict({
      action: { type: 'string', enum: ['set', 'remove'] },
      category: { type: 'string', description: 'An EXPENSE category from list_categories.' },
      limitBrl: { ...nullableNumber, description: 'Monthly limit in reais, for set.' },
    }),
  },
  {
    name: 'propose_category_change',
    description: `Proposes a new category for transactions, given as refs from search_transactions or as a filter (at most ${String(AI_ACTION_MAX_TRANSACTIONS)} rows). The person confirms it in the chat. Money out cannot take an INCOME category.`,
    parameters: strict({
      transactions: {
        type: ['array', 'null'],
        items: { type: 'string' },
        description: 'Refs (t1...) from search_transactions. Null when using filter.',
      },
      filter: {
        type: ['object', 'null'],
        properties: searchProperties,
        required: Object.keys(searchProperties),
        additionalProperties: false,
        description: 'The same filters as search_transactions. Null when using transactions.',
      },
      category: { type: 'string', description: 'The new category, from list_categories.' },
    }),
  },
  {
    name: 'propose_category_rule',
    description:
      'Proposes a rule: transactions whose description contains the text get the category, from now on and, if the person keeps the option, the existing ones too. The person confirms it in the chat.',
    parameters: strict({
      text: { type: 'string', description: 'Text the description contains, e.g. "uber".' },
      category: { type: 'string', description: 'A name from list_categories.' },
      account: { ...nullableString, description: 'Only on this account. Null for all.' },
    }),
  },
];

// --- Inputs -------------------------------------------------------------------------------------

// Optional and nullable alike: strict providers send every field, others may leave some out.

const brl = z.number().positive().max(100_000_000);
const name = z.string().trim().min(1).max(80);
const reportInput = z.object({
  month: monthSchema.nullish(),
  year: z.number().int().min(2000).max(2100).nullish(),
  from: dateOnlySchema.nullish(),
  to: dateOnlySchema.nullish(),
});
const searchFilter = z.object({
  from: dateOnlySchema.nullish(),
  to: dateOnlySchema.nullish(),
  text: z.string().trim().max(80).nullish(),
  category: z.string().trim().max(80).nullish(),
  uncategorized: z.boolean().nullish(),
  account: z.string().trim().max(80).nullish(),
  person: z.string().trim().max(80).nullish(),
  tag: z.string().trim().max(40).nullish(),
  direction: z.enum(['in', 'out']).nullish(),
});
const searchInput = searchFilter.extend({
  limit: z.number().int().min(1).max(SEARCH_MAX_LIMIT).nullish(),
});
const cardInput = z.object({ card: name });
const simulateInput = z.object({
  card: name,
  amountBrl: brl,
  installments: z.number().int().min(1).max(24),
  date: dateOnlySchema.nullish(),
});
const forecastInput = z.object({ days: z.number().int().min(1).max(FORECAST_MAX_DAYS).nullish() });
const monthInput = z.object({ month: monthSchema.nullish() });
const irpfInput = z.object({ year: z.number().int().min(2000).max(2100).nullish() });
const recurringInput = z.object({
  action: z.enum(['create', 'update', 'remove']),
  ref: z.string().nullish(),
  name: name.nullish(),
  amountBrl: brl.nullish(),
  direction: z.enum(['in', 'out']).nullish(),
  dayOfMonth: z.number().int().min(1).max(31).nullish(),
  category: name.nullish(),
  account: name.nullish(),
  startMonth: monthSchema.nullish(),
  endMonth: monthSchema.nullish(),
});
const goalInput = z.object({
  action: z.enum(['create', 'update', 'archive', 'remove']),
  ref: z.string().nullish(),
  name: name.nullish(),
  targetBrl: brl.nullish(),
  targetDate: dateOnlySchema.nullish(),
  savedBrl: z.number().min(0).max(100_000_000).nullish(),
  account: name.nullish(),
  kind: z.enum(['SAVINGS', 'EMERGENCY_FUND']).nullish(),
});
const budgetInput = z.object({
  action: z.enum(['set', 'remove']),
  category: name,
  limitBrl: brl.nullish(),
});
const categoryChangeInput = z.object({
  transactions: z
    .array(z.string())
    .min(1)
    .max(SEARCH_MAX_LIMIT * 4)
    .nullish(),
  filter: searchFilter.nullish(),
  category: name,
});
const ruleInput = z.object({
  text: z.string().trim().min(2).max(80),
  category: name,
  account: name.nullish(),
});

const toCents = (reais: number) => Math.round(reais * 100);

/** Short names for rows the model may point back at, valid for one answer only. */
class Refs {
  private readonly ids = new Map<string, string>();
  private readonly refs = new Map<string, string>();
  private count = 0;

  ref(prefix: 't' | 'g' | 'r', id: string): string {
    const known = this.refs.get(id);
    if (known) return known;
    this.count += 1;
    const ref = `${prefix}${String(this.count)}`;
    this.refs.set(id, ref);
    this.ids.set(ref, id);
    return ref;
  }

  id(prefix: 't' | 'g' | 'r', ref: string | null | undefined): string {
    const id = ref?.startsWith(prefix) ? this.ids.get(ref) : undefined;
    if (!id) throw new ToolInputError('Unknown ref. Read the list again and use its refs.');
    return id;
  }
}

interface ToolContext {
  auth: AuthContext;
  conversationId: string;
  lookups: Promise<PresentLookups>;
  refs: Refs;
  proposed: string[];
}

/** One answer's tools: a runner, and the proposals it made so far. */
export interface AssistantRun {
  run: (call: LlmToolCall) => Promise<LlmToolOutcome>;
  proposed: readonly string[];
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
    private readonly transactions: TransactionsService,
    private readonly insights: InsightsService,
    private readonly planning: PlanningService,
    private readonly actions: AssistantActionsService,
  ) {}

  /** A runner for one answer: names are read at most once, when the first tool needs them. */
  runnerFor(auth: AuthContext, conversationId: string): AssistantRun {
    let lookups: Promise<PresentLookups> | undefined;
    const refs = new Refs();
    const proposed: string[] = [];
    const context = (): ToolContext => {
      lookups ??= this.loadLookups(auth);
      return { auth, conversationId, lookups, refs, proposed };
    };
    const run = async (call: LlmToolCall): Promise<LlmToolOutcome> => {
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
        if (error instanceof ApiException) {
          return { content: `Refused: ${error.code}.`, isError: true };
        }
        // Only the type: an error from the data layer can carry financial values.
        this.logger.warn(`Assistant tool ${call.name} failed: ${(error as Error).name}`);
        return { content: 'This data could not be read right now.', isError: true };
      }
    };
    return { run, proposed };
  }

  private run(call: LlmToolCall, context: ToolContext): Promise<unknown> {
    const { auth } = context;
    switch (call.name) {
      case 'get_report':
        return this.report(auth, reportInput.parse(call.input));
      case 'search_transactions':
        return this.search(context, searchInput.parse(call.input));
      case 'list_accounts':
        return this.accounts.listAccounts(auth);
      case 'list_categories':
        return this.listCategories(auth);
      case 'list_cards':
        return this.cards.overview(auth);
      case 'get_card':
        return this.card(auth, cardInput.parse(call.input).card);
      case 'simulate_purchase':
        return this.simulate(auth, simulateInput.parse(call.input));
      case 'get_forecast':
        return this.planning.forecast(
          auth,
          forecastInput.parse(call.input).days ?? FORECAST_DEFAULT_DAYS,
        );
      case 'get_budgets':
        return this.planning.budgets(auth, monthInput.parse(call.input).month ?? undefined);
      case 'list_goals':
        return this.goals(context);
      case 'list_recurring':
        return this.recurring(context);
      case 'find_recurring_candidates':
        return this.recurringCandidates(auth);
      case 'list_alerts':
        return this.alerts(auth);
      case 'list_connections':
        return this.accounts.listConnections(auth);
      case 'list_category_rules':
        return this.categories.listRules(auth);
      case 'get_net_worth':
        return this.planning.netWorth(auth);
      case 'get_irpf':
        return this.insights.irpf(auth, irpfInput.parse(call.input).year ?? undefined);
      case 'propose_recurring':
        return this.propose(context, () =>
          this.draftRecurring(context, recurringInput.parse(call.input)),
        );
      case 'propose_goal':
        return this.propose(context, () => this.draftGoal(context, goalInput.parse(call.input)));
      case 'propose_budget':
        return this.propose(context, () => this.draftBudget(auth, budgetInput.parse(call.input)));
      case 'propose_category_change':
        return this.propose(context, () =>
          this.draftCategoryChange(context, categoryChangeInput.parse(call.input)),
        );
      case 'propose_category_rule':
        return this.propose(context, () => this.draftRule(auth, ruleInput.parse(call.input)));
      default:
        throw new ToolInputError('Unknown tool.');
    }
  }

  // --- Read tools -----------------------------------------------------------------------------

  private report(auth: AuthContext, input: Partial<z.infer<typeof reportInput>>) {
    const given = [input.month, input.year, input.from ?? input.to].filter(Boolean).length;
    if (given > 1) throw new ToolInputError('Give one month, one year, or both from and to.');
    const query = periodQuerySchema.safeParse({
      ...(input.month ? { month: input.month } : {}),
      ...(input.year ? { year: input.year } : {}),
      ...(input.from ? { from: input.from } : {}),
      ...(input.to ? { to: input.to } : {}),
    });
    if (!query.success) {
      throw new ToolInputError('Give one month, one year, or both from and to.');
    }
    return this.insights.report(auth, query.data);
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

  private async card(auth: AuthContext, cardName: string) {
    const account = await this.accountNamed(auth, cardName, 'CREDIT_CARD');
    return this.cards.detail(auth, account.id);
  }

  private async simulate(auth: AuthContext, input: z.infer<typeof simulateInput>) {
    const account = await this.accountNamed(auth, input.card, 'CREDIT_CARD');
    const detail = await this.cards.detail(auth, account.id);
    const { closingDay, dueDay } = detail.summary.account;
    if (closingDay === null || dueDay === null) {
      throw new ToolInputError('This card has no closing and due day set, so bills are unknown.');
    }
    const today = todayIn();
    const totalCents = toCents(input.amountBrl);
    const parts = simulateInstallments(
      input.date ?? today,
      { closingDay, dueDay },
      totalCents,
      input.installments,
    );
    const available = detail.summary.account.availableCreditCents;
    return {
      today,
      purchaseDate: input.date ?? today,
      totalCents,
      bestPurchaseDay: detail.summary.bestPurchaseDay,
      nextBestPurchaseDate: detail.summary.nextBestPurchaseDate,
      installments: parts.map((part) => {
        const bill = detail.bills.find((candidate) => candidate.month === part.month);
        const current = bill ? bill.totalCents + bill.pendingInstallmentsCents : 0;
        return {
          number: part.number,
          billMonth: part.month,
          dueDate: part.dueDate,
          installmentCents: part.amountCents,
          billNowCents: current,
          billWithPurchaseCents: current + part.amountCents,
        };
      }),
      availableCreditNowCents: available,
      availableCreditAfterCents: available === null ? null : available - totalCents,
    };
  }

  private async search(context: ToolContext, input: z.infer<typeof searchInput>) {
    const scope = scopeOf(context.auth);
    const where = await this.searchWhere(context, input);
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
        ref: context.refs.ref('t', row.id),
        date: toDateOnly(row.date),
        amountCents: centsFromDb(row.amountCents),
        description: row.description,
        merchantName: row.merchantName,
        categoryId: row.categoryId,
        categorySource: row.categorySource,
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

  private async searchWhere(
    context: ToolContext,
    input: z.infer<typeof searchFilter>,
  ): Promise<Prisma.TransactionWhereInput> {
    const { auth } = context;
    const scope = scopeOf(auth);
    const categoryIds = input.category ? await this.categoryTree(auth, input.category) : null;
    const account = input.account ? await this.accountNamed(auth, input.account) : null;
    const person = input.person ? await this.personNamed(context, input.person) : null;
    const base = transactionWhere(scope.workspaceId, {
      ...(input.from ? { from: input.from } : {}),
      ...(input.to ? { to: input.to } : {}),
      ...(input.text ? { q: input.text } : {}),
      ...(input.direction ? { direction: input.direction } : {}),
      ...(account ? { accountId: [account.id] } : {}),
      ...(person ? { spentById: person } : {}),
      ...(input.tag ? { tag: input.tag.toLowerCase() } : {}),
      ...(input.uncategorized ? { categoryId: ['none'] } : {}),
      includeIgnored: false,
      includeTransfers: false,
    });
    return categoryIds ? { AND: [base, { categoryId: { in: categoryIds } }] } : base;
  }

  private async goals(context: ToolContext) {
    const result = await this.planning.goals(context.auth);
    return {
      ...result,
      goals: result.goals.map((goal) => ({ ref: context.refs.ref('g', goal.id), ...goal })),
    };
  }

  private async recurring(context: ToolContext) {
    const entries = await this.planning.recurring(context.auth);
    return entries.map((entry) => ({ ref: context.refs.ref('r', entry.id), ...entry }));
  }

  private async recurringCandidates(auth: AuthContext) {
    const scope = scopeOf(auth);
    const today = todayIn();
    const from = `${addMonths(monthOf(today), -RECURRING_LOOKBACK_MONTHS)}-01`;
    const [movements, entries] = await Promise.all([
      this.prisma.tenant(scope, (tx) => loadMovements(tx, scope.workspaceId, from, today)),
      this.planning.recurring(auth),
    ]);
    return findRecurringCandidates(movements).map((candidate) => {
      const planned = entries.some(
        (entry) =>
          Math.sign(entry.amountCents) === Math.sign(candidate.averageCents) &&
          (foldText(entry.name).includes(candidate.merchantKey) ||
            candidate.merchantKey.includes(foldText(entry.name)) ||
            Math.abs(entry.amountCents - candidate.averageCents) <=
              Math.abs(candidate.averageCents) * 0.1),
      );
      return {
        description: candidate.description,
        direction: candidate.direction,
        lastCents: candidate.lastCents,
        averageCents: candidate.averageCents,
        lastDate: candidate.lastDate,
        dayOfMonth: candidate.dayOfMonth,
        months: candidate.months,
        alreadyPlanned: planned,
      };
    });
  }

  private async alerts(auth: AuthContext) {
    const { items } = await this.insights.notifications(auth);
    return items.slice(0, ALERTS_LISTED).map((item) => ({
      kind: item.kind,
      params: item.params,
      read: item.read,
      at: item.createdAt,
    }));
  }

  // --- Proposals ------------------------------------------------------------------------------

  private async propose(context: ToolContext, build: () => Promise<Draft>) {
    if (context.proposed.length >= MAX_PROPOSALS_PER_ANSWER) {
      throw new ToolInputError(
        `At most ${String(MAX_PROPOSALS_PER_ANSWER)} proposals per answer. Ask the person to confirm these first.`,
      );
    }
    const draft = await build();
    const id = await this.actions.propose(context.auth, context.conversationId, draft);
    context.proposed.push(id);
    return {
      proposed: true,
      status: 'Shown to the person as a card; nothing changes unless they confirm it.',
    };
  }

  private async draftRecurring(
    context: ToolContext,
    input: z.infer<typeof recurringInput>,
  ): Promise<Draft> {
    const { auth } = context;
    const [categories, accounts] = await Promise.all([
      this.categories.list(auth),
      this.accounts.listAccounts(auth),
    ]);
    const category = input.category ? pickCategory(categories, input.category) : null;
    const account = input.account ? pickByName(accounts, input.account, 'account') : null;
    const accountValue = (id: string | null) => {
      const found = accounts.find((row) => row.id === id);
      return found ? value.text(found.name) : null;
    };
    const categoryValue = (id: string | null) => {
      const found = categories.find((row) => row.id === id);
      return found ? value.category(found) : null;
    };
    const fit = (amountCents: number, categoryId: string | null) => {
      const kind = categories.find((row) => row.id === categoryId)?.kind;
      if (kind && !categoryFitsAmount(kind, amountCents, { refunds: false })) {
        throw new ToolInputError(
          'This category does not fit: income needs an INCOME category, expenses an EXPENSE one.',
        );
      }
    };

    if (input.action === 'create') {
      if (!input.name || !input.amountBrl || !input.direction || !input.dayOfMonth) {
        throw new ToolInputError('Creating needs name, amountBrl, direction and dayOfMonth.');
      }
      const amountCents = (input.direction === 'out' ? -1 : 1) * toCents(input.amountBrl);
      fit(amountCents, category?.id ?? null);
      const payload = {
        name: input.name,
        amountCents,
        dayOfMonth: input.dayOfMonth,
        ...(category ? { categoryId: category.id } : {}),
        ...(account ? { accountId: account.id } : {}),
        ...(input.startMonth ? { startMonth: input.startMonth } : {}),
        ...(input.endMonth ? { endMonth: input.endMonth } : {}),
      };
      return {
        kind: 'RECURRING_CREATE',
        payload,
        before: undefined,
        preview: {
          ...emptyPreview,
          subject: value.text(input.name),
          fields: [
            ...field('amount', null, value.money(amountCents)),
            ...field('dayOfMonth', null, value.number(input.dayOfMonth)),
            ...field('category', null, category ? value.category(category) : null),
            ...field('account', null, account ? value.text(account.name) : null),
            ...field('startMonth', null, input.startMonth ? value.month(input.startMonth) : null),
            ...field('endMonth', null, input.endMonth ? value.month(input.endMonth) : null),
          ],
        },
      };
    }

    const id = context.refs.id('r', input.ref);
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, (tx) =>
      tx.recurringEntry.findFirst({ where: { id, workspaceId: scope.workspaceId } }),
    );
    if (!row) throw new ToolInputError('That recurring entry no longer exists.');
    const before = recurringSnapshotOf(row);

    if (input.action === 'remove') {
      return {
        kind: 'RECURRING_REMOVE',
        payload: { id },
        before,
        preview: {
          ...emptyPreview,
          subject: value.text(before.name),
          fields: [
            ...field('amount', value.money(before.amountCents), null),
            ...field('dayOfMonth', value.number(before.dayOfMonth), null),
          ],
        },
      };
    }

    const sign = input.direction
      ? input.direction === 'out'
        ? -1
        : 1
      : Math.sign(before.amountCents);
    const amountCents = input.amountBrl
      ? sign * toCents(input.amountBrl)
      : sign * Math.abs(before.amountCents);
    const patch = {
      ...(input.name ? { name: input.name } : {}),
      ...(amountCents !== before.amountCents ? { amountCents } : {}),
      ...(input.dayOfMonth ? { dayOfMonth: input.dayOfMonth } : {}),
      ...(category ? { categoryId: category.id } : {}),
      ...(account ? { accountId: account.id } : {}),
      ...(input.startMonth ? { startMonth: input.startMonth } : {}),
      ...(input.endMonth ? { endMonth: input.endMonth } : {}),
    };
    if (Object.keys(patch).length === 0) throw new ToolInputError('Nothing would change.');
    const after = { ...before, ...patch };
    fit(after.amountCents, after.categoryId);
    return {
      kind: 'RECURRING_UPDATE',
      payload: { id, patch },
      before,
      preview: {
        ...emptyPreview,
        subject: value.text(before.name),
        fields: [
          ...field('name', value.text(before.name), value.text(after.name)),
          ...field('amount', value.money(before.amountCents), value.money(after.amountCents)),
          ...field('dayOfMonth', value.number(before.dayOfMonth), value.number(after.dayOfMonth)),
          ...field('category', categoryValue(before.categoryId), categoryValue(after.categoryId)),
          ...field('account', accountValue(before.accountId), accountValue(after.accountId)),
          ...field(
            'startMonth',
            before.startMonth ? value.month(before.startMonth) : null,
            after.startMonth ? value.month(after.startMonth) : null,
          ),
          ...field(
            'endMonth',
            before.endMonth ? value.month(before.endMonth) : null,
            after.endMonth ? value.month(after.endMonth) : null,
          ),
        ],
      },
    };
  }

  private async draftGoal(context: ToolContext, input: z.infer<typeof goalInput>): Promise<Draft> {
    const { auth } = context;
    const accounts = await this.accounts.listAccounts(auth);
    const account = input.account ? pickByName(accounts, input.account, 'account') : null;
    const accountValue = (id: string | null) => {
      const found = accounts.find((row) => row.id === id);
      return found ? value.text(found.name) : null;
    };
    const kindValue = (kind: string) => value.text(kind);

    if (input.action === 'create') {
      if (!input.name || !input.targetBrl) {
        throw new ToolInputError('Creating needs name and targetBrl.');
      }
      const targetCents = toCents(input.targetBrl);
      const savedCents = input.savedBrl ? toCents(input.savedBrl) : 0;
      const kind = input.kind ?? 'SAVINGS';
      return {
        kind: 'GOAL_CREATE',
        payload: {
          name: input.name,
          kind,
          targetCents,
          ...(input.targetDate ? { targetDate: input.targetDate } : {}),
          ...(account ? { accountId: account.id } : {}),
          savedCents,
        },
        before: undefined,
        preview: {
          ...emptyPreview,
          subject: value.text(input.name),
          fields: [
            ...field('goalKind', null, kindValue(kind)),
            ...field('target', null, value.money(targetCents)),
            ...field('targetDate', null, input.targetDate ? value.date(input.targetDate) : null),
            ...field('saved', null, savedCents ? value.money(savedCents) : null),
            ...field('account', null, account ? value.text(account.name) : null),
          ],
        },
      };
    }

    const id = context.refs.id('g', input.ref);
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, (tx) =>
      tx.goal.findFirst({ where: { id, workspaceId: scope.workspaceId } }),
    );
    if (!row) throw new ToolInputError('That goal no longer exists.');
    const before = goalSnapshotOf(row);
    const subject = value.text(before.name);

    if (input.action === 'archive' || input.action === 'remove') {
      if (input.action === 'archive' && before.archived) {
        throw new ToolInputError('This goal is already archived.');
      }
      return {
        kind: input.action === 'archive' ? 'GOAL_ARCHIVE' : 'GOAL_REMOVE',
        payload: { id },
        before,
        preview: {
          ...emptyPreview,
          subject,
          fields: [
            ...field('target', value.money(before.targetCents), null),
            ...field('saved', value.money(before.savedCents), null),
          ],
        },
      };
    }

    const patch = {
      ...(input.name ? { name: input.name } : {}),
      ...(input.targetBrl ? { targetCents: toCents(input.targetBrl) } : {}),
      ...(input.targetDate ? { targetDate: input.targetDate } : {}),
      ...(typeof input.savedBrl === 'number' ? { savedCents: toCents(input.savedBrl) } : {}),
      ...(account ? { accountId: account.id } : {}),
    };
    if (Object.keys(patch).length === 0) throw new ToolInputError('Nothing would change.');
    const after = { ...before, ...patch };
    return {
      kind: 'GOAL_UPDATE',
      payload: { id, patch },
      before,
      preview: {
        ...emptyPreview,
        subject,
        fields: [
          ...field('name', value.text(before.name), value.text(after.name)),
          ...field('target', value.money(before.targetCents), value.money(after.targetCents)),
          ...field(
            'targetDate',
            before.targetDate ? value.date(before.targetDate) : null,
            after.targetDate ? value.date(after.targetDate) : null,
          ),
          ...field('saved', value.money(before.savedCents), value.money(after.savedCents)),
          ...field('account', accountValue(before.accountId), accountValue(after.accountId)),
        ],
      },
    };
  }

  private async draftBudget(auth: AuthContext, input: z.infer<typeof budgetInput>): Promise<Draft> {
    const categories = await this.categories.list(auth);
    const category = pickCategory(categories, input.category);
    if (category.kind !== 'EXPENSE') {
      throw new ToolInputError('Budgets are only for EXPENSE categories.');
    }
    const scope = scopeOf(auth);
    const { current, overlap } = await this.prisma.tenant(scope, async (tx) => ({
      current: await budgetOf(tx, scope.workspaceId, category.id),
      // A budget on a parent already covers its subcategories, and the other way round.
      overlap: await tx.budget.findFirst({
        where: {
          workspaceId: scope.workspaceId,
          OR: [
            ...(category.parentId ? [{ categoryId: category.parentId }] : []),
            { category: { parentId: category.id } },
          ],
        },
      }),
    }));
    const beforeCents = current ? centsFromDb(current.amountCents) : null;
    const subject = value.category(category);
    if (input.action === 'remove') {
      if (beforeCents === null) throw new ToolInputError('This category has no budget.');
      return {
        kind: 'BUDGET_REMOVE',
        payload: { categoryId: category.id },
        before: { amountCents: beforeCents },
        preview: {
          ...emptyPreview,
          subject,
          fields: field('limit', value.money(beforeCents), null),
        },
      };
    }
    if (!input.limitBrl) throw new ToolInputError('Setting a budget needs limitBrl.');
    if (overlap) {
      throw new ToolInputError(
        'Its parent category or a subcategory already has a budget; remove that one first.',
      );
    }
    const amountCents = toCents(input.limitBrl);
    if (amountCents === beforeCents) throw new ToolInputError('Nothing would change.');
    return {
      kind: 'BUDGET_SET',
      payload: { categoryId: category.id, amountCents },
      before: { amountCents: beforeCents },
      preview: {
        ...emptyPreview,
        subject,
        fields: field(
          'limit',
          beforeCents === null ? null : value.money(beforeCents),
          value.money(amountCents),
        ),
      },
    };
  }

  private async draftCategoryChange(
    context: ToolContext,
    input: z.infer<typeof categoryChangeInput>,
  ): Promise<Draft> {
    const { auth } = context;
    if (!input.transactions === !input.filter) {
      throw new ToolInputError('Give either transactions (refs) or filter, not both.');
    }
    const categories = await this.categories.list(auth);
    const category = pickCategory(categories, input.category);
    const scope = scopeOf(auth);
    const where: Prisma.TransactionWhereInput = input.transactions
      ? {
          workspaceId: scope.workspaceId,
          id: { in: input.transactions.map((ref) => context.refs.id('t', ref)) },
        }
      : await this.searchWhere(context, input.filter as z.infer<typeof searchFilter>);
    const rows = await this.prisma.tenant(scope, (tx) =>
      tx.transaction.findMany({
        where: { AND: [where, { isSplit: false }] },
        orderBy: [{ date: 'desc' }, { id: 'desc' }],
        take: AI_ACTION_MAX_TRANSACTIONS + 1,
        select: {
          id: true,
          date: true,
          description: true,
          amountCents: true,
          categoryId: true,
          merchantKey: true,
        },
      }),
    );
    if (rows.length > AI_ACTION_MAX_TRANSACTIONS) {
      throw new ToolInputError(
        `More than ${String(AI_ACTION_MAX_TRANSACTIONS)} transactions match. Narrow the filter.`,
      );
    }
    const changing = rows.filter((row) => row.categoryId !== category.id);
    if (changing.length === 0) throw new ToolInputError('Nothing would change.');
    const misfits = changing.filter(
      (row) => !categoryFitsAmount(category.kind, centsFromDb(row.amountCents)),
    );
    if (misfits.length > 0) {
      throw new ToolInputError(
        `${String(misfits.length)} of these are money out, which cannot take an INCOME category.`,
      );
    }
    const ids = changing.map((row) => row.id);
    const siblingCount = await this.transactions.siblingCount(auth, ids);
    const previous = new Set(changing.map((row) => row.categoryId));
    const [only] = [...previous];
    const common = only ? categories.find((row) => row.id === only) : undefined;
    const was = previous.size > 1 ? value.mixed() : common ? value.category(common) : null;
    return {
      kind: 'TRANSACTION_CATEGORY',
      payload: { ids, categoryId: category.id },
      before: { categories: Object.fromEntries(changing.map((row) => [row.id, row.categoryId])) },
      preview: {
        subject: null,
        fields: [
          {
            field: 'category',
            before: was,
            after: value.category(category),
          },
        ],
        transactions: changing.slice(0, AI_ACTION_SHOWN_TRANSACTIONS).map((row) => ({
          date: toDateOnly(row.date),
          description: row.description,
          amountCents: centsFromDb(row.amountCents),
        })),
        transactionCount: changing.length,
        siblingCount,
        matchCount: null,
        asks: { ...noAsks, rememberMerchant: changing.some((row) => row.merchantKey !== null) },
      },
    };
  }

  private async draftRule(auth: AuthContext, input: z.infer<typeof ruleInput>): Promise<Draft> {
    const categories = await this.categories.list(auth);
    const category = pickCategory(categories, input.category);
    const account = input.account
      ? pickByName(await this.accounts.listAccounts(auth), input.account, 'account')
      : null;
    if (foldText(input.text).length < 2) throw new ToolInputError('The text is too short.');
    const matchCount = await this.categories.countRuleMatches(auth, {
      categoryId: category.id,
      matchText: input.text,
      accountId: account?.id ?? null,
    });
    return {
      kind: 'CATEGORY_RULE_CREATE',
      payload: { categoryId: category.id, matchText: input.text, accountId: account?.id ?? null },
      before: undefined,
      preview: {
        ...emptyPreview,
        subject: value.text(input.text),
        fields: [
          ...field('matchText', null, value.text(input.text)),
          ...field('category', null, value.category(category)),
          ...field('account', null, account ? value.text(account.name) : null),
        ],
        matchCount,
        asks: { ...noAsks, applyToExisting: matchCount > 0 },
      },
    };
  }

  // --- Names ----------------------------------------------------------------------------------

  private async accountNamed(auth: AuthContext, wanted: string, type?: 'CREDIT_CARD') {
    const accounts = (await this.accounts.listAccounts(auth)).filter(
      (account) => !type || account.type === type,
    );
    return pickByName(accounts, wanted, type ? 'card' : 'account');
  }

  private async personNamed(context: ToolContext, wanted: string): Promise<string> {
    const { people } = await context.lookups;
    const matches = [...people].filter(([, person]) => foldText(person) === foldText(wanted));
    const [match] = matches;
    if (!match || matches.length > 1) {
      throw new ToolInputError('No single household member has this name.');
    }
    return match[0];
  }

  private async categoryTree(auth: AuthContext, wanted: string): Promise<string[]> {
    const folded = foldText(wanted);
    const categories = await this.categories.list(auth);
    const roots = categories.filter((row) => foldText(categoryName(row)) === folded);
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

function pickCategory(categories: readonly Category[], wanted: string): Category {
  const matches = categories.filter(
    (row) => !row.archived && foldText(categoryName(row)) === foldText(wanted),
  );
  const [match] = matches;
  if (!match || matches.length > 1) {
    throw new ToolInputError('No single category has this name. Check list_categories.');
  }
  return match;
}

function pickByName<Row extends { name: string }>(
  rows: readonly Row[],
  wanted: string,
  what: 'account' | 'card',
): Row {
  const matches = rows.filter((row) => foldText(row.name) === foldText(wanted));
  const [match] = matches;
  if (!match || matches.length > 1) {
    throw new ToolInputError(`No single ${what} has this name. Check list_accounts.`);
  }
  return match;
}
