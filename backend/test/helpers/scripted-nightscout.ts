import type { Clock } from '../../src/domain/time.js';
import type { NightscoutReader } from '../../src/ports.js';

type Doc = Record<string, unknown>;
type Collection = 'entries' | 'treatments' | 'devicestatus';

/** NS applies `dateField >= now - 4 days` when a query has no constraint on it (lib/server/query.js, deltaAgo = TWO_DAYS * 2) */
const DEFAULT_DELTA_AGO = 4 * 86_400_000;
const DATE_FIELD: Record<Collection, string> = { entries: 'date', treatments: 'created_at', devicestatus: 'created_at' };

/**
 * A Nightscout API v1 double backed by plain document lists, with the query semantics the orchestrator relies on
 * (cgm-remote-monitor 15, lib/server/query.js + entries/treatments/devicestatus storage):
 * - `find[<field>][$gte|$gt|$lte|$lt]` and `find[<field>]=<value>`; `date` is compared as a number (walker parseInt),
 *   `created_at` as a normalised ISO string, everything else as given;
 * - without a constraint on the collection's date field, only the last 4 days are returned;
 * - sorted newest first by `date` / `created_at` (ties: last inserted first), then `count`;
 * - `/api/v1/entries/sgv.json` only returns `type: 'sgv'`;
 * - entries are upserted by (date, type) like NS upserts by (sysTime, type) – `addEntry(..., { duplicate: true })` stores a
 *   second document with the same date anyway (a direct database write, an old Nightscout).
 * Unlike FakeNightscoutReader nothing is generated: tests add exactly the documents they need.
 */
export class ScriptedNightscout implements NightscoutReader {
  readonly failing = new Set<string>();
  /** subdomains whose Nightscout ignores `find[...]` filters (returns the newest `count` documents) */
  readonly ignoreFilters = new Set<string>();
  calls: string[] = [];
  private data = new Map<string, Record<Collection, Doc[]>>();
  private seq = 0;
  constructor(private clock: Clock) {}

  private store(subdomain: string): Record<Collection, Doc[]> {
    let s = this.data.get(subdomain);
    if (!s) this.data.set(subdomain, (s = { entries: [], treatments: [], devicestatus: [] }));
    return s;
  }

  addEntry(subdomain: string, doc: Doc, o: { duplicate?: boolean } = {}): void {
    const list = this.store(subdomain).entries;
    const d: Doc = { type: 'sgv', ...doc, _seq: ++this.seq };
    const i = o.duplicate ? -1 : list.findIndex((x) => x.date === d.date && x.type === d.type);
    if (i >= 0) list[i] = { ...d, _seq: list[i]!._seq };
    else list.push(d);
  }

  /** a CGM reading every `stepMin` minutes from `from` to `to` (inclusive), value from `mgdl(t)` */
  addReadings(subdomain: string, from: number, to: number, mgdl: (t: number) => number, stepMin = 5): void {
    for (let t = from; t <= to; t += stepMin * 60_000) this.addEntry(subdomain, { sgv: Math.round(mgdl(t)), date: t, dateString: new Date(t).toISOString(), direction: 'Flat' });
  }

  addTreatment(subdomain: string, doc: Doc): void {
    const created = doc.created_at;
    this.store(subdomain).treatments.push({ ...doc, ...(typeof created === 'string' ? { created_at: new Date(created).toISOString() } : {}), _seq: ++this.seq });
  }

  addDeviceStatus(subdomain: string, doc: Doc): void {
    this.store(subdomain).devicestatus.push({ ...doc, _seq: ++this.seq });
  }

  /** removes documents matching `pred` (deleted in Nightscout) */
  remove(subdomain: string, collection: Collection, pred: (d: Doc) => boolean): void {
    const s = this.store(subdomain);
    s[collection] = s[collection].filter((d) => !pred(d));
  }

  /** mutates documents matching `pred` in place (edited in Nightscout) */
  edit(subdomain: string, collection: Collection, pred: (d: Doc) => boolean, patch: Doc): void {
    const s = this.store(subdomain);
    s[collection] = s[collection].map((d) => (pred(d) ? { ...d, ...patch } : d));
  }

  /** copies every document of `from` to `to` (same data behind two instances) */
  mirror(from: string, to: string): void {
    const s = this.store(from);
    this.data.set(to, { entries: s.entries.map((d) => ({ ...d })), treatments: s.treatments.map((d) => ({ ...d })), devicestatus: s.devicestatus.map((d) => ({ ...d })) });
  }

  async send(): Promise<unknown> {
    throw new Error('ScriptedNightscout: writes are not scripted');
  }

  async get(i: { subdomain: string; apiSecret: string }, path: string): Promise<unknown> {
    this.calls.push(`${i.subdomain} ${path}`);
    if (this.failing.has(i.subdomain)) throw new Error('scripted nightscout: unreachable');
    const url = new URL(path, 'http://ns.invalid');
    const collection: Collection | null = url.pathname.startsWith('/api/v1/entries') ? 'entries'
      : url.pathname.startsWith('/api/v1/treatments') ? 'treatments'
        : url.pathname.startsWith('/api/v1/devicestatus') ? 'devicestatus' : null;
    if (!collection) return [];
    const dateField = DATE_FIELD[collection];
    const numeric = (field: string) => field === 'date';
    const norm = (field: string, v: string): number | string => (numeric(field) ? parseInt(v, 10) : field === 'created_at' ? new Date(v).toISOString() : v);
    const conds: { field: string; op: string; value: number | string }[] = [];
    for (const [k, v] of url.searchParams) {
      const m = /^find\[([^\]]+)\](?:\[(\$gte|\$gt|\$lte|\$lt)\])?$/.exec(k);
      if (m) conds.push({ field: m[1]!, op: m[2] ?? '$eq', value: norm(m[1]!, v) });
    }
    if (!conds.some((c) => c.field === dateField)) {
      const min = this.clock.now().getTime() - DEFAULT_DELTA_AGO;
      conds.push({ field: dateField, op: '$gte', value: numeric(dateField) ? min : new Date(min).toISOString() });
    }
    const ignore = this.ignoreFilters.has(i.subdomain);
    const test = (d: Doc) => conds.every(({ field, op, value }) => {
      const x = d[field] as number | string | undefined;
      if (x === undefined || typeof x !== typeof value) return false;
      return op === '$gte' ? x >= value : op === '$gt' ? x > value : op === '$lte' ? x <= value : op === '$lt' ? x < value : x === value;
    });
    const typeOk = (d: Doc) => collection !== 'entries' || !url.pathname.includes('/sgv') || d.type === 'sgv';
    const key = (d: Doc) => d[dateField] as number | string;
    const out = this.store(i.subdomain)[collection]
      .filter((d) => typeOk(d) && (ignore || test(d)))
      .sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : (b._seq as number) - (a._seq as number)));
    const count = Number(url.searchParams.get('count') ?? 10);
    return out.slice(0, count).map(({ _seq, ...d }) => ({ ...d }));
  }
}
