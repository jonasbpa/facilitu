import type { PrismaClient } from '@facilitu/db';
import { monthOf, todayIn } from '@facilitu/domain';
import { Inject, Injectable } from '@nestjs/common';

import { DB } from '../db/db.module.js';

/**
 * Month-end balances for the net worth history (Phase 6). Runs daily, so the current month
 * always holds the latest balance and becomes the month-end value once the month turns.
 * A system job: it writes every workspace's accounts as the table owner.
 */
@Injectable()
export class SnapshotService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  async snapshotBalances(now = new Date()): Promise<number> {
    const month = monthOf(todayIn('America/Sao_Paulo', now));
    return this.db.$executeRaw`
      INSERT INTO "BalanceSnapshot" ("id", "workspaceId", "accountId", "month", "balanceCents", "takenAt")
      SELECT gen_random_uuid(), a."workspaceId", a."id", ${month}, a."balanceCents", ${now}
      FROM "Account" a
      WHERE a."archivedAt" IS NULL
      ON CONFLICT ("accountId", "month")
      DO UPDATE SET "balanceCents" = EXCLUDED."balanceCents", "takenAt" = EXCLUDED."takenAt"`;
  }
}
