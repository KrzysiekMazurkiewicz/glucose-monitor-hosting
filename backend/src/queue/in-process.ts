import { JOB_RETRY, type JobData, type JobHandlers, type JobName, type JobQueue } from '../ports.js';

interface Job {
  name: JobName;
  data: any;
  jobId?: string;
  attempt: number;
  /** po zakończeniu jobId wolny (BullMQ: removeOnComplete / removeOnFail) */
  removeWhenDone?: boolean;
}

/**
 * Kolejka in-process do testów i trybu dev bez Redisa. Zachowuje semantykę BullMQ istotną dla testów:
 * deduplikacja po jobId, retry z kolejnym `attempt`, koniec po maxAttempts, `removeWhenDone` zwalnia jobId po zakończeniu. Backoff pomijany (opcjonalny sleep).
 */
export class InProcessQueue implements JobQueue {
  private handlers: Partial<JobHandlers> = {};
  private pending: Job[] = [];
  private seenIds = new Set<string>();
  deadLetters: Array<{ name: JobName; data: unknown; error: string }> = [];
  processed = 0;

  constructor(private opts: { maxAttempts?: number; sleep?: (ms: number) => Promise<void> } = {}) {}

  register(handlers: JobHandlers): void {
    this.handlers = handlers;
  }

  async enqueue<N extends JobName>(name: N, data: JobData[N], o?: { jobId?: string; removeWhenDone?: boolean }): Promise<void> {
    if (o?.jobId) {
      if (this.seenIds.has(o.jobId)) return;
      this.seenIds.add(o.jobId);
    }
    this.pending.push({ name, data, jobId: o?.jobId, attempt: 1, removeWhenDone: o?.removeWhenDone });
  }

  get size(): number {
    return this.pending.length;
  }

  /** Przetwarza kolejkę aż do opróżnienia. `concurrency` > 1 = równoległe wykonywanie (test wyścigów). */
  async drain(concurrency = 1): Promise<void> {
    const max = this.opts.maxAttempts ?? JOB_RETRY.attempts;
    const worker = async () => {
      for (;;) {
        const job = this.pending.shift();
        if (!job) return;
        const h = this.handlers[job.name] as ((d: any, c: any) => Promise<void>) | undefined;
        if (!h) throw new Error(`no handler for ${job.name}`);
        try {
          await h(job.data, { attempt: job.attempt, maxAttempts: max });
          this.processed++;
          if (job.removeWhenDone && job.jobId) this.seenIds.delete(job.jobId);
        } catch (e) {
          if (job.attempt >= max) {
            this.deadLetters.push({ name: job.name, data: job.data, error: (e as Error).message });
            if (job.removeWhenDone && job.jobId) this.seenIds.delete(job.jobId);
          } else {
            await this.opts.sleep?.(JOB_RETRY.backoffBaseMs * 2 ** (job.attempt - 1));
            this.pending.push({ ...job, attempt: job.attempt + 1 });
          }
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  }

  /**
   * Pętla workera dla trybu dev bez Redisa (BullMQ ma własnego workera, InProcessQueue nie): co `intervalMs` woła `drain()`.
   * Nie nakłada przebiegów (jeśli poprzedni jeszcze trwa, tick jest pomijany), błąd `drain` trafia do `onError` i nie zatrzymuje pętli.
   * `stop()` zatrzymuje timer i czeka na przebieg w toku (bezpieczne przed zamknięciem puli bazy).
   */
  startWorker(o: { intervalMs?: number; onError?: (e: Error) => void } = {}): { stop(): Promise<void> } {
    let inFlight: Promise<void> | null = null;
    let stopped = false;
    const tick = () => {
      if (stopped || inFlight) return;
      inFlight = this.drain()
        .catch((e) => o.onError?.(e as Error))
        .finally(() => { inFlight = null; });
    };
    const timer = setInterval(tick, o.intervalMs ?? 500);
    timer.unref?.();
    return {
      stop: async () => {
        stopped = true;
        clearInterval(timer);
        await inFlight;
      },
    };
  }

  clearDedupe(): void {
    this.seenIds.clear();
  }
}
