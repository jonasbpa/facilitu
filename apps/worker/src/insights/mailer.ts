import { createMailer, type Mailer } from '@facilitu/mail';
import type { PrismaClient } from '@facilitu/db';
import { readInstanceConfig, resolveInstanceConfig } from '@facilitu/llm';
import { Logger, type Provider } from '@nestjs/common';

import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DB } from '../db/db.module.js';

export const MAILER = Symbol('MAILER');

/** Email delivery for alert digests and monthly reports (same transports as the api). */
export const mailerProvider: Provider<Mailer> = {
  provide: MAILER,
  inject: [WORKER_CONFIG, DB],
  useFactory: (config: Env, db: PrismaClient) => ({
    async send(mail, tag) {
      try {
        const logger = new Logger('Mailer');
        const saved = await readInstanceConfig(
          async () => {
            const row = await db.instanceSettings.findUnique({
              where: { id: 1 },
              select: { resend: true },
            });
            return row?.resend;
          },
          () => logger.warn('Saved email settings unavailable; using the server configuration'),
        );
        const { source, value } = resolveInstanceConfig(
          'resend',
          saved,
          config.INSTANCE_CONFIG_KEY,
        );
        const transport =
          source === 'saved' ? 'resend' : source === 'unreadable' ? 'log' : config.MAIL_TRANSPORT;
        const sent = await createMailer({
          transport,
          from: value?.from ?? config.MAIL_FROM,
          mailpitUrl: config.MAILPIT_URL,
          resendApiKey: value?.apiKey ?? config.RESEND_API_KEY,
          logger,
        }).send(mail, tag);
        if (!sent && transport !== 'log')
          await db.instanceEvent
            .create({ data: { type: 'notification', result: 'failed', code: 'mail_delivery' } })
            .catch(() => undefined);
        return sent;
      } catch {
        return false;
      }
    },
  }),
};
