import { formatMailFrom, productUserAgent, type AppConfig } from '../config.js';
import type { Logger } from '../ctx.js';
import type { Mailer } from '../ports.js';
import { ResendMailer } from './resend-mailer.js';

/**
 * Wybór Mailera: jest RESEND_API_KEY => ResendMailer (prawdziwa wysyłka), brak => `fallback` (LoggingFakeMailer/FakeMailer: nic nie wychodzi).
 * Tryb fake (`DEV_FAKES`) też może wysyłać prawdziwe maile, jeśli klucz jest ustawiony (staging z kontami testowymi) – to świadoma decyzja operatora (klucz w env).
 */
export function mailerFromConfig(config: Pick<AppConfig, 'resendApiKey' | 'mailFrom' | 'brand' | 'mailReplyTo'>, fallback: () => Mailer, log: Logger): { mailer: Mailer; kind: 'resend' | 'fake' } {
  if (!config.resendApiKey) return { mailer: fallback(), kind: 'fake' };
  return {
    mailer: new ResendMailer(config.resendApiKey, formatMailFrom(config.mailFrom, config.brand), {
      log: (o, m) => log.info(o, m),
      replyTo: config.mailReplyTo,
      brand: config.brand,
      userAgent: productUserAgent(config.brand, 'orchestrator'),
    }),
    kind: 'resend',
  };
}
