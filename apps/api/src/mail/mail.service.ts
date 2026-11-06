import { createI18n } from '@facilitoo/i18n';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';

export type MailMessage =
  | { template: 'verifyEmail'; to: string; name: string; url: string }
  | { template: 'resetPassword'; to: string; name: string; url: string }
  | { template: 'invite'; to: string; inviter: string; workspace: string; url: string };

export interface RenderedMail {
  to: string;
  subject: string;
  text: string;
}

/** Plain-text emails rendered from the `emails` catalog (ADR 0007: no hardcoded copy). */
export function renderMail(message: MailMessage): RenderedMail {
  // Plain text: no HTML escaping, or names with "&" would arrive as "&amp;".
  const { t } = createI18n({ escapeValue: false });
  const greeting =
    message.template === 'invite'
      ? t('emails:invite.greeting')
      : t('emails:greeting', { name: message.name });
  const params =
    message.template === 'invite' ? { inviter: message.inviter, workspace: message.workspace } : {};
  const key = message.template;
  return {
    to: message.to,
    subject: t(`emails:${key}.subject`, params),
    text: [
      greeting,
      '',
      t(`emails:${key}.body`, params),
      '',
      message.url,
      '',
      t(`emails:${key}.ignore`),
      '',
      t('emails:signature'),
    ].join('\n'),
  };
}

/**
 * Sends transactional email. Development delivers to Mailpit; production logs that a message
 * was due until an email provider is chosen (docs/PLAN.md, open questions). Addresses and links
 * are never logged.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(@Inject(APP_CONFIG) private readonly config: Env) {}

  async send(message: MailMessage): Promise<void> {
    const mail = renderMail(message);
    if (this.config.MAIL_TRANSPORT === 'log') {
      this.logger.log(`Email "${message.template}" not delivered (MAIL_TRANSPORT=log)`);
      return;
    }
    try {
      const response = await fetch(new URL('/api/v1/send', this.config.MAILPIT_URL), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          From: { Email: this.config.MAIL_FROM, Name: 'Facilitoo' },
          To: [{ Email: mail.to }],
          Subject: mail.subject,
          Text: mail.text,
        }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`Mailpit answered ${String(response.status)}`);
    } catch (error) {
      // A failed email must not fail the request that triggered it (the user can ask again).
      this.logger.error(`Email "${message.template}" failed: ${String(error)}`);
    }
  }
}
