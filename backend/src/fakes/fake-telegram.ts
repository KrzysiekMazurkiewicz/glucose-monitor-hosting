import type { TelegramBot, TelegramButton, TelegramSendResult, TelegramUpdate } from '../ports.js';

/** Atrapa bota: zapamiętuje wysłane wiadomości; testy dokładają przychodzące (`push`) i blokują czaty (`blocked`). */
export class FakeTelegramBot implements TelegramBot {
  readonly sent: { chatId: string; text: string; buttons: TelegramButton[]; html: boolean }[] = [];
  readonly answers: { id: string; text: string }[] = [];
  readonly blocked = new Set<string>();
  private queue: TelegramUpdate[] = [];
  private nextId = 1;

  push(u: Omit<TelegramUpdate, 'updateId'>): void {
    this.queue.push({ ...u, updateId: this.nextId++ });
  }

  async send(chatId: string, text: string, buttons: TelegramButton[] = [], opts?: { html?: boolean }): Promise<TelegramSendResult> {
    if (this.blocked.has(chatId)) return { ok: false, error: 'blocked' };
    this.sent.push({ chatId, text, buttons, html: !!opts?.html });
    return { ok: true, messageId: this.sent.length };
  }

  async updates(offset: number): Promise<TelegramUpdate[]> {
    this.queue = this.queue.filter((u) => u.updateId >= offset);
    return [...this.queue];
  }

  async answer(id: string, text: string): Promise<void> {
    this.answers.push({ id, text });
  }
}
