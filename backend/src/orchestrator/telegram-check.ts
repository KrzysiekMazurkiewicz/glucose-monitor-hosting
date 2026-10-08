import type { Ctx } from '../ctx.js';

/**
 * Start orchestratora: getMe sprawdza token bota (AUD-008). Cofnięty albo zły token = log `error` (bez tokenu) – alarmy Telegramem nie wyjdą,
 * przyciski i /start nie działają; reszta kanałów działa, więc start się nie przerywa. Chwilowy błąd sieci – `warn`. Zwraca, czy token działa.
 */
export async function checkTelegramBot(ctx: Pick<Ctx, 'telegram' | 'log'>): Promise<boolean> {
  if (!ctx.telegram) return true;
  const r = await ctx.telegram.check();
  if (r.ok) return true;
  if (r.error === 'transient' || r.error === 'rate_limited') ctx.log.warn({ check: 'telegram', code: r.error }, 'Telegram bot check (getMe) failed, the telegram loop will retry');
  else ctx.log.error({ check: 'telegram', code: r.error }, 'Telegram bot token rejected (getMe): alarms on Telegram will not go out until TELEGRAM_BOT_TOKEN is fixed');
  return false;
}
