import type { DependencyCheck, HealthResponse, ReadinessResponse } from '@facilitoo/contracts';
import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';

/**
 * A dependency that does not answer within this window counts as down. Checks run in parallel,
 * so readiness answers within about this time even when everything hangs.
 */
export const CHECK_TIMEOUT_MS = 500;

async function check(
  run: () => Promise<void>,
  onError: (error: unknown) => void,
): Promise<DependencyCheck> {
  const startedAt = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`timed out after ${String(CHECK_TIMEOUT_MS)} ms`));
        }, CHECK_TIMEOUT_MS);
      }),
    ]);
    return { status: 'up', latencyMs: Math.round(performance.now() - startedAt) } as const;
  } catch (error) {
    onError(error);
    return { status: 'down', latencyMs: Math.round(performance.now() - startedAt) } as const;
  } finally {
    clearTimeout(timer);
  }
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  liveness(): HealthResponse {
    return { status: 'ok', timestamp: new Date().toISOString() };
  }

  async readiness(): Promise<ReadinessResponse> {
    const report = (name: string) => (error: unknown) => {
      this.logger.warn(`Readiness check failed for ${name}: ${String(error)}`);
    };
    const [database, redis] = await Promise.all([
      check(() => this.prisma.ping(), report('database')),
      check(() => this.redis.ping(), report('redis')),
    ]);
    const ready = database.status === 'up' && redis.status === 'up';
    return {
      status: ready ? 'ready' : 'unavailable',
      timestamp: new Date().toISOString(),
      checks: { database, redis },
    };
  }
}
