import { createServer, type Server } from 'node:http';
import { isIP } from 'node:net';
import type { Ctx } from '../ctx.js';
import type { QueueHealth } from './queue-health.js';
import { LIVE_PUSH_EVERY_MS, pushLiveUpdates } from '../services/app-live-push.js';
import { flushBackups, flushQueuedTests } from '../services/alerts.js';
import { runCareTick, runMaintenanceTick, runTelegramTick } from './scheduler.js';

/*
 * Pętle orchestratora – każda z własnym rytmem, osłoną przed nakładaniem (następny przebieg dopiero po końcu
 * poprzedniego) i izolacją błędów: wolne sondy instancji nie opóźniają alarmów, a long polling bota nie czeka na rozliczenia.
 *  - maintenance  SCHEDULER_TICK_SECONDS (60)        rozliczenia, retencja, sondy instancji, outbox, AAPS
 *  - care         CARE_TICK_SECONDS (60)             glukoza, źródła, zapasy, ocena i wysyłka alarmów, dziennik
 *  - telegram     TELEGRAM_POLL_TIMEOUT_SECONDS (25)  long polling bota (tylko z TELEGRAM_BOT_TOKEN)
 * Zdrowie: ORCHESTRATOR_HEALTH_PORT (8081, 0 = wyłączone) na ORCHESTRATOR_HEALTH_HOST (127.0.0.1) – GET /healthz = 200, gdy
 * każda pętla skończyła przebieg w ostatnich STALE_FACTOR interwałach, inaczej 503. Ostatni przebieg trafia też do
 * orchestrator_heartbeats (publiczny status).
 */

export type LoopName = 'maintenance' | 'care' | 'telegram' | 'live';
export interface LoopSettings { maintenanceMs: number; careMs: number; telegramTimeoutSec: number; healthPort: number; healthHost: string }
export interface LoopResult { errors: string[]; /** po ilu ms następny przebieg (domyślnie: reszta interwału) */ nextInMs?: number }
export interface LoopState {
  name: LoopName; intervalMs: number; staleAfterMs: number; createdAt: number;
  startedAt: number | null; finishedAt: number | null; durationMs: number | null; errors: string[]; runs: number; running: boolean;
}

export const STALE_FACTOR = 3;
/** pętla Telegrama, gdy bota czyta inny orchestrator albo Bot API zwraca błąd od razu (bez tego kręciłaby się w kółko) */
const TELEGRAM_IDLE_MS = 15_000;
const TELEGRAM_ERROR_MS = 5_000;

function int(env: NodeJS.ProcessEnv, key: string, def: number, min: number, max: number): number {
  const raw = env[key]?.trim();
  if (!raw) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${key} must be an integer between ${min} and ${max}`);
  return n;
}

export function loopSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): LoopSettings {
  return {
    maintenanceMs: int(env, 'SCHEDULER_TICK_SECONDS', 60, 5, 3600) * 1000,
    careMs: int(env, 'CARE_TICK_SECONDS', 60, 10, 600) * 1000,
    telegramTimeoutSec: int(env, 'TELEGRAM_POLL_TIMEOUT_SECONDS', 25, 1, 50),
    healthPort: int(env, 'ORCHESTRATOR_HEALTH_PORT', 8081, 0, 65535),
    healthHost: healthHostFromEnv(env),
  };
}

/** tylko adres IP; 0.0.0.0 / :: wystawia /healthz w sieci ns-saas (kontenery Nightscout klientów) – tylko świadomie */
function healthHostFromEnv(env: NodeJS.ProcessEnv): string {
  const raw = env.ORCHESTRATOR_HEALTH_HOST?.trim();
  if (!raw) return '127.0.0.1';
  if (!isIP(raw)) throw new Error('ORCHESTRATOR_HEALTH_HOST must be an IP address (default 127.0.0.1; 0.0.0.0 = all interfaces)');
  return raw;
}

export class Loop {
  readonly state: LoopState;
  private timer: NodeJS.Timeout | undefined;
  private current: Promise<unknown> | undefined;
  private stopped = false;

  constructor(private readonly o: {
    name: LoopName; intervalMs: number; staleAfterMs?: number; now: () => number;
    run: (signal: AbortSignal) => Promise<LoopResult>;
    onDone?: (s: LoopState) => Promise<void>;
    log?: Ctx['log'];
  }) {
    this.state = {
      name: o.name, intervalMs: o.intervalMs, staleAfterMs: o.staleAfterMs ?? STALE_FACTOR * o.intervalMs, createdAt: o.now(),
      startedAt: null, finishedAt: null, durationMs: null, errors: [], runs: 0, running: false,
    };
  }

  get name(): LoopName { return this.o.name; }

  /** przebieg skończony w czasie `staleAfterMs` (przed pierwszym – od startu procesu) */
  fresh(now = this.o.now()): boolean {
    return now - (this.state.finishedAt ?? this.state.createdAt) <= this.state.staleAfterMs;
  }

  /** jeden przebieg; gdy poprzedni jeszcze trwa – nic (null) */
  async runOnce(signal: AbortSignal = new AbortController().signal): Promise<LoopResult | null> {
    if (this.state.running) return null;
    const s = this.state;
    s.running = true;
    s.startedAt = this.o.now();
    const t0 = performance.now();
    let res: LoopResult;
    const run = this.o.run(signal).catch((e: unknown): LoopResult => ({ errors: [`${this.o.name}: ${(e as Error).message}`] }));
    this.current = run;
    try {
      res = await run;
    } finally {
      s.running = false;
      this.current = undefined;
    }
    s.finishedAt = this.o.now();
    s.durationMs = Math.round(performance.now() - t0);
    s.errors = res.errors;
    s.runs++;
    if (res.errors.length) this.o.log?.warn({ loop: this.o.name, errors: res.errors }, 'loop finished with errors');
    await this.o.onDone?.(s).catch((e: unknown) => this.o.log?.warn({ loop: this.o.name, err: (e as Error).message }, 'heartbeat not saved'));
    return res;
  }

  start(signal: AbortSignal): void {
    const step = async () => {
      if (this.stopped || signal.aborted) return;
      const t0 = performance.now();
      const res = await this.runOnce(signal);
      if (this.stopped || signal.aborted) return;
      const next = res?.nextInMs ?? Math.max(0, this.o.intervalMs - (performance.now() - t0));
      this.timer = setTimeout(() => void step(), next);
    };
    void step();
  }

  /** bez nowych przebiegów; czeka na bieżący (najwyżej `graceMs`) */
  async stop(graceMs = 8_000): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.current) await Promise.race([this.current, new Promise((r) => setTimeout(r, graceMs).unref())]);
  }
}

/** ostatni przebieg pętli w bazie – tylko czasy i nazwy zadań z błędem (bez treści błędów i danych klientów) */
export async function recordHeartbeat(ctx: Ctx, s: LoopState): Promise<void> {
  await ctx.db.query(
    `INSERT INTO orchestrator_heartbeats(host_id, loop, interval_ms, stale_after_ms, started_at, finished_at, duration_ms, failed_tasks, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$6)
     ON CONFLICT (host_id, loop) DO UPDATE SET interval_ms=EXCLUDED.interval_ms, stale_after_ms=EXCLUDED.stale_after_ms, started_at=EXCLUDED.started_at,
       finished_at=EXCLUDED.finished_at, duration_ms=EXCLUDED.duration_ms, failed_tasks=EXCLUDED.failed_tasks, updated_at=EXCLUDED.updated_at`,
    [ctx.config.hostId, s.name, s.intervalMs, s.staleAfterMs, new Date(s.startedAt!), new Date(s.finishedAt!), s.durationMs,
      [...new Set(s.errors.map((e) => e.split(':')[0]!.slice(0, 40)))]],
  );
}

export function createLoops(ctx: Ctx, s: LoopSettings): Loop[] {
  const now = () => ctx.clock.now().getTime();
  const common = { now, log: ctx.log, onDone: (st: LoopState) => recordHeartbeat(ctx, st) };
  const loops = [
    new Loop({ ...common, name: 'maintenance', intervalMs: s.maintenanceMs, run: async () => ({ errors: (await runMaintenanceTick(ctx)).errors }) }),
    new Loop({ ...common, name: 'care', intervalMs: s.careMs, run: async () => ({ errors: (await runCareTick(ctx)).errors }) }),
  ];
  if (ctx.telegram) {
    loops.push(new Loop({
      ...common,
      name: 'telegram',
      intervalMs: s.telegramTimeoutSec * 1000 + TELEGRAM_IDLE_MS,
      run: async (signal) => {
        const t0 = performance.now();
        const r = await runTelegramTick(ctx, { timeoutSec: s.telegramTimeoutSec, signal });
        const instant = !r.updates && performance.now() - t0 < 1000;
        // 429 z getUpdates: czekamy tyle, ile kazał Telegram (retry_after)
        return { errors: r.errors, nextInMs: r.standby ? TELEGRAM_IDLE_MS : r.retryAfterMs ?? (r.errors.length || instant ? TELEGRAM_ERROR_MS : 0) };
      },
    }));
  }
  return loops;
}

/**
 * Pętla `live` (tylko z kluczem Firebase): push „są nowe dane” do telefonów z cukrem na blokadzie co 15 s (app-live-push.ts), testy alarmów z kolejki
 * (flushQueuedTests: test z aplikacji dochodzi w kilkanaście sekund, nie po ticku opieki) i zapas za telefonem (Telegram, SMS), którego czas minął (flushBackups). Celowo poza sondą zdrowia i tabelą orchestrator_heartbeats:
 * prawdziwe alarmy wysyła tick opieki, a awaria FCM nie może oznaczać orchestratora (i alarmów) jako niezdrowego.
 */
export function createLiveLoop(ctx: Ctx): Loop | null {
  if (!ctx.appPush) return null;
  return new Loop({
    name: 'live',
    intervalMs: LIVE_PUSH_EVERY_MS,
    now: () => ctx.clock.now().getTime(),
    log: ctx.log,
    run: async () => {
      const tests = await flushQueuedTests(ctx);
      // zapas za telefonem co 15 s, nie co minutę: ustawione „po 3 min” ma znaczyć 3 min, a nie do 4
      const backups = await flushBackups(ctx);
      return { errors: [...tests.errors, ...backups.errors, ...(await pushLiveUpdates(ctx)).errors] };
    },
  });
}

/**
 * tylko nazwy stojących pętli – czasy przebiegów i błędy są w logu i w orchestrator_heartbeats. `queue`: ostatni pomiar kolejki zadań (pętla utrzymania);
 * stojąca kolejka (webhooki, zakładanie instancji) też daje 503, z listą problemów w `queue` (AUD-119)
 */
export function healthOf(loops: Loop[], now: number, queue?: QueueHealth | null): { status: 'ok' | 'stale'; stale: LoopName[]; queue?: QueueHealth['problems'] } {
  const stale = loops.filter((l) => !l.fresh(now)).map((l) => l.name);
  const q = queue?.problems.length ? queue.problems : null;
  return { status: stale.length || q ? 'stale' : 'ok', stale, ...(q ? { queue: q } : {}) };
}

/** sonda to jedno krótkie żądanie z localhost; wolny albo nadmiarowy klient nie może trzymać gniazd procesu, który wysyła alarmy */
export const HEALTH_SERVER_LIMITS = {
  headersTimeoutMs: 3_000,
  requestTimeoutMs: 5_000,
  keepAliveTimeoutMs: 1_000,
  /** co ile Node sprawdza headersTimeout/requestTimeout (domyślnie 30 s – za rzadko dla powyższych) */
  checkIntervalMs: 1_000,
  maxHeaderSize: 4_096,
  maxHeadersCount: 20,
  maxConnections: 16,
};

/** GET|HEAD /healthz (node:http, bez zależności): 200 gdy wszystkie pętle świeże i kolejka nie stoi, 503 w przeciwnym razie; inne ścieżki 404, metody 405 */
export function startHealthServer(port: number, loops: Loop[], now: () => number, host = '127.0.0.1', limits = HEALTH_SERVER_LIMITS, queue: () => QueueHealth | null = () => null): Promise<Server> {
  const server = createServer({
    headersTimeout: limits.headersTimeoutMs, requestTimeout: limits.requestTimeoutMs, keepAliveTimeout: limits.keepAliveTimeoutMs,
    connectionsCheckingInterval: limits.checkIntervalMs, maxHeaderSize: limits.maxHeaderSize,
  }, (req, res) => {
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' };
    if ((req.url ?? '/').split('?')[0] !== '/healthz') {
      res.writeHead(404, headers).end('{"status":"not_found"}');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...headers, allow: 'GET, HEAD' }).end('{"status":"method_not_allowed"}');
      return;
    }
    const h = healthOf(loops, now(), queue());
    res.writeHead(h.status === 'ok' ? 200 : 503, headers).end(req.method === 'HEAD' ? undefined : JSON.stringify(h));
  });
  server.maxHeadersCount = limits.maxHeadersCount;
  server.maxConnections = limits.maxConnections;
  server.setTimeout(limits.requestTimeoutMs);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}
