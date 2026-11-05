import { z } from 'zod';

/** `GET /api/health`: liveness. Answers without touching any dependency. */
export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  timestamp: z.iso.datetime(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const dependencyCheckSchema = z.object({
  status: z.enum(['up', 'down']),
  latencyMs: z.number().nonnegative(),
});
export type DependencyCheck = z.infer<typeof dependencyCheckSchema>;

/**
 * `GET /api/health/ready`: readiness. Status 200 with `ready` when every dependency answers,
 * 503 with `unavailable` otherwise; the body has the same shape in both cases.
 */
export const readinessResponseSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  timestamp: z.iso.datetime(),
  checks: z.object({
    database: dependencyCheckSchema,
    redis: dependencyCheckSchema,
  }),
});
export type ReadinessResponse = z.infer<typeof readinessResponseSchema>;
