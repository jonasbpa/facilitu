import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Env } from '../config/env.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { MailService } from './mail.service.js';

const env = {
  MAIL_TRANSPORT: 'resend',
  MAIL_FROM: 'app@example.test',
  RESEND_API_KEY: 'fixture-only',
} as Env;
const message = {
  template: 'resetPassword',
  to: 'person@example.test',
  name: 'Ana',
  url: 'https://app.example.test/reset-password?token=x',
} as const;

function setup(findUnique: () => Promise<unknown>) {
  const read = vi.fn(findUnique);
  const recorded = vi.fn(() => Promise.reject(new Error('database down')));
  const prisma = { instanceSettings: { findUnique: read }, instanceEvent: { create: recorded } };
  return { read, mail: new MailService(env, prisma as unknown as PrismaService) };
}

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

async function send(mail: MailService) {
  const sending = mail.send(message);
  await vi.runAllTimersAsync();
  await sending;
}

it('reads the settings again when the database fails for a moment', async () => {
  const { mail, read } = setup(
    vi.fn().mockRejectedValueOnce(new Error('closed')).mockResolvedValue(null),
  );
  await send(mail);
  expect(read).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledOnce();
});

it('sends with the server configuration when the settings stay unreadable', async () => {
  const { mail } = setup(() => Promise.reject(new Error('closed')));
  await send(mail);
  expect(post).toHaveBeenCalledOnce();
});

it('never sends again after the provider was contacted', async () => {
  post.mockImplementation(() => Promise.reject(new Error('timeout')));
  const { mail } = setup(() => Promise.resolve(null));
  await send(mail);
  expect(post).toHaveBeenCalledOnce();
});
