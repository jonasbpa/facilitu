import {
  type AccountMailMessage,
  createMailer,
  type Mailer,
  renderAccountMail,
} from '@facilitu/mail';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';

export type MailMessage = AccountMailMessage;
export { renderAccountMail as renderMail };

/**
 * Sends account emails (verification, password reset, invites). Development delivers to
 * Mailpit, production to Resend once RESEND_API_KEY is set, or only logs that a message was
 * due (MAIL_TRANSPORT=log). Addresses and links are never logged.
 */
@Injectable()
export class MailService {
  private readonly mailer: Mailer;

  constructor(@Inject(APP_CONFIG) config: Env) {
    this.mailer = createMailer({
      transport: config.MAIL_TRANSPORT,
      from: config.MAIL_FROM,
      mailpitUrl: config.MAILPIT_URL,
      resendApiKey: config.RESEND_API_KEY,
      logger: new Logger(MailService.name),
    });
  }

  async send(message: MailMessage): Promise<void> {
    await this.mailer.send(renderAccountMail(message), message.template);
  }
}
