import type { Provider } from '@nestjs/common';

export const PUSH_SENDER = Symbol('PUSH_SENDER');

export interface PushMessage {
  /** Expo push token. */
  to: string;
  title: string;
  body: string;
  /** Screen the app opens when the message is tapped. */
  url: string;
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

export const pushSenderProvider: Provider<PushSender> = {
  provide: PUSH_SENDER,
  useFactory: () => createExpoPushSender(),
};
