/** A rendered email, ready for a transport. */
export interface RenderedMail {
  to: string;
  subject: string;
  text: string;
  /** Optional HTML part; the text part is always sent. */
  html?: string;
}

export type MailTransportName = 'log' | 'mailpit' | 'resend';

export interface MailerOptions {
  transport: MailTransportName;
  /** Sender address, e.g. nao-responda@app.example.com. */
  from: string;
  fromName?: string;
  mailpitUrl?: string;
  resendApiKey?: string | undefined;
  resendUrl?: string;
  fetch?: typeof fetch;
  logger?: { log(message: string): void; error(message: string): void };
}

export interface Mailer {
  /**
   * Delivers one email. Never throws: a failed email must not fail the request or job that
   * triggered it. Resolves to whether the provider accepted it. `tag` names the template in
   * logs, which never carry addresses, links or contents.
   */
  send(mail: RenderedMail, tag: string): Promise<boolean>;
}

export function defaultMailFrom(appOrigin: string): string {
  return `nao-responda@${new URL(appOrigin).hostname}`;
}

/**
 * Email delivery over plain fetch (no SDK): `log` only logs that an email was due, `mailpit`
 * delivers to the local Mailpit inbox, `resend` sends through the Resend HTTP API.
 */
export function createMailer({
  transport,
  from,
  fromName = 'Facilitu',
  mailpitUrl = 'http://127.0.0.1:8025',
  resendApiKey,
  resendUrl = 'https://api.resend.com',
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  logger = console,
}: MailerOptions): Mailer {
  if (transport === 'resend' && !resendApiKey) {
    throw new Error('MAIL_TRANSPORT=resend needs RESEND_API_KEY');
  }

  async function post(url: URL, headers: Record<string, string>, body: unknown): Promise<void> {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`${url.host} answered ${String(response.status)}`);
  }

  return {
    async send(mail, tag) {
      if (transport === 'log') {
        logger.log(`Email "${tag}" not delivered (MAIL_TRANSPORT=log)`);
        return false;
      }
      try {
        if (transport === 'mailpit') {
          await post(
            new URL('/api/v1/send', mailpitUrl),
            {},
            {
              From: { Email: from, Name: fromName },
              To: [{ Email: mail.to }],
              Subject: mail.subject,
              Text: mail.text,
              ...(mail.html ? { HTML: mail.html } : {}),
            },
          );
        } else {
          await post(
            new URL('/emails', resendUrl),
            { authorization: `Bearer ${resendApiKey ?? ''}` },
            {
              from: `${fromName} <${from}>`,
              to: [mail.to],
              subject: mail.subject,
              text: mail.text,
              ...(mail.html ? { html: mail.html } : {}),
            },
          );
        }
        return true;
      } catch (error) {
        logger.error(`Email "${tag}" failed: ${String(error)}`);
        return false;
      }
    },
  };
}
