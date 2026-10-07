import { TelegramApiError, type TelegramBot, type TelegramButton, type TelegramEditResult, type TelegramErrorCode, type TelegramSendResult, type TelegramUpdate } from '../ports.js';

/**
 * Atrapa bota: zapamiętuje wysłane wiadomości; testy dokładają przychodzące (`push`), blokują czaty (`blocked`) i psują
 * wysyłkę chwilowo (`failing` – jak timeout / 5xx Bot API), cofają token (`revoked`) albo wstrzykują błąd getUpdates (`updatesError`).
 * `updateCalls` = parametry wywołań getUpdates.
 */
export class FakeTelegramBot implements TelegramBot {
  readonly sent: { chatId: string; text: string; buttons: TelegramButton[]; html: boolean }[] = [];
  readonly edits: { chatId: string; messageId: number; text: string; buttons: TelegramButton[]; html: boolean }[] = [];
  readonly answers: { id: string; text: string }[] = [];
  /** następna edycja kończy się tym kodem i nie zmienia zapisanej wiadomości */
  editError: 'not_modified' | 'gone' | 'failed' | null = null;
  /** następna edycja rzuca (np. sieć); treść wyjątku nie może wyciec do logu wyżej */
  editThrow: Error | null = null;
  readonly blocked = new Set<string>();
  readonly failing = new Set<string>();
  readonly updateCalls: { offset: number; timeoutSec?: number }[] = [];
  /** opóźnienie każdej wysyłki (ms) – do testów współbieżności */
  sendDelayMs = 0;
  /** opóźnienie każdej edycji (ms) – wolne API Telegrama; edycja jest w `edits` od razu, zanim się skończy */
  editDelayMs = 0;
  /** token cofnięty (BotFather): getUpdates rzuca `unauthorized`, wysyłka zwraca `unauthorized`, getMe – błąd */
  revoked = false;
  /** następne getUpdates rzuca ten błąd (np. `conflict` – drugi proces z tym samym tokenem; `rate_limited` z retry_after) */
  updatesError: TelegramApiError | null = null;
  /** następna wysyłka kończy się tym kodem (np. 429 z retry_after) */
  sendError: { error: 'rate_limited' | 'unauthorized'; retryAfterSec?: number } | null = null;
  /** po udanej wysyłce – testy wstrzykują tu zdarzenia z równoległej pętli (np. „Zajmuję się” w trakcie wysyłki alarmu) */
  onSent: ((chatId: string) => Promise<void> | void) | undefined;
  private queue: TelegramUpdate[] = [];
  private nextId = 1;

  push(u: Omit<TelegramUpdate, 'updateId'>): void {
    this.queue.push({ ...u, updateId: this.nextId++ });
  }

  async send(chatId: string, text: string, buttons: TelegramButton[] = [], opts?: { html?: boolean }): Promise<TelegramSendResult> {
    if (this.sendDelayMs) await new Promise((r) => setTimeout(r, this.sendDelayMs));
    if (this.revoked) return { ok: false, error: 'unauthorized' };
    if (this.sendError) {
      const e = this.sendError;
      this.sendError = null;
      return { ok: false, ...e };
    }
    if (this.blocked.has(chatId)) return { ok: false, error: 'blocked' };
    if (this.failing.has(chatId)) return { ok: false, error: 'failed' };
    this.sent.push({ chatId, text, buttons, html: !!opts?.html });
    const messageId = this.sent.length;
    await this.onSent?.(chatId);
    return { ok: true, messageId };
  }

  async edit(chatId: string, messageId: number, text: string, buttons: TelegramButton[] = [], opts?: { html?: boolean }): Promise<TelegramEditResult> {
    this.edits.push({ chatId, messageId, text, buttons: buttons.map((b) => ({ ...b })), html: !!opts?.html });
    if (this.editDelayMs) await new Promise((r) => setTimeout(r, this.editDelayMs));
    if (this.editThrow) throw this.editThrow;
    if (this.editError) return { ok: false, error: this.editError };
    const msg = this.sent[messageId - 1];
    if (!msg || msg.chatId !== chatId) return { ok: false, error: 'gone' };
    msg.text = text;
    msg.buttons = buttons.map((b) => ({ ...b }));
    msg.html = !!opts?.html;
    return { ok: true };
  }

  async updates(offset: number, opts?: { timeoutSec?: number; signal?: AbortSignal }): Promise<TelegramUpdate[]> {
    this.updateCalls.push({ offset, ...(opts?.timeoutSec !== undefined ? { timeoutSec: opts.timeoutSec } : {}) });
    if (this.revoked) throw new TelegramApiError('unauthorized', 'getUpdates', 'Unauthorized');
    if (this.updatesError) {
      const e = this.updatesError;
      this.updatesError = null;
      throw e;
    }
    this.queue = this.queue.filter((u) => u.updateId >= offset);
    return [...this.queue];
  }

  async answer(id: string, text: string): Promise<void> {
    this.answers.push({ id, text });
  }

  async check(): Promise<{ ok: true; username: string } | { ok: false; error: TelegramErrorCode }> {
    return this.revoked ? { ok: false, error: 'unauthorized' } : { ok: true, username: 'fake_bot' };
  }
}
