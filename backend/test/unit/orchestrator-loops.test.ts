import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Loop, healthOf, loopSettingsFromEnv, startHealthServer, type LoopResult } from '../../src/orchestrator/loops.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const s of stops.splice(0)) await s(); });

describe('ustawienia pętli z env', () => {
  it('domyślne wartości i walidacja zakresów', () => {
    expect(loopSettingsFromEnv({})).toEqual({ maintenanceMs: 60_000, careMs: 60_000, telegramTimeoutSec: 25, healthPort: 8081 });
    expect(loopSettingsFromEnv({ SCHEDULER_TICK_SECONDS: '120', CARE_TICK_SECONDS: '30', TELEGRAM_POLL_TIMEOUT_SECONDS: '50', ORCHESTRATOR_HEALTH_PORT: '0' }))
      .toEqual({ maintenanceMs: 120_000, careMs: 30_000, telegramTimeoutSec: 50, healthPort: 0 });
    expect(() => loopSettingsFromEnv({ TELEGRAM_POLL_TIMEOUT_SECONDS: '51' })).toThrow(/TELEGRAM_POLL_TIMEOUT_SECONDS/);
    expect(() => loopSettingsFromEnv({ CARE_TICK_SECONDS: '5' })).toThrow(/CARE_TICK_SECONDS/);
    expect(() => loopSettingsFromEnv({ SCHEDULER_TICK_SECONDS: 'abc' })).toThrow(/SCHEDULER_TICK_SECONDS/);
    expect(() => loopSettingsFromEnv({ ORCHESTRATOR_HEALTH_PORT: '70000' })).toThrow(/ORCHESTRATOR_HEALTH_PORT/);
  });
});

describe('Loop: osłona przed nakładaniem, izolacja błędów, rytm', () => {
  it('drugi przebieg w trakcie pierwszego nic nie robi', async () => {
    let runs = 0;
    const l = new Loop({ name: 'care', intervalMs: 1000, now: Date.now, run: async () => { runs++; await sleep(50); return { errors: [] }; } });
    const [a, b] = await Promise.all([l.runOnce(), l.runOnce()]);
    expect(a).toEqual({ errors: [] });
    expect(b).toBeNull();
    expect(runs).toBe(1);
    expect(l.state).toMatchObject({ runs: 1, running: false, errors: [] });
    expect(l.state.durationMs).toBeGreaterThanOrEqual(40);
  });

  it('wyjątek przebiegu = błąd w stanie, pętla chodzi dalej; heartbeat po każdym przebiegu (jego błąd nie zatrzymuje pętli)', async () => {
    let n = 0;
    const beats: number[] = [];
    const l = new Loop({
      name: 'maintenance', intervalMs: 10, now: Date.now,
      run: async () => { n++; if (n === 1) throw new Error('db down'); return { errors: n === 2 ? ['purge: boom'] : [] }; },
      onDone: async (s) => { beats.push(s.runs); if (s.runs === 2) throw new Error('heartbeat failed'); },
    });
    const ac = new AbortController();
    l.start(ac.signal);
    stops.push(() => l.stop());
    while (l.state.runs < 4) await sleep(5);
    ac.abort();
    await l.stop();
    expect(beats.slice(0, 4)).toEqual([1, 2, 3, 4]);
    expect(l.state.errors).toEqual([]);
  });

  it('rytm: następny przebieg po reszcie interwału albo po nextInMs; stop czeka na bieżący', async () => {
    const starts: number[] = [];
    let release!: () => void;
    const l = new Loop({
      name: 'telegram', intervalMs: 10_000, now: Date.now,
      run: async (): Promise<LoopResult> => {
        starts.push(Date.now());
        if (starts.length === 3) await new Promise<void>((r) => { release = r; });
        return { errors: [], nextInMs: 20 };
      },
    });
    const ac = new AbortController();
    l.start(ac.signal);
    while (starts.length < 3) await sleep(5);
    expect(starts[1]! - starts[0]!).toBeLessThan(1000);
    let stopped = false;
    const p = l.stop().then(() => { stopped = true; });
    await sleep(30);
    expect(stopped).toBe(false);
    release();
    await p;
    await sleep(40);
    expect(starts).toHaveLength(3);
  });

  it('świeżość: przed pierwszym przebiegiem liczona od startu, potem od końca ostatniego (N × interwał)', async () => {
    let t = 1_000_000;
    const l = new Loop({ name: 'care', intervalMs: 60_000, now: () => t, run: async () => ({ errors: [] }) });
    expect(l.state.staleAfterMs).toBe(180_000);
    t += 179_000;
    expect(l.fresh()).toBe(true);
    t += 2_000;
    expect(l.fresh()).toBe(false);
    await l.runOnce();
    expect(l.fresh()).toBe(true);
    t += 181_000;
    expect(l.fresh()).toBe(false);
  });
});

describe('GET /healthz (node:http)', () => {
  it('200 gdy wszystkie pętle świeże, 503 gdy któraś stoi; inne ścieżki 404; bez danych klientów', async () => {
    let t = 5_000_000;
    const a = new Loop({ name: 'maintenance', intervalMs: 60_000, now: () => t, run: async () => ({ errors: ['purge: x'] }) });
    const b = new Loop({ name: 'care', intervalMs: 10_000, now: () => t, run: async () => ({ errors: [] }) });
    await a.runOnce();
    await b.runOnce();
    const server = await startHealthServer(0, [a, b], () => t, '127.0.0.1');
    stops.push(() => new Promise<void>((r) => server.close(() => r())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const ok = await fetch(`${url}/healthz`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const body = await ok.json();
    expect(body).toMatchObject({ status: 'ok', loops: { maintenance: { fresh: true, failedTasks: 1, intervalMs: 60_000 }, care: { fresh: true } } });
    expect(JSON.stringify(body)).not.toContain('purge');

    t += 31_000; // care: 3 × 10 s minęło
    const stale = await fetch(`${url}/healthz`);
    expect(stale.status).toBe(503);
    expect(await stale.json()).toMatchObject({ status: 'stale', loops: { care: { fresh: false }, maintenance: { fresh: true } } });
    expect((await fetch(`${url}/other`)).status).toBe(404);
    expect((await fetch(`${url}/healthz`, { method: 'POST' })).status).toBe(404);
    expect(healthOf([], t).status).toBe('ok');
  });
});
