import { Logger, type Provider } from '@nestjs/common';
import type { PrismaClient } from '@facilitu/db';

import type { Env } from '../config/env.js';
import { WORKER_CONFIG } from '../config/config.module.js';
import { createWebPushSender } from './web-push.js';
import { DB } from '../db/db.module.js';

export const PUSH_SENDER = Symbol('PUSH_SENDER');

export interface PushMessage {
  /** Expo push token, or the push service endpoint of a browser. */
  to: string;
  title: string;
  body: string;
  /** Screen the app opens when the message is tapped. */
  url: string;
  /** Present for browsers: the keys their message is encrypted to. */
  webKeys?: { p256dh: string; auth: string };
}

export interface PushSender {
  /** Returns the tokens Expo says no longer reach a device, for the caller to forget. */
  send(messages: readonly PushMessage[]): Promise<{ invalidTokens: string[] }>;
}

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
/** Expo's limit per request. */
const BATCH_SIZE = 100;
const TIMEOUT_MS = 10_000;

interface Ticket {
  status?: string;
  details?: { error?: string };
}

/**
 * Expo Push Service over plain fetch, like the Resend mailer. Tickets report a dead token right
 * away only in some cases; the rest would need a receipts poll, which this does not do: a stale
 * token costs one failed delivery per alert until the phone registers again.
 */
export function createExpoPushSender(fetchImpl: typeof fetch = fetch): PushSender {
  return {
    async send(messages) {
      const invalidTokens: string[] = [];
      for (let start = 0; start < messages.length; start += BATCH_SIZE) {
        const batch = messages.slice(start, start + BATCH_SIZE);
        const response = await fetchImpl(EXPO_PUSH_URL, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify(
            batch.map((message) => ({
              to: message.to,
              title: message.title,
              body: message.body,
              data: { url: message.url },
              sound: 'default',
              priority: 'high',
              channelId: 'alerts',
            })),
          ),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`Expo answered ${String(response.status)}`);
        const { data } = (await response.json()) as { data?: Ticket[] };
        data?.forEach((ticket, index) => {
          const token = batch[index]?.to;
          if (
            token &&
            ticket.status === 'error' &&
            ticket.details?.error === 'DeviceNotRegistered'
          ) {
            invalidTokens.push(token);
          }
        });
      }
      return { invalidTokens };
    },
  };
}

/**
 * Phones go through Expo and browsers straight to their push service. Either side failing leaves
 * the other's messages, and the dead tokens it found, intact.
 */
export function createPushSender(
  expo: PushSender,
  web: PushSender | null,
  logger: Pick<Logger, 'warn'> = new Logger('Push'),
): PushSender {
  return {
    async send(messages) {
      const results = await Promise.allSettled([
        expo.send(messages.filter((message) => !message.webKeys)),
        // Without VAPID keys the browsers wait: their subscriptions work again if the keys return.
        web?.send(messages.filter((message) => message.webKeys)) ?? { invalidTokens: [] },
      ]);
      const invalidTokens: string[] = [];
      for (const result of results) {
        if (result.status === 'fulfilled') invalidTokens.push(...result.value.invalidTokens);
        else {
          const reason: unknown = result.reason;
          logger.warn(`Push not sent: ${reason instanceof Error ? reason.message : 'unknown'}`);
        }
      }
      return { invalidTokens };
    },
  };
}

export const pushSenderProvider: Provider<PushSender> = {
  provide: PUSH_SENDER,
  inject: [WORKER_CONFIG, DB],
  useFactory: (config: Env, db: PrismaClient) =>
    createPushSender(
      createExpoPushSender(),
      config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY
        ? createWebPushSender(
            {
              publicKey: config.VAPID_PUBLIC_KEY,
              privateKey: config.VAPID_PRIVATE_KEY,
              subject: config.APP_ORIGIN,
            },
            fetch,
            new Logger('WebPush'),
            (accepted) => {
              if (!accepted)
                void db.instanceEvent
                  .create({
                    data: { type: 'notification', result: 'failed', code: 'push_delivery' },
                  })
                  .catch(() => undefined);
            },
          )
        : null,
    ),
};
