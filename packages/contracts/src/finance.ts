import { z } from 'zod';

/** Integer cents (ADR 0005): negative = money out, positive = money in. */
export const centsSchema = z.number().int().refine(Number.isSafeInteger);
/** Calendar date, `YYYY-MM-DD`. */
export const dateOnlySchema = z.iso.date();

export const accountTypes = [
  'CHECKING',
  'SAVINGS',
  'CREDIT_CARD',
  'INVESTMENT',
  'LOAN',
  'CASH',
  'OTHER',
] as const;
export const accountTypeSchema = z.enum(accountTypes);
export type AccountType = z.infer<typeof accountTypeSchema>;

export const visibilitySchema = z.enum(['SHARED', 'PRIVATE']);
export type Visibility = z.infer<typeof visibilitySchema>;

export const dataSourceSchema = z.enum(['PROVIDER', 'IMPORT', 'MANUAL']);

export const connectionStatuses = [
  'PENDING',
  'UPDATING',
  'UPDATED',
  'LOGIN_ERROR',
  'OUTDATED',
  'WAITING_USER_INPUT',
  'ERROR',
  'DELETED',
] as const;
export const connectionStatusSchema = z.enum(connectionStatuses);
export type ConnectionStatus = z.infer<typeof connectionStatusSchema>;

// --- Connections and accounts ------------------------------------------------------------------

export const connectionSchema = z.object({
  id: z.uuid(),
  provider: z.string(),
  institutionName: z.string().nullable(),
  institutionImageUrl: z.string().nullable(),
  status: connectionStatusSchema,
  /** Provider status or error code, e.g. USER_AUTHORIZATION_EXPIRED. */
  statusDetail: z.string().nullable(),
  consentExpiresAt: z.iso.datetime().nullable(),
  lastSyncAt: z.iso.datetime().nullable(),
  ownerId: z.uuid(),
  ownerName: z.string(),
  accountCount: z.number().int(),
  createdAt: z.iso.datetime(),
});
export type Connection = z.infer<typeof connectionSchema>;

/** MeuPluggy: the item id copied from the Pluggy dashboard. */
export const createConnectionRequestSchema = z.object({ itemId: z.uuid() });

export const accountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: accountTypeSchema,
  source: dataSourceSchema,
  institutionName: z.string().nullable(),
  number: z.string().nullable(),
  balanceCents: centsSchema,
  balanceUpdatedAt: z.iso.datetime().nullable(),
  creditLimitCents: centsSchema.nullable(),
  availableCreditCents: centsSchema.nullable(),
  closingDay: z.number().int().min(1).max(31).nullable(),
  dueDay: z.number().int().min(1).max(31).nullable(),
  visibility: visibilitySchema,
  ownerId: z.uuid(),
  ownerName: z.string(),
  connectionId: z.uuid().nullable(),
  archived: z.boolean(),
});
export type Account = z.infer<typeof accountSchema>;

const accountNameSchema = z.string().trim().min(1).max(80);
const dayOfMonthSchema = z.number().int().min(1).max(31);

export const createAccountRequestSchema = z.object({
  name: accountNameSchema,
  type: accountTypeSchema,
  balanceCents: centsSchema.default(0),
  visibility: visibilitySchema.default('SHARED'),
  closingDay: dayOfMonthSchema.optional(),
  dueDay: dayOfMonthSchema.optional(),
});
export type CreateAccountRequest = z.input<typeof createAccountRequestSchema>;

export const updateAccountRequestSchema = z.object({
  name: accountNameSchema.optional(),
  /** Only the owner changes visibility. */
  visibility: visibilitySchema.optional(),
  closingDay: dayOfMonthSchema.nullable().optional(),
  dueDay: dayOfMonthSchema.nullable().optional(),
  archived: z.boolean().optional(),
  /** Manual accounts only. */
  balanceCents: centsSchema.optional(),
});
export type UpdateAccountRequest = z.infer<typeof updateAccountRequestSchema>;

// --- Categories and rules -----------------------------------------------------------------------

export const categoryKindSchema = z.enum(['EXPENSE', 'INCOME', 'TRANSFER']);
export type CategoryKind = z.infer<typeof categoryKindSchema>;

export const categorySchema = z.object({
  id: z.uuid(),
  /** System key, translated by clients (`categories:<key>`); null for custom categories. */
  key: z.string().nullable(),
  /** Custom name, or a household's rename of a system category. */
  name: z.string().nullable(),
  parentId: z.uuid().nullable(),
  kind: categoryKindSchema,
  archived: z.boolean(),
});
export type Category = z.infer<typeof categorySchema>;

const categoryNameSchema = z.string().trim().min(1).max(60);

export const createCategoryRequestSchema = z.object({
  name: categoryNameSchema,
  kind: categoryKindSchema,
  parentId: z.uuid().optional(),
});
export const updateCategoryRequestSchema = z.object({
  name: categoryNameSchema.nullable().optional(),
  archived: z.boolean().optional(),
});

export const categoryRuleSchema = z.object({
  id: z.uuid(),
  categoryId: z.uuid(),
  matchText: z.string(),
  accountId: z.uuid().nullable(),
  priority: z.number().int(),
  createdAt: z.iso.datetime(),
});
export type CategoryRule = z.infer<typeof categoryRuleSchema>;

export const createCategoryRuleRequestSchema = z.object({
  matchText: z.string().trim().min(2).max(80),
  categoryId: z.uuid(),
  accountId: z.uuid().optional(),
  /** Also recategorize existing transactions that were not categorized by hand. */
  applyToExisting: z.boolean().default(true),
});
export type CreateCategoryRuleRequest = z.input<typeof createCategoryRuleRequestSchema>;

export const createCategoryRuleResponseSchema = z.object({
  rule: categoryRuleSchema,
  updatedTransactions: z.number().int(),
});

// --- Transactions -------------------------------------------------------------------------------

export const categorySourceSchema = z.enum(['USER', 'RULE', 'MEMORY', 'PROVIDER', 'LLM']);

export const transactionSchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  source: dataSourceSchema,
  date: dateOnlySchema,
  amountCents: centsSchema,
  status: z.enum(['PENDING', 'POSTED']),
  description: z.string(),
  descriptionRaw: z.string(),
  merchantName: z.string().nullable(),
  categoryId: z.uuid().nullable(),
  categorySource: categorySourceSchema.nullable(),
  notes: z.string().nullable(),
  tags: z.array(z.string()),
  ignored: z.boolean(),
  /** null until reviewed; false = reviewed, not deductible. */
  taxDeductible: z.boolean().nullable(),
  spentById: z.uuid().nullable(),
  transferPairId: z.uuid().nullable(),
  parentId: z.uuid().nullable(),
  isSplit: z.boolean(),
  installmentNumber: z.number().int().nullable(),
  totalInstallments: z.number().int().nullable(),
});
export type Transaction = z.infer<typeof transactionSchema>;

const booleanQuery = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true')
  .optional();

/** Query string of `GET /transactions` and its exports (`export.csv`, `export.xlsx`). */
/** One value or several joined by commas ("a,b"): any of them matches. */
function listQuery<T extends z.ZodType<string, string>>(item: T) {
  return z
    .string()
    .max(2000)
    .transform((value) => value.split(',').filter(Boolean))
    .pipe(z.array(item).min(1).max(50))
    .optional();
}

export const transactionQuerySchema = z.object({
  from: dateOnlySchema.optional(),
  to: dateOnlySchema.optional(),
  /** Account ids, comma separated. */
  accountId: listQuery(z.uuid()),
  /** Category ids, comma separated; `none` stands for uncategorized. */
  categoryId: listQuery(z.union([z.uuid(), z.literal('none')])),
  spentById: z.uuid().optional(),
  tag: z.string().trim().min(1).max(40).optional(),
  q: z.string().trim().min(1).max(80).optional(),
  direction: z.enum(['in', 'out']).optional(),
  includeIgnored: booleanQuery,
  /** Transfers between own accounts are hidden by default, like in the totals. */
  includeTransfers: booleanQuery,
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
/** What clients pass to list or export transactions; serialized into the query string. */
export interface TransactionQuery {
  from?: string | undefined;
  to?: string | undefined;
  /** One account id or several joined by commas. */
  accountId?: string | undefined;
  /** One category id (or `none`) or several joined by commas. */
  categoryId?: string | undefined;
  spentById?: string | undefined;
  tag?: string | undefined;
  q?: string | undefined;
  direction?: 'in' | 'out' | undefined;
  includeIgnored?: boolean | undefined;
  includeTransfers?: boolean | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export const transactionPageSchema = z.object({
  items: z.array(transactionSchema),
  nextCursor: z.string().nullable(),
  /** Over every row matching the filters (not only this page), without transfers and ignored. */
  totals: z.object({ inCents: centsSchema, outCents: centsSchema, count: z.number().int() }),
});
export type TransactionPage = z.infer<typeof transactionPageSchema>;

const tagSchema = z.string().trim().min(1).max(40);
const notesSchema = z.string().trim().max(500);

export const updateTransactionRequestSchema = z.object({
  /** Account, date and amount change only on typed or imported rows that are not split. */
  accountId: z.uuid().optional(),
  date: dateOnlySchema.optional(),
  amountCents: centsSchema.refine((value) => value !== 0).optional(),
  categoryId: z.uuid().nullable().optional(),
  description: z.string().trim().min(1).max(120).optional(),
  notes: notesSchema.nullable().optional(),
  tags: z.array(tagSchema).max(20).optional(),
  ignored: z.boolean().optional(),
  taxDeductible: z.boolean().nullable().optional(),
  spentById: z.uuid().nullable().optional(),
  /** When the category changes, remember it for this merchant (default) or not. */
  rememberMerchant: z.boolean().default(true),
  /**
   * Takes the category the row already has, set automatically, as the member's own choice. A
   * category sent back unchanged is not one: the forms always send it.
   */
  confirmCategory: z.boolean().optional(),
});
export type UpdateTransactionRequest = z.input<typeof updateTransactionRequestSchema>;

export const bulkUpdateTransactionsRequestSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(500),
  patch: z
    .object({
      categoryId: z.uuid().nullable().optional(),
      ignored: z.boolean().optional(),
      taxDeductible: z.boolean().nullable().optional(),
      spentById: z.uuid().nullable().optional(),
      addTags: z.array(tagSchema).max(20).optional(),
    })
    .refine((patch) => Object.values(patch).some((value) => value !== undefined)),
});
export type BulkUpdateTransactionsRequest = z.input<typeof bulkUpdateTransactionsRequestSchema>;

export const bulkUpdateResponseSchema = z.object({ updated: z.number().int() });

export const splitTransactionRequestSchema = z.object({
  parts: z
    .array(
      z.object({
        amountCents: centsSchema,
        categoryId: z.uuid().nullable().optional(),
        description: z.string().trim().min(1).max(120).optional(),
      }),
    )
    .min(2)
    .max(20),
});
export type SplitTransactionRequest = z.input<typeof splitTransactionRequestSchema>;

export const createTransactionRequestSchema = z.object({
  accountId: z.uuid(),
  date: dateOnlySchema,
  amountCents: centsSchema.refine((value) => value !== 0),
  description: z.string().trim().min(1).max(120),
  categoryId: z.uuid().optional(),
  notes: notesSchema.optional(),
  tags: z.array(tagSchema).max(20).optional(),
  ignored: z.boolean().optional(),
  taxDeductible: z.boolean().nullable().optional(),
  /** Who spent it; the author when left out. */
  spentById: z.uuid().nullable().optional(),
});
export type CreateTransactionRequest = z.input<typeof createTransactionRequestSchema>;

// --- Imports ------------------------------------------------------------------------------------

export const importProblemSchema = z.object({
  line: z.number().int(),
  code: z.enum(['INVALID_DATE', 'INVALID_AMOUNT', 'MISSING_DESCRIPTION']),
});

export const importBatchSchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  fileName: z.string(),
  format: z.enum(['OFX', 'CSV']),
  totalRows: z.number().int(),
  importedRows: z.number().int(),
  duplicateRows: z.number().int(),
  createdAt: z.iso.datetime(),
});
export type ImportBatch = z.infer<typeof importBatchSchema>;

export const importResultSchema = z.object({
  batch: importBatchSchema,
  problems: z.array(importProblemSchema),
});
export type ImportResult = z.infer<typeof importResultSchema>;

/** Multipart fields of `POST /imports`, next to the `file` part. */
export const importRequestFieldsSchema = z.object({
  accountId: z.uuid(),
  /** Flip signs (card CSVs that list purchases as positive). Defaults to true on card accounts. */
  invertAmounts: booleanQuery,
});

/** Largest statement file the API accepts. */
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
