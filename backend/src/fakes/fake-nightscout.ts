import type { Clock } from '../domain/time.js';
import type { NightscoutReader } from '../ports.js';

/**
 * Udawane API Nightscouta (testy, tryb dev i staging na fake'ach): deterministyczne odczyty co 5 min (dwie sinusoidy zależne od
 * subdomeny albo krzywa z `curves`), posiłki z insuliną, ruch, wpisy sprzętu i devicestatus AAPS. `empty` = instancja bez danych, `failing` = nieosiągalna.
 */
export class FakeNightscoutReader implements NightscoutReader {
  readonly empty = new Set<string>();
  readonly failing = new Set<string>();
  calls: string[] = [];
  /** wpisy zapisane przez GlucareHub (POST/PUT/DELETE /api/v1/treatments), per subdomena */
  readonly written = new Map<string, Record<string, unknown>[]>();
  /** profile zapisane przez orchestrator (POST /api/v1/profile) – najnowszy zastępuje wbudowany */
  readonly profiles = new Map<string, Record<string, unknown>[]>();
  /** subdomeny bez pętli (devicestatus bez openaps) – instancja „pen / sam sensor” */
  readonly noLoop = new Set<string>();
  /** własna krzywa odczytów (czas ms → mg/dL) zamiast sinusoid – testy ze znanym przebiegiem, np. reakcją na posiłek */
  readonly curves = new Map<string, (t: number) => number>();
  /** ścieżki (wyrażenie per subdomena), na których Nightscout nie odpowiada w limicie czasu – błąd jak z czytnika HTTP, np. `/count=4500/` = statystyki 14 dni */
  readonly slowPaths = new Map<string, RegExp>();
  /** wywołania z własnym limitem czasu (`opts.timeoutMs`) – np. backfill 90 dni */
  readonly timeouts: { subdomain: string; path: string; timeoutMs: number }[] = [];
  private seq = 0;
  constructor(private clock: Clock) {}

  async send(i: { subdomain: string; apiSecret: string }, method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
    this.calls.push(`${i.subdomain} ${method} ${path}`);
    if (this.failing.has(i.subdomain)) throw new Error('fake nightscout: unreachable');
    const list = this.written.get(i.subdomain) ?? [];
    this.written.set(i.subdomain, list);
    if (method === 'POST' && path.startsWith('/api/v1/profile')) {
      const doc = { ...(body as Record<string, unknown>), _id: `fakep${(++this.seq).toString(16).padStart(19, '0')}` };
      this.profiles.set(i.subdomain, [...(this.profiles.get(i.subdomain) ?? []), doc]);
      return doc;
    }
    if (method === 'POST') {
      const docs = (Array.isArray(body) ? body : [body]) as Record<string, unknown>[];
      const out = docs.map((d) => ({ ...d, _id: `fake${(++this.seq).toString(16).padStart(20, '0')}` }));
      list.push(...out);
      return out;
    }
    if (method === 'PUT') {
      const d = body as Record<string, unknown>;
      const idx = list.findIndex((x) => x._id === d._id);
      if (idx < 0) throw new Error('fake nightscout: HTTP 404');
      list[idx] = { ...d };
      return d;
    }
    const id = path.split('/').pop();
    const idx = list.findIndex((x) => x._id === id);
    if (idx < 0) return { notFound: true };
    list.splice(idx, 1);
    return null;
  }

  async get(i: { subdomain: string; apiSecret: string }, path: string, opts?: { timeoutMs?: number }): Promise<unknown> {
    this.calls.push(`${i.subdomain} ${path}`);
    if (opts?.timeoutMs !== undefined) this.timeouts.push({ subdomain: i.subdomain, path, timeoutMs: opts.timeoutMs });
    if (this.failing.has(i.subdomain)) throw new Error('fake nightscout: unreachable');
    if (this.slowPaths.get(i.subdomain)?.test(path)) throw new Error(`nightscout ${path.split('?')[0]}: timeout after ${opts?.timeoutMs ?? 5000} ms`);
    const url = new URL(path, 'http://ns.invalid');
    const q = url.searchParams;
    const now = this.clock.now().getTime();
    const seed = [...i.subdomain].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 1000, 7) / 100;
    const empty = this.empty.has(i.subdomain);
    if (url.pathname.startsWith('/api/v1/entries')) {
      if (empty) return [];
      const from = Number(q.get('find[date][$gte]') ?? now - 86_400_000);
      const count = Number(q.get('count') ?? 10);
      const curve = this.curves.get(i.subdomain) ?? ((t: number) => 138 + 42 * Math.sin(t / 11_160_000 + seed) + 14 * Math.sin(t / 2_820_000 + seed * 2));
      const sgv = (t: number) => Math.round(curve(t));
      const out: Record<string, unknown>[] = [];
      for (let t = Math.floor((now - 60_000) / 300_000) * 300_000; t >= from && out.length < count; t -= 300_000) {
        const d = sgv(t) - sgv(t - 900_000);
        const direction = d > 15 ? 'SingleUp' : d > 5 ? 'FortyFiveUp' : d < -15 ? 'SingleDown' : d < -5 ? 'FortyFiveDown' : 'Flat';
        out.push({ type: 'sgv', sgv: sgv(t), date: t, dateString: new Date(t).toISOString(), direction });
      }
      return out;
    }
    if (url.pathname.startsWith('/api/v1/treatments')) {
      if (empty) return [];
      const ev = q.get('find[eventType]');
      const ago = (h: number) => new Date(now - h * 3_600_000).toISOString();
      if (ev === 'Sensor Start') return [{ eventType: ev, created_at: ago(8.5 * 24) }];
      if (ev === 'Site Change') return [{ eventType: ev, created_at: ago(36) }];
      if (ev === 'Insulin Change') return [{ eventType: ev, created_at: ago(48) }];
      if (ev === 'Profile Switch') return [{ eventType: ev, created_at: ago(30), profile: 'Dzień', percentage: 100, duration: 0 }];
      if (ev) return [];
      const from = Date.parse(q.get('find[created_at][$gte]') ?? new Date(now - 86_400_000).toISOString());
      const out: Record<string, unknown>[] = (this.written.get(i.subdomain) ?? []).filter((x) => Date.parse(String(x.created_at)) >= from);
      const day0 = Math.floor(now / 86_400_000) * 86_400_000;
      for (let d = Math.floor(from / 86_400_000) * 86_400_000; d <= day0; d += 86_400_000) {
        for (const [h, carbs, insulin] of [[7.5, 35, 2.8], [12.5, 45, 3.2], [18.5, 40, 3]] as const) {
          const t = d + h * 3_600_000;
          if (t >= from && t <= now) out.push({ eventType: 'Meal Bolus', created_at: new Date(t).toISOString(), carbs, insulin });
        }
        const ex = d + 16 * 3_600_000;
        if (ex >= from && ex <= now) out.push({ eventType: 'Exercise', created_at: new Date(ex).toISOString(), duration: 45 });
        // pętla: bazy tymczasowe (AAPS wysyła je jako treatments „Temp Basal”)
        if (!this.noLoop.has(i.subdomain)) {
          for (const [h, rate] of [[2, 0.3], [9, 1.1], [21, 0]] as const) {
            const tb = d + h * 3_600_000;
            if (tb >= from && tb <= now) out.push({ eventType: 'Temp Basal', created_at: new Date(tb).toISOString(), absolute: rate, rate, duration: 120 });
          }
        }
      }
      return out.sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)));
    }
    if (url.pathname.startsWith('/api/v1/profile')) {
      const own = this.profiles.get(i.subdomain);
      if (own?.length) return [own[own.length - 1]];
      if (empty) return [];
      // profil Nightscouta: bazy, przeliczniki, wrażliwość, cele (mg/dL), czas działania insuliny
      return [{
        defaultProfile: 'Dzień', startDate: new Date(now - 30 * 86_400_000).toISOString(), created_at: new Date(now - 30 * 86_400_000).toISOString(),
        store: {
          'Dzień': {
            dia: 5, units: 'mg/dl', timezone: 'Europe/Warsaw',
            basal: [{ time: '00:00', value: 0.6, timeAsSeconds: 0 }, { time: '06:00', value: 0.85, timeAsSeconds: 21600 }, { time: '12:00', value: 0.7, timeAsSeconds: 43200 }, { time: '22:00', value: 0.55, timeAsSeconds: 79200 }],
            carbratio: [{ time: '00:00', value: 10, timeAsSeconds: 0 }, { time: '06:00', value: 8, timeAsSeconds: 21600 }, { time: '11:00', value: 11, timeAsSeconds: 39600 }],
            sens: [{ time: '00:00', value: 45, timeAsSeconds: 0 }, { time: '07:00', value: 40, timeAsSeconds: 25200 }],
            target_low: [{ time: '00:00', value: 100, timeAsSeconds: 0 }],
            target_high: [{ time: '00:00', value: 120, timeAsSeconds: 0 }],
          },
        },
      }];
    }
    if (url.pathname.startsWith('/api/v1/devicestatus')) {
      if (empty || this.noLoop.has(i.subdomain)) return [];
      const at = new Date(now - 180_000).toISOString();
      return [{
        created_at: at, device: 'openaps://AndroidAPS',
        openaps: { iob: { iob: 1.2, timestamp: at }, suggested: { COB: 20, predBGs: { IOB: [142, 144, 146, 149, 151, 153, 155] } }, enacted: { rate: 0.4, duration: 30, timestamp: new Date(now - 60_000).toISOString() } },
        uploader: { battery: 64 }, pump: { battery: { percent: 40 }, reservoir: 87 },
      }];
    }
    return [];
  }
}
