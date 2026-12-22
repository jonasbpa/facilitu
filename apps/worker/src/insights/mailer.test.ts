import type { PrismaClient } from '@facilitu/db';
import type { Mailer } from '@facilitu/mail';
import type { FactoryProvider } from '@nestjs/common';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Env } from '../config/env.js';
import { mailerProvider } from './mailer.js';

const env = {
  MAIL_TRANSPORT: 'resend',
  MAIL_FROM: 'app@example.test',
  RESEND_API_KEY: 'fixture-only',
} as Env;

const post = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', post);
  post.mockReset().mockImplementation(() => Promise.resolve(Response.json({})));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function send(findUnique: () => Promise<unknown>): Promise<boolean> {
  const db = {
    instanceSettings: { findUnique },
    instanceEvent: { create: () => Promise.reject(new Error('database down')) },
  } as unknown as PrismaClient;
  const mailer = (mailerProvider as FactoryProvider<Mailer>).useFactory(env, db) as Mailer;
  const sending = mailer.send({ to: 'person@example.test', subject: 'x', text: 'x' }, 'alerts');
  await vi.runAllTimersAsync();
  return sending;
}

it('reads the settings again when the database fails for a moment', async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error('closed')).mockResolvedValue(null);
  expect(await send(read)).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledOnce();
});

it('sends with the server configuration when the settings stay unreadable', async () => {
  expect(await send(() => Promise.reject(new Error('closed')))).toBe(true);
  expect(post).toHaveBeenCalledOnce();
});

it('never sends again after the provider was contacted', async () => {
  post.mockImplementation(() => Promise.reject(new Error('timeout')));
  expect(await send(() => Promise.resolve(null))).toBe(false);
  expect(post).toHaveBeenCalledOnce();
});
