import { createMailer, type Mailer } from '@facilitu/mail';
import { Logger, type Provider } from '@nestjs/common';

import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';

export const MAILER = Symbol('MAILER');

/** Email delivery for alert digests and monthly reports (same transports as the api). */
export const mailerProvider: Provider<Mailer> = {
  provide: MAILER,
  inject: [WORKER_CONFIG],
  useFactory: (config: Env) =>
    createMailer({
      transport: config.MAIL_TRANSPORT,
      from: config.MAIL_FROM,
      mailpitUrl: config.MAILPIT_URL,
      resendApiKey: config.RESEND_API_KEY,
      logger: new Logger('Mailer'),
    }),
};
