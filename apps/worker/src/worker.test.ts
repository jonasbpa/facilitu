import type { Job, Queue } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import { parseEnv } from './config/env';
import { HeartbeatScheduler } from './system/heartbeat.scheduler';
import { SystemProcessor } from './system/system.processor';
import { HEARTBEAT_SCHEDULER_ID, systemJobs } from './system/system.queue';

const env = parseEnv({ REDIS_URL: 'redis://localhost:6379', HEARTBEAT_INTERVAL_MS: '5000' });

describe('parseEnv', () => {
  it('applies defaults and coerces numbers', () => {
    expect(parseEnv({ REDIS_URL: 'redis://localhost:6379' })).toEqual({
      NODE_ENV: 'development',
      REDIS_URL: 'redis://localhost:6379',
      LOG_LEVEL: 'log',
      LOG_FORMAT: 'json',
      HEARTBEAT_INTERVAL_MS: 60_000,
    });
    expect(env.HEARTBEAT_INTERVAL_MS).toBe(5000);
  });

  it('rejects a missing or non-Redis URL without printing it', () => {
    expect(() => parseEnv({})).toThrow(/REDIS_URL/);
    expect(() => parseEnv({ REDIS_URL: 'http://user:secret@host' })).toThrow(/REDIS_URL/);
    expect(() => parseEnv({ REDIS_URL: 'http://user:secret@host' })).not.toThrow(/secret/);
  });
});

describe('SystemProcessor', () => {
  const processor = new SystemProcessor();

  it('processes heartbeats', async () => {
    const job = { id: '1', name: systemJobs.heartbeat, timestamp: Date.now() - 10 } as Job;
    const result = await processor.process(job);
    expect(result.enqueuedAt).toBe(job.timestamp);
    expect(result.processedAt).toBeGreaterThanOrEqual(job.timestamp);
  });

  it('fails unknown jobs instead of acknowledging them', async () => {
    await expect(processor.process({ name: 'nope' } as Job)).rejects.toThrow(/Unknown system job/);
  });
});

describe('HeartbeatScheduler', () => {
  it('upserts one repeating heartbeat scheduler', async () => {
    const upsertJobScheduler = vi.fn(() => Promise.resolve());
    const scheduler = new HeartbeatScheduler(
      { upsertJobScheduler, on: vi.fn() } as unknown as Queue,
      env,
    );
    await scheduler.schedule();
    expect(upsertJobScheduler).toHaveBeenCalledWith(
      HEARTBEAT_SCHEDULER_ID,
      { every: 5000 },
      expect.objectContaining({ name: systemJobs.heartbeat }),
    );
  });

  it('does not block boot when Redis is unreachable', () => {
    const upsertJobScheduler = vi.fn(() => new Promise<void>(() => undefined));
    const scheduler = new HeartbeatScheduler(
      { upsertJobScheduler, on: vi.fn() } as unknown as Queue,
      env,
    );
    expect(scheduler.onApplicationBootstrap()).toBeUndefined();
    expect(upsertJobScheduler).toHaveBeenCalledOnce();
  });
});
