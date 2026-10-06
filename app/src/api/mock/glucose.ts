import type { GlucoseDirection, GlucoseItemDto, GlucoseReading, GlucoseTreatmentDto, InstanceDto, SubscriptionDto } from '../types';

/*
 * Synthetic GET /v1/me/glucose for the mock adapter – the same shapes the backend snapshot has, from the same two
 * sine waves the backend's fake Nightscout uses (seeded by the subdomain, so every instance looks different and
 * stays stable between reloads). The first instance runs a loop (AAPS); the others are pens / plain CGM.
 */

const MIN5 = 300_000;
const HOUR = 3_600_000;

export function seedOf(subdomain: string): number {
  return [...subdomain].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 1000, 7) / 100;
}

export function sgvAt(t: number, seed: number): number {
  return Math.round(138 + 42 * Math.sin(t / 11_160_000 + seed) + 14 * Math.sin(t / 2_820_000 + seed * 2));
}

function direction(d: number): GlucoseDirection {
  return d > 15 ? 'SingleUp' : d > 5 ? 'FortyFiveUp' : d < -15 ? 'SingleDown' : d < -5 ? 'FortyFiveDown' : 'Flat';
}

function readings(from: number, to: number, seed: number): GlucoseReading[] {
  const out: GlucoseReading[] = [];
  for (let t = Math.floor(from / MIN5) * MIN5 + MIN5; t <= to; t += MIN5) {
    const v = sgvAt(t, seed);
    out.push([t, v, direction(v - sgvAt(t - 3 * MIN5, seed))]);
  }
  return out;
}

function stats(rs: GlucoseReading[], from: number, to: number) {
  const n = rs.length;
  const bands = [0, 0, 0, 0, 0];
  let sum = 0;
  for (const [, v] of rs) {
    sum += v;
    bands[v < 54 ? 0 : v < 70 ? 1 : v <= 180 ? 2 : v <= 250 ? 3 : 4]! += 1;
  }
  const mean = n ? sum / n : null;
  const sd = n > 1 && mean !== null ? Math.sqrt(rs.reduce((a, [, v]) => a + (v - mean) ** 2, 0) / (n - 1)) : null;
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const days = Math.max(0, Math.round((to - from) / (24 * HOUR)));
  return {
    from, to, readings: n, expected: Math.max(1, Math.floor((to - from) / MIN5)),
    bands: bands.map((b) => (n ? r1((b / n) * 100) : 0)),
    mean: mean !== null ? Math.round(mean) : null,
    gmi: mean !== null ? r1(3.31 + 0.02392 * mean) : null,
    cv: sd !== null && mean ? r1((sd / mean) * 100) : null,
    nights: { total: days, calm: Math.max(0, days - Math.round(days / 7)) },
  };
}

export function mockGlucose(slots: { subscription: SubscriptionDto; instance: InstanceDto | null }[], now = Date.now()): GlucoseItemDto[] {
  return slots
    .filter((x) => x.instance && x.subscription.status !== 'deleted')
    .map(({ subscription, instance }, idx) => {
      const ins = instance!;
      const running = ins.state === 'online';
      const seed = seedOf(ins.subdomain);
      const units = (ins.settings?.units as string | undefined) === 'mmol' ? 'mmol' : 'mg/dl';
      if (!running) {
        return { subscriptionId: subscription.id, instanceId: ins.id, subdomain: ins.subdomain, units, unreachable: false, fetchedAt: null, readings: [], treatments: [], loop: null, device: null, stats14: null };
      }
      // the third instance shows the "no new data" case: its uploader stopped 47 minutes ago
      const lastAt = idx === 2 ? now - 47 * 60_000 : now - 60_000;
      const day = readings(now - 24 * HOUR, lastAt, seed);
      const at = (h: number) => now - h * HOUR;
      const treatments: GlucoseTreatmentDto[] = ([
        { at: at(7.5), kind: 'meal', carbs: 35 },
        { at: at(7.5), kind: 'insulin', insulin: 2.8 },
        { at: at(5), kind: 'activity', minutes: 45 },
        { at: at(2.5), kind: 'meal', carbs: 45 },
        ...(idx === 0 ? [] : [{ at: at(2.5), kind: 'insulin' as const, insulin: 4 }]),
      ] satisfies GlucoseTreatmentDto[]).sort((a, b) => a.at - b.at);
      const loop = idx === 0
        ? { app: 'AAPS', at: now - 3 * 60_000, iob: 1.2, cob: 20, basalRate: 0.4, basalMinutesLeft: 30, forecast: Array.from({ length: 7 }, (_, i) => sgvAt(now + i * MIN5, seed)) }
        : null;
      const from14 = now - 14 * 24 * HOUR;
      return {
        subscriptionId: subscription.id,
        instanceId: ins.id,
        subdomain: ins.subdomain,
        units,
        unreachable: false,
        fetchedAt: new Date(now - 30_000).toISOString(),
        readings: day,
        treatments,
        loop,
        device: {
          uploaderBattery: idx === 0 ? 18 : 76 - idx * 11,
          pumpBattery: idx === 0 ? 40 : null,
          pumpReservoir: idx === 0 ? 87 : null,
          sensorStartedAt: now - (idx === 0 ? 9 : 4 + idx * 4) * 24 * HOUR,
          siteChangedAt: idx === 0 ? now - 36 * HOUR : null,
          insulinChangedAt: idx === 0 ? now - 48 * HOUR : null,
        },
        stats14: stats(readings(from14, lastAt, seed), from14, now),
        basal: idx === 0 ? mockBasal(now) : null,
        events: idx === 0
          ? [
              { at: at(20), kind: 'profile' as const, name: 'Dzień', percent: 100, minutes: 0 },
              { at: at(1), kind: 'profile' as const, name: 'Dzień', percent: 120, minutes: 120 },
              { at: at(0.75), kind: 'target' as const, minutes: 60, low: 140, high: 160, reason: 'Activity' },
            ]
          : [],
      };
    });
}

/** the backend's fake Nightscout: profile basal 0.6 / 0.85 / 0.7 / 0.55 U/h and loop temp basals at 02, 09 and 21 UTC (120 min) */
function mockBasal(now: number): NonNullable<GlucoseItemDto['basal']> {
  const temps: { at: number; rate: number; minutes: number }[] = [];
  const day0 = Math.floor(now / (24 * HOUR)) * 24 * HOUR;
  for (const d of [day0 - 24 * HOUR, day0]) {
    for (const [h, rate] of [[2, 0.3], [9, 1.1], [21, 0]] as const) {
      const at = d + h * HOUR;
      if (at <= now && at + 120 * 60_000 >= now - 24 * HOUR) temps.push({ at, rate, minutes: 120 });
    }
  }
  return { timeZone: 'Europe/Warsaw', schedule: [{ min: 0, value: 0.6 }, { min: 360, value: 0.85 }, { min: 720, value: 0.7 }, { min: 1320, value: 0.55 }], temps };
}
