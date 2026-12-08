import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Job, Queue } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import { parseEnv } from './config/env.js';
import { isHeartbeatFresh } from './system/heartbeat-health.js';
import { HeartbeatScheduler } from './system/heartbeat.scheduler.js';
import { SystemProcessor } from './system/system.processor.js';
import { HEARTBEAT_SCHEDULER_ID, scheduledTimeOf, systemJobs } from './system/system.queue.js';

const heartbeatFile = join(mkdtempSync(join(tmpdir(), 'facilitu-worker-')), 'heartbeat');
const env = parseEnv({
  REDIS_URL: 'redis://localhost:6379',
  DATABASE_URL: 'postgresql://user:secret@localhost:5432/facilitu',
  HEARTBEAT_INTERVAL_MS: '5000',
  HEARTBEAT_FILE: heartbeatFile,
});

describe('parseEnv', () => {
  it('applies defaults and coerces numbers', () => {
    const database = 'postgresql://user:secret@localhost:5432/facilitu';
    expect(parseEnv({ REDIS_URL: 'redis://localhost:6379', DATABASE_URL: database })).toEqual({
      NODE_ENV: 'development',
      REDIS_URL: 'redis://localhost:6379',
      DATABASE_URL: database,
      LOG_LEVEL: 'log',
      LOG_FORMAT: 'json',
      HEARTBEAT_INTERVAL_MS: 60_000,
      HEARTBEAT_FILE: '/tmp/facilitu-worker-heartbeat',
      PLUGGY_API_URL: 'https://api.pluggy.ai',
      SYNC_HISTORY_DAYS: 365,
      SYNC_OVERLAP_DAYS: 7,
      RECONCILE_CRON: '0 6 * * *',
      APP_ORIGIN: 'http://localhost:5173',
      MAIL_TRANSPORT: 'log',
      MAILPIT_URL: 'http://127.0.0.1:8025',
      MAIL_FROM: 'nao-responda@localhost',
    });
    expect(env.HEARTBEAT_INTERVAL_MS).toBe(5000);
  });

  it('rejects a missing or non-Redis URL without printing it', () => {
    expect(() => parseEnv({})).toThrow(/REDIS_URL/);
    expect(() => parseEnv({ REDIS_URL: 'http://user:secret@host' })).toThrow(/REDIS_URL/);
    expect(() => parseEnv({ REDIS_URL: 'http://user:secret@host' })).not.toThrow(/secret/);
  });

  it('derives the sender from the public host when MAIL_FROM is empty', () => {
    expect(
      parseEnv({
        REDIS_URL: 'redis://localhost:6379',
        DATABASE_URL: 'postgresql://user:secret@localhost:5432/facilitu',
        APP_ORIGIN: 'https://app.example.com',
        MAIL_FROM: '',
      }).MAIL_FROM,
    ).toBe('nao-responda@app.example.com');
  });
});

describe('SystemProcessor', () => {
  const processor = new SystemProcessor(env);

  it('measures the delay from the scheduled time to the processing start', async () => {
    // Created at 1000 with a 5000 ms delay: due at 6000, picked up at 6040.
    const job = {
      id: '1',
      name: systemJobs.heartbeat,
      timestamp: 1000,
      opts: { delay: 5000 },
      processedOn: 6040,
    } as Job;
    const result = await processor.process(job);
    expect(result).toEqual({ scheduledFor: 6000, startedAt: 6040, startDelayMs: 40 });
  });

  it('stamps the heartbeat file read by the healthcheck', async () => {
    const job = { id: '2', name: systemJobs.heartbeat, timestamp: 10, processedOn: 20 } as Job;
    await processor.process(job);
    expect(readFileSync(heartbeatFile, 'utf8')).toBe('20');
  });

  it('fails unknown jobs instead of acknowledging them', async () => {
    await expect(processor.process({ name: 'nope' } as Job)).rejects.toThrow(/Unknown system job/);
  });
});

describe('heartbeat health', () => {
  it('computes the scheduled time of delayed and immediate jobs', () => {
    expect(scheduledTimeOf({ timestamp: 100, opts: { delay: 50 } })).toBe(150);
    expect(scheduledTimeOf({ timestamp: 100 })).toBe(100);
  });

  it('is fresh within two intervals plus 30 s of grace', () => {
    expect(isHeartbeatFresh(0, 60_000, 60_000)).toBe(true);
    expect(isHeartbeatFresh(0, 150_000, 60_000)).toBe(true);
    expect(isHeartbeatFresh(0, 150_001, 60_000)).toBe(false);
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
