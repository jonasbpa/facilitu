import { z } from 'zod';

import { monthSchema } from './cards.js';
import { centsSchema, dateOnlySchema, transactionSchema } from './finance.js';
import { budgetOverviewSchema } from './planning.js';

const flowSchema = z.object({ inCents: centsSchema, outCents: centsSchema });

/** An inclusive span of calendar dates. */
export const dateRangeSchema = z.object({ from: dateOnlySchema, to: dateOnlySchema });
export type DateRange = z.infer<typeof dateRangeSchema>;

export const monthSummarySchema = z.object({
  /** The last month of the period (the month itself for the monthly views). */
  month: monthSchema,
  period: dateRangeSchema,
  /** The span of the same size right before, which `previous` covers. */
  previousPeriod: dateRangeSchema,
  inCents: centsSchema,
  outCents: centsSchema,
  byCategory: z.array(z.object({ categoryId: z.uuid().nullable(), outCents: centsSchema })),
  byPerson: z.array(z.object({ userId: z.uuid(), outCents: centsSchema })),
  byCard: z.array(z.object({ accountId: z.uuid(), outCents: centsSchema })),
  topMerchants: z.array(
    z.object({
      merchantKey: z.string(),
      description: z.string(),
      outCents: centsSchema,
      count: z.number().int(),
    }),
  ),
  previous: flowSchema,
  previousByCategory: z.array(z.object({ categoryId: z.uuid().nullable(), outCents: centsSchema })),
  /** At least the 12 months ending at `month` (more for longer periods), oldest first. */
  trend: z.array(flowSchema.extend({ month: monthSchema })),
});
export type MonthSummary = z.infer<typeof monthSummarySchema>;

/** Five years of days: the longest period the reports accept. */
const MAX_PERIOD_DAYS = 5 * 366;
const DAY_MS = 86_400_000;

/**
 * The period a report covers: `from` and `to` (both or neither), else a whole `year`, else a
 * `month`; the current month when nothing is given.
 */
export const periodQuerySchema = z
  .object({
    month: monthSchema.optional(),
    year: z.coerce.number().int().min(2000).max(2100).optional(),
    from: dateOnlySchema.optional(),
    to: dateOnlySchema.optional(),
  })
  .refine((query) => (query.from === undefined) === (query.to === undefined), {
    path: ['to'],
  })
  .refine(
    (query) => {
      if (!query.from || !query.to) return true;
      const days = (Date.parse(query.to) - Date.parse(query.from)) / DAY_MS;
      return days >= 0 && days < MAX_PERIOD_DAYS;
    },
    { path: ['to'] },
  );
export type PeriodQuery = z.infer<typeof periodQuerySchema>;

export const feeKindSchema = z.enum(['IOF', 'INTEREST', 'LATE_FEE', 'ANNUAL_FEE', 'BANK_FEE']);
export type FeeKind = z.infer<typeof feeKindSchema>;

/** The monthly report page (and the email summary, which links to it). */
export const monthlyReportSchema = z.object({
  summary: monthSummarySchema,
  /** Budgets are monthly: only when the period is exactly one month. */
  budgets: budgetOverviewSchema.nullable(),
  /** Fees, interest and IOF paid in the period, per kind. */
  fees: z.array(
    z.object({ kind: feeKindSchema, totalCents: centsSchema, count: z.number().int() }),
  ),
});
export type MonthlyReport = z.infer<typeof monthlyReportSchema>;

// --- IRPF helper --------------------------------------------------------------------------------

export const irpfQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});

export const irpfSchema = z.object({
  year: z.number().int(),
  totalCents: centsSchema,
  byCategory: z.array(
    z.object({ categoryId: z.uuid().nullable(), totalCents: centsSchema, count: z.number().int() }),
  ),
  /** Expenses marked tax-deductible, newest first. */
  items: z.array(transactionSchema),
  /** Health and education expenses not marked yet: likely deductible, the person decides. */
  candidates: z.array(transactionSchema),
});
export type Irpf = z.infer<typeof irpfSchema>;

// --- Notifications ------------------------------------------------------------------------------

export const notificationKinds = [
  'BUDGET_WARNING',
  'BUDGET_EXCEEDED',
  'DUPLICATE_CHARGE',
  'PRICE_INCREASE',
  'FEE_CHARGED',
  'BILL_DUE',
  'CONSENT_EXPIRING',
] as const;
export const notificationKindSchema = z.enum(notificationKinds);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

/** Values a notification's sentence interpolates; amounts in cents, dates `YYYY-MM-DD`. */
export const notificationParamsSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.null()]),
);
export type NotificationParams = z.infer<typeof notificationParamsSchema>;

export const notificationSchema = z.object({
  id: z.uuid(),
  kind: notificationKindSchema,
  params: notificationParamsSchema,
  read: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type Notification = z.infer<typeof notificationSchema>;

export const notificationsResponseSchema = z.object({
  items: z.array(notificationSchema),
  unreadCount: z.number().int(),
});
export type NotificationsResponse = z.infer<typeof notificationsResponseSchema>;

/** Marks these notifications read, or all of them when `ids` is absent. */
export const markNotificationsReadRequestSchema = z.object({
  ids: z.array(z.uuid()).max(200).optional(),
});

export const preferencesSchema = z.object({
  notifyByEmail: z.boolean(),
  monthlyReportEmail: z.boolean(),
  notifyByPush: z.boolean(),
});
export type Preferences = z.infer<typeof preferencesSchema>;
export const updatePreferencesRequestSchema = preferencesSchema.partial();

/** A phone asking for push alerts, with the token Expo gave it. */
export const pushDeviceRequestSchema = z.object({
  token: z
    .string()
    .max(200)
    .regex(/^Expo(nent)?PushToken\[[^\]]+\]$/),
  platform: z.enum(['android', 'ios']),
});
export type PushDeviceRequest = z.infer<typeof pushDeviceRequestSchema>;

const WEB_PUSH_HOSTS = ['web.push.apple.com', 'fcm.googleapis.com'];
const WEB_PUSH_HOST_SUFFIXES = [
  '.push.apple.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
];

/**
 * The worker posts to whatever endpoint a browser hands over, so only the push services of the
 * major browsers are accepted: anything else would let a member aim the worker at internal hosts.
 */
export function isWebPushEndpoint(value: string): boolean {
  // Only host characters before the path, so no port, credentials or backslash tricks get through.
  const hostname = /^https:\/\/([a-z0-9.-]+)\/[^\s\\]*$/.exec(value)?.[1];
  if (!hostname) return false;
  return (
    WEB_PUSH_HOSTS.includes(hostname) ||
    WEB_PUSH_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  );
}

const base64url = /^[A-Za-z0-9_-]+$/;

/** A browser asking for push alerts: what `PushSubscription.toJSON()` gives. */
export const webPushSubscriptionRequestSchema = z.object({
  endpoint: z.string().max(2048).refine(isWebPushEndpoint),
  keys: z.object({
    // An uncompressed P-256 point and a 16-byte secret.
    p256dh: z.string().length(87).regex(base64url),
    auth: z.string().length(22).regex(base64url),
  }),
});
export type WebPushSubscriptionRequest = z.infer<typeof webPushSubscriptionRequestSchema>;

/** Null when the server has no VAPID keys: browsers cannot subscribe, so the option is hidden. */
export const webPushKeyResponseSchema = z.object({ publicKey: z.string().nullable() });
