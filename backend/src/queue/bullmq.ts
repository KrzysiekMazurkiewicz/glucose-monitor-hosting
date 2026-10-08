import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { JOB_RETRY, type JobData, type JobHandlers, type JobName, type JobQueue } from '../ports.js';
import type { Logger } from '../ctx.js';

const QUEUE_NAME = 'glucohost';

/** Producent (API i orchestrator). Retry: exponential backoff 2s,4s,8s... do JOB_RETRY.attempts prób. */
export class BullQueue implements JobQueue {
  private q: Queue;
  constructor(connection: ConnectionOptions) {
    this.q = new Queue(QUEUE_NAME, {
      connection,
      defaultJobOptions: {
        attempts: JOB_RETRY.attempts,
        backoff: { type: 'exponential', delay: JOB_RETRY.backoffBaseMs },
        removeOnComplete: { age: 24 * 3600, count: 5000 },
        removeOnFail: { age: 14 * 24 * 3600 },
      },
    });
  }
  async enqueue<N extends JobName>(name: N, data: JobData[N], opts?: { jobId?: string; delayMs?: number; removeWhenDone?: boolean }): Promise<void> {
    await this.q.add(name, data, { jobId: opts?.jobId, delay: opts?.delayMs, ...(opts?.removeWhenDone ? { removeOnComplete: true, removeOnFail: true } : {}) });
  }
  async close(): Promise<void> {
    await this.q.close();
  }
}

/**
 * Worker kolejki. Listener `error` jest obowiązkowy (BullMQ): bez niego błąd połączenia z Redisem może przerwać przetwarzanie albo zakończyć proces
 * bez śladu (AUD-119). Stojącą kolejkę widać w /healthz (queue-health.ts).
 */
export function startWorker(connection: ConnectionOptions, handlers: JobHandlers, concurrency = 4, log?: Pick<Logger, 'error'>): Worker {
  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      const h = handlers[job.name as JobName] as ((d: unknown, c: unknown) => Promise<void>) | undefined;
      if (!h) throw new Error(`unknown job ${job.name}`);
      await h(job.data, { attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? JOB_RETRY.attempts });
    },
    { connection, concurrency },
  );
  worker.on('error', (err) => log?.error({ err: err.message }, 'queue worker error'));
  return worker;
}
