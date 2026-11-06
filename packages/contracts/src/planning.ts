import { z } from 'zod';

import { monthSchema } from './cards.js';
import { accountTypeSchema, centsSchema, dateOnlySchema } from './finance.js';

const positiveCents = centsSchema.refine((value) => value > 0);
const nameSchema = z.string().trim().min(1).max(80);

// --- Budgets ------------------------------------------------------------------------------------

export const budgetLevelSchema = z.enum(['ok', 'warning', 'over']);
export type BudgetLevel = z.infer<typeof budgetLevelSchema>;

export const budgetSchema = z.object({
  categoryId: z.uuid(),
  /** Monthly limit, positive. */
  amountCents: centsSchema,
  /** Spent this month in the category and its subcategories, positive. */
  spentCents: centsSchema,
  level: budgetLevelSchema,
});
export type Budget = z.infer<typeof budgetSchema>;

export const budgetOverviewSchema = z.object({
  month: monthSchema,
  budgets: z.array(budgetSchema),
  totalBudgetCents: centsSchema,
  totalSpentCents: centsSchema,
  /** Spending this month in categories without a budget (uncategorized included). */
  unbudgetedSpentCents: centsSchema,
  /** Fraction of the month gone, to compare with how much of each budget is used. */
  monthElapsed: z.number().min(0).max(1),
});
export type BudgetOverview = z.infer<typeof budgetOverviewSchema>;

export const budgetQuerySchema = z.object({ month: monthSchema.optional() });
export const setBudgetRequestSchema = z.object({ amountCents: positiveCents });
export type SetBudgetRequest = z.infer<typeof setBudgetRequestSchema>;

// --- Goals --------------------------------------------------------------------------------------

export const goalKindSchema = z.enum(['SAVINGS', 'EMERGENCY_FUND']);
export type GoalKind = z.infer<typeof goalKindSchema>;

export const goalSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: goalKindSchema,
  targetCents: centsSchema,
  targetDate: dateOnlySchema.nullable(),
  accountId: z.uuid().nullable(),
  savedCents: centsSchema,
  /** Progress: the linked account's balance when the viewer sees it, else the typed amount. */
  currentCents: centsSchema,
  /** What still has to be saved each month to reach the target date. */
  monthlyNeededCents: centsSchema.nullable(),
  archived: z.boolean(),
});
export type Goal = z.infer<typeof goalSchema>;

export const goalsResponseSchema = z.object({
  goals: z.array(goalSchema),
  emergencyFund: z.object({
    /** Average monthly spending over the last six full months. */
    averageMonthlyExpenseCents: centsSchema,
    /** Six months of that spending. */
    suggestedTargetCents: centsSchema,
  }),
});
export type GoalsResponse = z.infer<typeof goalsResponseSchema>;

export const createGoalRequestSchema = z.object({
  name: nameSchema,
  kind: goalKindSchema.default('SAVINGS'),
  targetCents: positiveCents,
  targetDate: dateOnlySchema.optional(),
  accountId: z.uuid().optional(),
  savedCents: centsSchema.min(0).default(0),
});
export type CreateGoalRequest = z.input<typeof createGoalRequestSchema>;

export const updateGoalRequestSchema = z.object({
  name: nameSchema.optional(),
  targetCents: positiveCents.optional(),
  targetDate: dateOnlySchema.nullable().optional(),
  accountId: z.uuid().nullable().optional(),
  savedCents: centsSchema.min(0).optional(),
  archived: z.boolean().optional(),
});
export type UpdateGoalRequest = z.infer<typeof updateGoalRequestSchema>;

// --- Recurring entries --------------------------------------------------------------------------

export const recurringEntrySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Signed: positive income, negative expense. */
  amountCents: centsSchema,
  dayOfMonth: z.number().int().min(1).max(31),
  categoryId: z.uuid().nullable(),
  accountId: z.uuid().nullable(),
  startMonth: monthSchema.nullable(),
  endMonth: monthSchema.nullable(),
});
export type RecurringEntry = z.infer<typeof recurringEntrySchema>;

export const createRecurringEntryRequestSchema = z.object({
  name: nameSchema,
  amountCents: centsSchema.refine((value) => value !== 0),
  dayOfMonth: z.number().int().min(1).max(31),
  categoryId: z.uuid().optional(),
  accountId: z.uuid().optional(),
  startMonth: monthSchema.optional(),
  endMonth: monthSchema.optional(),
});
export type CreateRecurringEntryRequest = z.input<typeof createRecurringEntryRequestSchema>;

export const updateRecurringEntryRequestSchema = z.object({
  name: nameSchema.optional(),
  amountCents: centsSchema.refine((value) => value !== 0).optional(),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
  categoryId: z.uuid().nullable().optional(),
  accountId: z.uuid().nullable().optional(),
  startMonth: monthSchema.nullable().optional(),
  endMonth: monthSchema.nullable().optional(),
});
export type UpdateRecurringEntryRequest = z.infer<typeof updateRecurringEntryRequestSchema>;

// --- Cash flow forecast -------------------------------------------------------------------------

export const forecastQuerySchema = z.object({
  days: z.coerce
    .number()
    .int()
    .refine((value) => [30, 60, 90, 180].includes(value))
    .default(90),
});

export const forecastEventSchema = z.object({
  date: dateOnlySchema,
  kind: z.enum(['recurring', 'bill']),
  /** Recurring entry id, or the card account id of a bill. */
  refId: z.string(),
  label: z.string(),
  amountCents: centsSchema,
});
export type ForecastEvent = z.infer<typeof forecastEventSchema>;

export const forecastSchema = z.object({
  today: dateOnlySchema,
  horizonDays: z.number().int(),
  /** Checking, savings and cash accounts the viewer sees. */
  startBalanceCents: centsSchema,
  endBalanceCents: centsSchema,
  lowest: z.object({ date: dateOnlySchema, balanceCents: centsSchema }),
  incomeCents: centsSchema,
  expenseCents: centsSchema,
  points: z.array(z.object({ date: dateOnlySchema, balanceCents: centsSchema })),
  events: z.array(forecastEventSchema),
  /** False until the household marks a recurring entry: the forecast then has only bills. */
  hasRecurring: z.boolean(),
});
export type Forecast = z.infer<typeof forecastSchema>;

// --- Net worth ----------------------------------------------------------------------------------

export const netWorthPointSchema = z.object({
  month: monthSchema,
  assetsCents: centsSchema,
  liabilitiesCents: centsSchema,
  netCents: centsSchema,
});
export type NetWorthPoint = z.infer<typeof netWorthPointSchema>;

export const netWorthSchema = z.object({
  /** Positive balances. */
  assetsCents: centsSchema,
  /** What is owed (cards, loans, overdrafts), positive. */
  liabilitiesCents: centsSchema,
  netCents: centsSchema,
  byType: z.array(
    z.object({ type: accountTypeSchema, assetsCents: centsSchema, liabilitiesCents: centsSchema }),
  ),
  /** Month-end snapshots, oldest first, the current month last. */
  history: z.array(netWorthPointSchema),
});
export type NetWorth = z.infer<typeof netWorthSchema>;
