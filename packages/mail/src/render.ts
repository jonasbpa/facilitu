import { createI18n } from '@facilitu/i18n';

import type { RenderedMail } from './transport.js';

/** Account emails sent by the api. */
export type AccountMailMessage =
  | { template: 'verifyEmail'; to: string; name: string; url: string }
  | { template: 'resetPassword'; to: string; name: string; url: string }
  | { template: 'changeEmail'; to: string; name: string; url: string }
  /** Notice to the old address after the account moved; no link. */
  | { template: 'emailChanged'; to: string; name: string; newEmail: string }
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
    message.template === 'invite'
      ? { inviter: message.inviter, workspace: message.workspace }
      : message.template === 'emailChanged'
        ? { newEmail: message.newEmail }
        : {};
  const key = message.template;
  return {
    to: message.to,
    subject: t(`emails:${key}.subject`, params),
    text: [
      greeting,
      '',
      t(`emails:${key}.body`, params),
      '',
      ...('url' in message ? [message.url, ''] : []),
      t(`emails:${key}.ignore`),
      '',
      t('emails:signature'),
    ].join('\n'),
  };
}

/** New alerts of one member, in one email. `lines` are already rendered sentences. */
export function renderAlertDigest(input: {
  to: string;
  name: string;
  workspace: string;
  lines: readonly string[];
  url: string;
}): RenderedMail {
  const t = mailT();
  return {
    to: input.to,
    subject: t('emails:alerts.subject', { count: input.lines.length }),
    text: [
      t('emails:greeting', { name: input.name }),
      '',
      t('emails:alerts.intro', { workspace: input.workspace }),
      '',
      ...input.lines.map((line) => `- ${line}`),
      '',
      t('emails:alerts.link'),
      input.url,
      '',
      t('emails:alerts.footer'),
      '',
      t('emails:signature'),
    ].join('\n'),
  };
}

/** Last month's summary for one member; amounts are already formatted. */
export function renderMonthlyReport(input: {
  to: string;
  name: string;
  workspace: string;
  /** Long month name, e.g. "outubro de 2026". */
  month: string;
  income: string;
  spending: string;
  net: string;
  /** Spending change against the month before, formatted, and its direction. */
  change: { amount: string; direction: 'up' | 'down' } | null;
  topCategories: readonly { name: string; amount: string }[];
  budgetsOver: readonly string[];
  fees: string | null;
  url: string;
}): RenderedMail {
  const t = mailT();
  const lines = [
    t('emails:greeting', { name: input.name }),
    '',
    t('emails:monthlyReport.intro', { month: input.month, workspace: input.workspace }),
    '',
    t('emails:monthlyReport.income', { amount: input.income }),
    t('emails:monthlyReport.spending', { amount: input.spending }),
    t('emails:monthlyReport.net', { amount: input.net }),
  ];
  if (input.change) {
    lines.push(
      '',
      input.change.direction === 'up'
        ? t('emails:monthlyReport.vsPreviousUp', { amount: input.change.amount })
        : t('emails:monthlyReport.vsPreviousDown', { amount: input.change.amount }),
    );
  }
  if (input.topCategories.length > 0) {
    lines.push('', t('emails:monthlyReport.topCategories'));
    for (const category of input.topCategories)
      lines.push(`- ${category.name}: ${category.amount}`);
  }
  if (input.budgetsOver.length > 0) {
    lines.push('', t('emails:monthlyReport.budgetsOver', { list: input.budgetsOver.join(', ') }));
  }
  if (input.fees) lines.push('', t('emails:monthlyReport.fees', { amount: input.fees }));
  lines.push(
    '',
    t('emails:monthlyReport.link'),
    input.url,
    '',
    t('emails:monthlyReport.footer'),
    '',
    t('emails:signature'),
  );
  return {
    to: input.to,
    subject: t('emails:monthlyReport.subject', { month: input.month, workspace: input.workspace }),
    text: lines.join('\n'),
  };
}
