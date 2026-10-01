import type { Clock } from '../domain/time.js';
import type { NightscoutReader } from '../ports.js';

/**
 * Udawane API Nightscouta (testy, tryb dev i staging na fake'ach): deterministyczne odczyty co 5 min (dwie sinusoidy zależne od
 * subdomeny), posiłki z insuliną, ruch, wpisy sprzętu i devicestatus AAPS. `empty` = instancja bez danych, `failing` = nieosiągalna.
 */
export class FakeNightscoutReader implements NightscoutReader {
  readonly empty = new Set<string>();
  readonly failing = new Set<string>();
  calls: string[] = [];
  constructor(private clock: Clock) {}

  async get(i: { subdomain: string; apiSecret: string }, path: string): Promise<unknown> {
    this.calls.push(`${i.subdomain} ${path}`);
    if (this.failing.has(i.subdomain)) throw new Error('fake nightscout: unreachable');
    const url = new URL(path, 'http://ns.invalid');
    const q = url.searchParams;
    const now = this.clock.now().getTime();
    const seed = [...i.subdomain].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 1000, 7) / 100;
    const empty = this.empty.has(i.subdomain);
    if (url.pathname.startsWith('/api/v1/entries')) {
      if (empty) return [];
      const from = Number(q.get('find[date][$gte]') ?? now - 86_400_000);
      const count = Number(q.get('count') ?? 10);
      const sgv = (t: number) => Math.round(138 + 42 * Math.sin(t / 11_160_000 + seed) + 14 * Math.sin(t / 2_820_000 + seed * 2));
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
      if (ev) return [];
      const from = Date.parse(q.get('find[created_at][$gte]') ?? new Date(now - 86_400_000).toISOString());
      const out: Record<string, unknown>[] = [];
      const day0 = Math.floor(now / 86_400_000) * 86_400_000;
      for (let d = Math.floor(from / 86_400_000) * 86_400_000; d <= day0; d += 86_400_000) {
        for (const [h, carbs, insulin] of [[7.5, 35, 2.8], [12.5, 45, 3.2], [18.5, 40, 3]] as const) {
          const t = d + h * 3_600_000;
          if (t >= from && t <= now) out.push({ eventType: 'Meal Bolus', created_at: new Date(t).toISOString(), carbs, insulin });
        }
        const ex = d + 16 * 3_600_000;
        if (ex >= from && ex <= now) out.push({ eventType: 'Exercise', created_at: new Date(ex).toISOString(), duration: 45 });
      }
      return out.sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)));
    }
    if (url.pathname.startsWith('/api/v1/devicestatus')) {
      if (empty) return [];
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
