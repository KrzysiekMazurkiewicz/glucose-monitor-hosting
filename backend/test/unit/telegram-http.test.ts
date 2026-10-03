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
