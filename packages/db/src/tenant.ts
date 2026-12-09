import type { Prisma, PrismaClient } from './generated/prisma/client.js';

/**
 * Non-superuser role every tenant transaction switches to, so PostgreSQL row-level security
 * applies even when the connection itself logs in as the database owner (superusers and table
 * owners bypass RLS). Created by the first migration.
 */
export const APP_ROLE = 'facilitu_app';

export type Tx = Prisma.TransactionClient;

export interface TenantScope {
  workspaceId: string;
  /**
   * The member reading or writing. Private accounts of other members are invisible to them,
   * including in totals. `null` is for system jobs (sync, imports run by the worker), which see
   * every account of the workspace.
   */
  userId: string | null;
}

export interface TenantTransactionOptions {
  /** Milliseconds the callback may run; long syncs raise it. */
  timeout?: number;
  maxWait?: number;
}

/**
 * Runs `run` in a transaction scoped to one workspace (ADR 0004): it switches to the
 * `facilitu_app` role and sets `app.workspace_id` / `app.user_id` with transaction-local
 * `set_config`, which is safe with connection pooling. RLS then rejects every row outside the
 * workspace and hides other members' private accounts and their transactions.
 *
 * Queries inside still filter by `workspaceId` explicitly; RLS is the second wall.
 */
export async function withTenant<T>(
  db: PrismaClient,
  scope: TenantScope,
  run: (tx: Tx) => Promise<T>,
  { timeout = 15_000, maxWait = 5_000 }: TenantTransactionOptions = {},
): Promise<T> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE ${APP_ROLE}`);
      await tx.$queryRaw`SELECT set_config('app.workspace_id', ${scope.workspaceId}, true), set_config('app.user_id', ${scope.userId ?? ''}, true)`;
      return run(tx);
    },
    { timeout, maxWait },
  );
}

/**
 * Runs `run` inside a tenant transaction as the system (every account of the workspace visible),
 * then gives the member's scope back. Only for bookkeeping a member's own change requires
 * across accounts they cannot see (a pair with another member's private card); nothing it
 * reads may be returned to the member.
 */
export async function asSystem<T>(tx: Tx, run: () => Promise<T>): Promise<T> {
  const [setting] = await tx.$queryRaw<{ user_id: string }[]>`
    SELECT coalesce(current_setting('app.user_id', true), '') AS user_id`;
  await tx.$queryRaw`SELECT set_config('app.user_id', '', true)`;
  // On a failure the transaction is aborted and rolled back as a whole, the setting with it.
  const result = await run();
  await tx.$queryRaw`SELECT set_config('app.user_id', ${setting?.user_id ?? ''}, true)`;
  return result;
}
