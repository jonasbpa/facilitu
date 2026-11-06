import { describe, expect, it, vi } from 'vitest';

import { createMailer, renderAccountMail } from './index.js';

const mail = { to: 'ana@example.com', subject: 'Assunto', text: 'Corpo' };
const quiet = { log: vi.fn(), error: vi.fn() };

describe('mail', () => {
  it('renders account emails from the catalog without HTML escaping', () => {
    const rendered = renderAccountMail({
      template: 'invite',
      to: 'bia@example.com',
      inviter: 'Ana & Leo',
      workspace: 'Casa',
      url: 'https://facilitu.jonasbpa.dev/invite/abc',
    });
    expect(rendered.subject).toContain('Ana & Leo');
    expect(rendered.text).toContain('https://facilitu.jonasbpa.dev/invite/abc');
  });

  it('only logs with the log transport', async () => {
    const fetch = vi.fn();
    const mailer = createMailer({ transport: 'log', from: 'a@b.dev', fetch, logger: quiet });
    expect(await mailer.send(mail, 'test')).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('posts to Resend with the API key and a named sender', async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response('{"id":"1"}', { status: 200 })));
    const mailer = createMailer({
      transport: 'resend',
      from: 'nao-responda@facilitu.jonasbpa.dev',
      resendApiKey: 're_test',
      fetch,
      logger: quiet,
    });
    expect(await mailer.send({ ...mail, html: '<p>Corpo</p>' }, 'test')).toBe(true);
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe('https://api.resend.com/emails');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer re_test');
    expect(JSON.parse(init.body as string)).toEqual({
      from: 'Facilitu <nao-responda@facilitu.jonasbpa.dev>',
      to: ['ana@example.com'],
      subject: 'Assunto',
      text: 'Corpo',
      html: '<p>Corpo</p>',
    });
  });

  it('never throws when the provider fails, and logs no address', async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response('', { status: 500 })));
    const logger = { log: vi.fn(), error: vi.fn() };
    const mailer = createMailer({ transport: 'mailpit', from: 'a@b.dev', fetch, logger });
    expect(await mailer.send(mail, 'verifyEmail')).toBe(false);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('verifyEmail'));
    expect(logger.error).not.toHaveBeenCalledWith(expect.stringContaining('ana@example.com'));
  });

  it('refuses Resend without a key', () => {
    expect(() => createMailer({ transport: 'resend', from: 'a@b.dev' })).toThrow(/RESEND_API_KEY/);
  });
});
