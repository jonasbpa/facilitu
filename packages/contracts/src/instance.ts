import { z } from 'zod';

const credential = z.string().trim().min(1).max(1024);
export const instanceSettingsRequestSchema = z
  .strictObject({
    pluggy: z
      .strictObject({
        clientId: credential,
        clientSecret: credential,
        webhookSecret: credential.optional(),
      })
      .nullable()
      .optional(),
    resend: z.strictObject({ apiKey: credential, from: z.email() }).nullable().optional(),
  })
  .refine((value) => value.pluggy !== undefined || value.resend !== undefined);

export const updateScheduleSchema = z.strictObject({
  autoUpdate: z.boolean(),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
});

const source = z.enum(['environment', 'saved', 'unreadable', 'unset']);
export const operationTypes = [
  'update',
  'backup',
  'sync',
  'webhook',
  'notification',
  'admin',
] as const;
export const operationResults = ['started', 'succeeded', 'failed', 'blocked'] as const;
export const operationFiltersSchema = z.strictObject({
  type: z.enum(operationTypes).optional(),
  result: z.enum(operationResults).optional(),
});

export const updaterStatusSchema = z.object({
  phase: z.string().max(40),
  result: z.enum(operationResults).optional(),
  version: z.string().max(40),
  nextVersion: z.string().max(40).optional(),
  releaseNotes: z.string().max(24_000).optional(),
  timezone: z.string().max(100),
  nextRun: z.iso.datetime().nullable(),
  lastBackup: z.iso.datetime().nullable(),
  backupReady: z.boolean().optional(),
  diskFreeBytes: z.number().int().nonnegative(),
  recovery: z.array(
    z.object({
      kind: z.enum(['previous', 'failed', 'replaced', 'retained']),
      version: z.string().max(40),
      /** Names the copy in the host commands. Absent once its deletion started. */
      id: z.string().max(32).optional(),
      since: z.iso.datetime().optional(),
    }),
  ),
  hostFilesOutdated: z.boolean().optional(),
  livePath: z
    .string()
    .regex(/^\/\.facilitu\/live\/[a-f0-9]{48}\/events\.json$/)
    .optional(),
});

export const instanceStatusSchema = z.object({
  version: z.string().nullable(),
  diskFreeBytes: z.number().nonnegative().nullable(),
  lastSync: z.iso.datetime().nullable(),
  canSaveSecrets: z.boolean(),
  pluggy: source,
  resend: source,
  webhookUrl: z.url(),
  webhookConfigured: z.boolean(),
  schedule: updateScheduleSchema.nullable(),
  updateRequested: z.boolean(),
  updater: updaterStatusSchema.nullable(),
});

export const operationalEventsSchema = z.array(
  z.object({
    id: z.string(),
    type: z.enum(operationTypes),
    result: z.enum(operationResults),
    code: z.string(),
    createdAt: z.iso.datetime(),
    fromVersion: z.string().nullable(),
    toVersion: z.string().nullable(),
    trigger: z.enum(['automatic', 'manual']).nullable(),
  }),
);

export type InstanceSettingsRequest = z.infer<typeof instanceSettingsRequestSchema>;
export type UpdateSchedule = z.infer<typeof updateScheduleSchema>;
export type InstanceStatus = z.infer<typeof instanceStatusSchema>;
export type OperationalEvent = z.infer<typeof operationalEventsSchema>[number];
export type OperationFilters = z.infer<typeof operationFiltersSchema>;
