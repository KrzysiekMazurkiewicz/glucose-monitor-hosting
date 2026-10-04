import { describe, expect, it } from 'vitest';
import { HttpTelegramBot } from '../../src/infra/telegram.js';

/** fetch, który odpowiada dopiero po `ms` (albo przerywa się sygnałem) i zapamiętuje wywołania */
function slowFetch(ms: number, result: unknown = { ok: true, result: [] }) {
  const calls: { url: string; body: any; signal: AbortSignal }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const signal = init.signal as AbortSignal;
    calls.push({ url, body: JSON.parse(String(init.body)), signal });
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
    });
    return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('HttpTelegramBot: editMessageText', () => {
  const token = '123456789:AAHsecret-token-value-not-for-logs';

  it('wysyła editMessageText z parse_mode HTML i reply_markup; z callbacku bierze message_id', async () => {
    const { f, calls } = slowFetch(0, { ok: true, result: { message_id: 4 } });
    const bot = new HttpTelegramBot(token, f, 50);
    expect(await bot.edit('9', 4, '<b>hi</b>', [{ text: 'Cofnij', data: 'u:12' }], { html: true })).toEqual({ ok: true });
    expect(calls[0]!.url).toBe(`https://api.telegram.org/bot${token}/editMessageText`);
    expect(calls[0]!.body).toEqual({
      chat_id: '9', message_id: 4, text: '<b>hi</b>', disable_web_page_preview: true, parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: 'Cofnij', callback_data: 'u:12' }]] },
    });
    const updates = slowFetch(0, { ok: true, result: [{ update_id: 8, callback_query: { id: 'c1', data: 'a:12', from: { first_name: 'Ola' }, message: { message_id: 44, chat: { id: 5 } } } }] });
    const bot2 = new HttpTelegramBot('T', updates.f, 50);
    expect(await bot2.updates(0)).toEqual([{ updateId: 8, chatId: '5', name: 'Ola', callback: { id: 'c1', data: 'a:12', messageId: 44 } }]);
  });

  it('„message is not modified”, wiadomość usunięta i starsza niż 48 h oraz wyjątek z tokenem w URL wracają jako kod bez tokenu', async () => {
    const describeAs = (description: string) => {
      const { f } = slowFetch(0, { ok: false, description });
      return new HttpTelegramBot(token, f, 50).edit('1', 2, 't', []);
    };
    expect(await describeAs('Bad Request: message is not modified')).toEqual({ ok: false, error: 'not_modified' });
    expect(await describeAs('Bad Request: message to edit not found')).toEqual({ ok: false, error: 'gone' });
    expect(await describeAs("Bad Request: message can't be edited")).toEqual({ ok: false, error: 'gone' });
    const boom = (async (url: string) => { throw new Error(`connect ECONNREFUSED ${url}`); }) as unknown as typeof fetch;
    const failed = await new HttpTelegramBot(token, boom, 50).edit('1', 2, 't', []);
    expect(failed).toEqual({ ok: false, error: 'failed' });
    expect(JSON.stringify(failed)).not.toContain(token);
    expect(JSON.stringify(failed)).not.toContain('api.telegram.org');
  });
});

describe('HttpTelegramBot: long polling getUpdates', () => {
  it('przekazuje timeout do Telegrama (max 50 s), a własny limit czasu ma dłuższy niż czekanie', async () => {
    const { f, calls } = slowFetch(0, { ok: true, result: [{ update_id: 7, message: { chat: { id: 5 }, from: { first_name: 'Ola' }, text: '/start' } }] });
    const bot = new HttpTelegramBot('T', f, 50);
    expect(await bot.updates(3, { timeoutSec: 25 })).toEqual([{ updateId: 7, chatId: '5', name: 'Ola', text: '/start' }]);
    expect(calls[0]!.body).toMatchObject({ offset: 3, timeout: 25, allowed_updates: ['message', 'callback_query'] });
    await bot.updates(3, { timeoutSec: 999 });
    expect(calls[1]!.body.timeout).toBe(50);
    await bot.updates(3);
    expect(calls[2]!.body.timeout).toBe(0);
  });

  it('odpowiedź po czasie dłuższym niż zwykły limit wiadomości, ale w czasie long pollingu, nie jest przerywana', async () => {
    const { f } = slowFetch(120, { ok: true, result: [{ update_id: 1, message: { chat: { id: 1 }, from: { first_name: 'A' }, text: 'x' } }] });
    const bot = new HttpTelegramBot('T', f, 50);
    expect(await bot.updates(0, { timeoutSec: 1 })).toHaveLength(1);
    // bez long pollingu ten sam czas = timeout (50 ms) → pusta lista, bez wyjątku
    expect(await bot.updates(0)).toEqual([]);
  });

  it('sygnał zatrzymania przerywa czekanie od razu', async () => {
    const { f } = slowFetch(10_000);
    const bot = new HttpTelegramBot('T', f, 50);
    const ac = new AbortController();
    const t0 = Date.now();
    const p = bot.updates(0, { timeoutSec: 25, signal: ac.signal });
    setTimeout(() => ac.abort(), 30);
    expect(await p).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});
