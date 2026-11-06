import { createI18n } from '@facilitu/i18n';

import type { RenderedMail } from './transport.js';

/** Account emails sent by the api. */
export type AccountMailMessage =
  | { template: 'verifyEmail'; to: string; name: string; url: string }
  | { template: 'resetPassword'; to: string; name: string; url: string }
  | { template: 'invite'; to: string; inviter: string; workspace: string; url: string };

/** Plain text, so no HTML escaping: names with "&" must not arrive as "&amp;". */
export function mailT() {
  return createI18n({ escapeValue: false }).t;
}

/** Account emails rendered from the `emails` catalog (ADR 0007: no hardcoded copy). */
export function renderAccountMail(message: AccountMailMessage): RenderedMail {
  const t = mailT();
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
