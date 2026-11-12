import { z } from 'zod';

/**
 * The period in a page's URL: `month=2026-11`, `year=2026`, or `from`/`to` dates. Read with
 * `periodFromSearch` and written with `periodToSearch` (`@facilitu/domain`).
 */
export const periodSearchSchema = {
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
};
