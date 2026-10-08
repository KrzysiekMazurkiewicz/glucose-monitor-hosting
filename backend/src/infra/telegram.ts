import { TelegramApiError, type TelegramBot, type TelegramButton, type TelegramEditResult, type TelegramErrorCode, type TelegramSendResult, type TelegramUpdate } from '../ports.js';

/*
 * Bot API Telegrama (https://core.telegram.org/bots/api): sendMessage i editMessageText z przyciskami, getUpdates
 * (long polling – bez webhooka, bo węzeł nie musi mieć publicznego adresu), answerCallbackQuery i getMe (sprawdzenie tokenu przy starcie).
 * Token nie trafia do logów ani błędów (wyjątek z fetcha niesie URL z tokenem – łapiemy go tutaj i zwracamy tylko krótki kod).
 */
type Fetch = typeof fetch;

function inlineKeyboard(buttons?: TelegramButton[]) {
  return [
    (buttons ?? []).filter((b) => b.data).map((b) => ({ text: b.text, callback_data: b.data })),
    (buttons ?? []).filter((b) => b.url).map((b) => ({ text: b.text, url: b.url })),
  ].filter((r) => r.length);
}

/** Opis z Bot API → krótki kod. Sam opis nie wraca wyżej (nie logujemy go – mógłby przyrosnąć do URL z tokenem). */
function editError(description: string): 'not_modified' | 'gone' | 'failed' {
  const d = description.toLowerCase();
  if (d.includes('not modified')) return 'not_modified';
  if (d.includes('not found') || d.includes("can't be edited") || d.includes('can not be edited') || d.includes('message_id_invalid')) return 'gone';
  return 'failed';
}

/** kod HTTP odpowiedzi Bot API → kod dla operatora (AUD-008); 403 przy wysyłce to zablokowany czat i obsługuje go `send` */
function apiError(status: number): TelegramErrorCode {
  if (status === 401 || status === 403 || status === 404) return 'unauthorized'; // 404 = zły format tokenu (/bot<token>/ nie istnieje)
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate_limited';
  return 'transient';
}
/** retry_after z 429 (sekundy) */
function retryAfter(json: any): number | undefined {
  const v = Number(json?.parameters?.retry_after);
  return Number.isFinite(v) && v > 0 ? v : undefined;
}

export class HttpTelegramBot implements TelegramBot {
  constructor(private readonly token: string, private readonly f: Fetch = fetch, private readonly timeoutMs = 10_000) {}

  /** opis Telegrama do komunikatu błędu: krótki, bez tokenu (gdyby Telegram go zacytował) */
  private describe(json: any): string {
    return String(json?.description ?? '').split(this.token).join('***').replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot***').slice(0, 200);
  }

  private async call(method: string, body: unknown, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<{ status: number; json: any }> {
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? this.timeoutMs);
    const res = await this.f(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  }

  async send(chatId: string, text: string, buttons?: TelegramButton[], opts?: { html?: boolean }): Promise<TelegramSendResult> {
    const rows = inlineKeyboard(buttons);
    try {
      const r = await this.call('sendMessage', {
        chat_id: chatId, text, disable_web_page_preview: true,
        ...(opts?.html ? { parse_mode: 'HTML' } : {}),
        ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
      });
      if (r.json?.ok) return { ok: true, messageId: Number(r.json.result?.message_id) };
      // 403: użytkownik zablokował bota albo usunął czat; 401: token cofnięty (błąd całego bota, nie czatu); 429: limit z retry_after
      if (r.status === 403) return { ok: false, error: 'blocked' };
      if (r.status === 401 || r.status === 404) return { ok: false, error: 'unauthorized' };
      if (r.status === 429) {
        const after = retryAfter(r.json);
        return { ok: false, error: 'rate_limited', ...(after ? { retryAfterSec: after } : {}) };
      }
      return { ok: false, error: 'failed' };
    } catch {
      return { ok: false, error: 'failed' };
    }
  }

  async edit(chatId: string, messageId: number, text: string, buttons?: TelegramButton[], opts?: { html?: boolean }): Promise<TelegramEditResult> {
    try {
      const r = await this.call('editMessageText', {
        chat_id: chatId, message_id: messageId, text, disable_web_page_preview: true,
        ...(opts?.html ? { parse_mode: 'HTML' } : {}),
        reply_markup: { inline_keyboard: inlineKeyboard(buttons) },
      });
      if (r.json?.ok) return { ok: true };
      return { ok: false, error: editError(String(r.json?.description ?? '')) };
    } catch {
      return { ok: false, error: 'failed' };
    }
  }

  async updates(offset: number, opts: { timeoutSec?: number; signal?: AbortSignal } = {}): Promise<TelegramUpdate[]> {
    // Bot API pozwala do 50 s; własny limit czasu musi być dłuższy, inaczej przerwalibyśmy każde czekanie
    const timeoutSec = Math.max(0, Math.min(50, Math.floor(opts.timeoutSec ?? 0)));
    try {
      const r = await this.call(
        'getUpdates',
        { offset, timeout: timeoutSec, allowed_updates: ['message', 'callback_query'] },
        { timeoutMs: timeoutSec * 1000 + this.timeoutMs, signal: opts.signal },
      );
      if (!r.json?.ok || !Array.isArray(r.json.result)) {
        // 401 (token cofnięty), 409 (drugi proces z tym samym tokenem albo webhook), 429, 5xx – dawniej pusta lista, nie do odróżnienia od ciszy (AUD-008)
        const code = r.json?.ok && r.status < 300 ? 'transient' : apiError(r.status);
        throw new TelegramApiError(code, 'getUpdates', this.describe(r.json), code === 'rate_limited' ? retryAfter(r.json) : undefined);
      }
      return (r.json.result as any[]).map((u) => {
        const msg = u.message ?? u.callback_query?.message;
        const from = u.message?.from ?? u.callback_query?.from ?? {};
        return {
          updateId: Number(u.update_id),
          chatId: String(msg?.chat?.id ?? from.id ?? ''),
          name: [from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? `@${from.username}` : 'Telegram'),
          ...(typeof u.message?.text === 'string' ? { text: u.message.text } : {}),
          ...(u.callback_query ? { callback: { id: String(u.callback_query.id), data: String(u.callback_query.data ?? ''), ...(u.callback_query.message?.message_id != null ? { messageId: Number(u.callback_query.message.message_id) } : {}) } } : {}),
        };
      }).filter((u) => u.chatId);
    } catch (e) {
      if (e instanceof TelegramApiError) throw e;
      // zatrzymanie procesu w trakcie czekania to nie błąd
      if (opts.signal?.aborted) return [];
      // sieć, DNS, własny limit czasu: wyjątek fetcha niesie URL z tokenem – na zewnątrz tylko kod
      throw new TelegramApiError('transient', 'getUpdates', (e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network error');
    }
  }

  async check(): Promise<{ ok: true; username: string } | { ok: false; error: TelegramErrorCode }> {
    try {
      const r = await this.call('getMe', {});
      if (r.json?.ok) return { ok: true, username: String(r.json.result?.username ?? '') };
      return { ok: false, error: apiError(r.status) };
    } catch {
      return { ok: false, error: 'transient' };
    }
  }

  async answer(callbackId: string, text: string): Promise<void> {
    try {
      await this.call('answerCallbackQuery', { callback_query_id: callbackId, text });
    } catch {
      /* przycisk przestanie się kręcić sam */
    }
  }
}
