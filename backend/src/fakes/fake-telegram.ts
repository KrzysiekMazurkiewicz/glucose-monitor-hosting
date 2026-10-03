import type { TelegramBot, TelegramButton, TelegramSendResult, TelegramUpdate } from '../ports.js';

/**
 * Atrapa bota: zapamiętuje wysłane wiadomości; testy dokładają przychodzące (`push`), blokują czaty (`blocked`) i psują
 * wysyłkę chwilowo (`failing` – jak timeout / 5xx Bot API). `updateCalls` = parametry wywołań getUpdates.
 */
export class FakeTelegramBot implements TelegramBot {
  readonly sent: { chatId: string; text: string; buttons: TelegramButton[]; html: boolean }[] = [];
  readonly answers: { id: string; text: string }[] = [];
  readonly blocked = new Set<string>();
  readonly failing = new Set<string>();
  readonly updateCalls: { offset: number; timeoutSec?: number }[] = [];
  /** opóźnienie każdej wysyłki (ms) – do testów współbieżności */
  sendDelayMs = 0;
  /** po udanej wysyłce – testy wstrzykują tu zdarzenia z równoległej pętli (np. „Zajmuję się” w trakcie wysyłki alarmu) */
  onSent: ((chatId: string) => Promise<void> | void) | undefined;
  private queue: TelegramUpdate[] = [];
  private nextId = 1;

  push(u: Omit<TelegramUpdate, 'updateId'>): void {
    this.queue.push({ ...u, updateId: this.nextId++ });
  }

  async send(chatId: string, text: string, buttons: TelegramButton[] = [], opts?: { html?: boolean }): Promise<TelegramSendResult> {
    if (this.sendDelayMs) await new Promise((r) => setTimeout(r, this.sendDelayMs));
    if (this.blocked.has(chatId)) return { ok: false, error: 'blocked' };
    if (this.failing.has(chatId)) return { ok: false, error: 'failed' };
    this.sent.push({ chatId, text, buttons, html: !!opts?.html });
    const messageId = this.sent.length;
    await this.onSent?.(chatId);
    return { ok: true, messageId };
  }

  async updates(offset: number, opts?: { timeoutSec?: number; signal?: AbortSignal }): Promise<TelegramUpdate[]> {
    this.updateCalls.push({ offset, ...(opts?.timeoutSec !== undefined ? { timeoutSec: opts.timeoutSec } : {}) });
    this.queue = this.queue.filter((u) => u.updateId >= offset);
    return [...this.queue];
  }

  async answer(id: string, text: string): Promise<void> {
    this.answers.push({ id, text });
  }
}
