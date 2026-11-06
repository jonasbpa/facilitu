import { createDbClient, type PrismaClient } from '@facilitoo/db';
import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';

import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';

/** Injection token for the Prisma client. */
export const DB = Symbol('DB');

@Global()
@Module({
  providers: [
    {
      provide: DB,
      inject: [WORKER_CONFIG],
      useFactory: (config: Env): PrismaClient => createDbClient(config.DATABASE_URL),
    },
  ],
  exports: [DB],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.$disconnect();
  }
}
