import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  createDbAdapter,
  PrismaClient,
  type TenantScope,
  type TenantTransactionOptions,
  type Tx,
  withTenant,
} from '@facilitoo/db';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';

/**
 * Prisma client over the node-postgres driver adapter. Finance data is only read and written
 * through `tenant()`, which applies row-level security (ADR 0004).
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor(@Inject(APP_CONFIG) config: Env) {
    super({ adapter: createDbAdapter(config.DATABASE_URL) });
  }

  async onModuleInit(): Promise<void> {
    // Do not block boot on the database: liveness must answer and readiness reports the outage.
    try {
      await this.$connect();
    } catch (error) {
      this.logger.warn(
        `Database not reachable at startup, readiness will report it: ${String(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /** Runs `run` scoped to one workspace and viewer; see `withTenant` in @facilitoo/db. */
  tenant<T>(
    scope: TenantScope,
    run: (tx: Tx) => Promise<T>,
    options?: TenantTransactionOptions,
  ): Promise<T> {
    return withTenant(this, scope, run, options);
  }

  /** Round trip used by readiness. */
  async ping(): Promise<void> {
    await this.$queryRaw`SELECT 1`;
  }
}
