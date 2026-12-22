import { type AccountMailMessage, createMailer, renderAccountMail } from '@facilitu/mail';
import { resolveInstanceConfig } from '@facilitu/llm';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Waits between reads of the saved settings when the database fails for a moment. */
const READ_AGAIN_MS = [250, 1_000, 2_000];

export type MailMessage = AccountMailMessage;
export { renderAccountMail as renderMail };

/**
 * Sends account emails (verification, password reset, invites). Development delivers to
 * Mailpit, production to Resend once RESEND_API_KEY is set, or only logs that a message was
 * due (MAIL_TRANSPORT=log). Addresses and links are never logged.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: Env,
    private readonly prisma: PrismaService,
  ) {}

  /** Only the read is repeated: once the provider was contacted, trying again could send twice. */
  private async savedResend(): Promise<string | null | undefined> {
    for (const wait of [...READ_AGAIN_MS, null]) {
      try {
        const row = await this.prisma.instanceSettings.findUnique({
          where: { id: 1 },
          select: { resend: true },
        });
        return row?.resend;
      } catch {
        if (wait !== null) await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
    this.logger.warn('Saved email settings unavailable; using the server configuration');
    return undefined;
  }

  async send(message: MailMessage): Promise<void> {
    try {
      const config = this.config;
      const { source, value } = resolveInstanceConfig(
        'resend',
        await this.savedResend(),
        config.INSTANCE_CONFIG_KEY,
      );
      const transport =
        source === 'saved' ? 'resend' : source === 'unreadable' ? 'log' : config.MAIL_TRANSPORT;
      const mailer = createMailer({
        transport,
        from: value?.from ?? config.MAIL_FROM,
        mailpitUrl: config.MAILPIT_URL,
        resendApiKey: value?.apiKey ?? config.RESEND_API_KEY,
        logger: this.logger,
      });
      const sent = await mailer.send(renderAccountMail(message), message.template);
      if (!sent && transport !== 'log')
        await this.prisma.instanceEvent.create({
          data: { type: 'notification', result: 'failed', code: 'mail_delivery' },
        });
    } catch {
      this.logger.warn('Account email unavailable');
    }
  }
}
