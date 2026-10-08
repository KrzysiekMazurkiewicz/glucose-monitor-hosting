import { describe, expect, it, vi } from 'vitest';

/* AUD-119: worker kolejki ma listener `error` (BullMQ go wymaga; bez niego błąd połączenia z Redisem przerywa przetwarzanie bez śladu) */
const listeners = new Map<string, (e: Error) => void>();
vi.mock('bullmq', () => ({
  Queue: class {},
  Worker: class {
    on(event: string, fn: (e: Error) => void) { listeners.set(event, fn); return this; }
  },
}));

describe('startWorker', () => {
  it('rejestruje listener `error` i loguje sam komunikat błędu', async () => {
    const { startWorker } = await import('../../src/queue/bullmq.js');
    const error = vi.fn();
    // handlery nie są wołane (atrapa Workera nie przetwarza zadań), więc pusty obiekt wystarcza
    startWorker({ host: '127.0.0.1', port: 1 }, {} as never, 1, { error });
    expect(listeners.has('error')).toBe(true);
    listeners.get('error')!(new Error('connect ECONNREFUSED 127.0.0.1:1'));
    expect(error).toHaveBeenCalledWith({ err: 'connect ECONNREFUSED 127.0.0.1:1' }, 'queue worker error');
  });
});
