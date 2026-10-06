import type { Document, Filter, MongoClient } from 'mongodb';
import type { Clock } from '../../src/domain/time.js';
import type { NightscoutReader } from '../../src/ports.js';

type Collection = 'entries' | 'treatments' | 'devicestatus';
/** Nightscout adds `dateField >= now - 4 days` when a query has no constraint on it (lib/server/query.js, deltaAgo = TWO_DAYS * 2) */
const DEFAULT_DELTA_AGO = 4 * 86_400_000;
const DATE_FIELD: Record<Collection, string> = { entries: 'date', treatments: 'created_at', devicestatus: 'created_at' };
const OPS = new Set(['$gte', '$gt', '$lte', '$lt']);

/**
 * Nightscout API v1 (read side) answered straight from the instance databases of a real mongod – the same documents a change stream
 * sees, so a test can compare "polled over HTTP" with "applied from the stream" on identical data. Query semantics of cgm-remote-monitor 15
 * that the orchestrator relies on: `find[<field>][$gte|$gt|$lte|$lt]` and `find[<field>]=<value>` (`date` as a number, `created_at` as an
 * ISO string, the rest as given), the last 4 days without a constraint on the date field, newest first (ties: last inserted first), `count`
 * (default 10), `/entries/sgv.json` only `type: 'sgv'`, `/profile.json` newest `startDate` first.
 */
export class MongoNightscout implements NightscoutReader {
  calls: string[] = [];
  constructor(private readonly client: MongoClient, private readonly dbOf: (subdomain: string) => string, private readonly clock: Clock) {}

  async send(): Promise<unknown> {
    throw new Error('MongoNightscout: writes go to Mongo directly in these tests');
  }

  async get(i: { subdomain: string; apiSecret: string }, path: string): Promise<unknown> {
    this.calls.push(`${i.subdomain} ${path}`);
    const url = new URL(path, 'http://ns.invalid');
    const db = this.client.db(this.dbOf(i.subdomain));
    const count = Number(url.searchParams.get('count') ?? 10);
    if (url.pathname.startsWith('/api/v1/profile')) {
      return strip(await db.collection('profile').find({}).sort({ startDate: -1, _id: -1 }).limit(count).toArray());
    }
    const collection: Collection | null = url.pathname.startsWith('/api/v1/entries') ? 'entries'
      : url.pathname.startsWith('/api/v1/treatments') ? 'treatments'
        : url.pathname.startsWith('/api/v1/devicestatus') ? 'devicestatus' : null;
    if (!collection) return [];
    const dateField = DATE_FIELD[collection];
    const value = (field: string, v: string): number | string => (field === 'date' ? parseInt(v, 10) : field === 'created_at' ? new Date(v).toISOString() : v);
    const filter: Record<string, unknown> = {};
    for (const [k, v] of url.searchParams) {
      const m = /^find\[([^\]]+)\](?:\[(\$[a-z]+)\])?$/.exec(k);
      if (!m) continue;
      const field = m[1]!;
      if (m[2] && OPS.has(m[2])) filter[field] = { ...(filter[field] as object | undefined), [m[2]]: value(field, v) };
      else if (!m[2]) filter[field] = value(field, v);
    }
    if (filter[dateField] === undefined) {
      const min = this.clock.now().getTime() - DEFAULT_DELTA_AGO;
      filter[dateField] = { $gte: dateField === 'date' ? min : new Date(min).toISOString() };
    }
    if (collection === 'entries' && url.pathname.includes('/sgv')) filter.type = 'sgv';
    const docs = await db.collection(collection).find(filter as Filter<Document>).sort({ [dateField]: -1, _id: -1 }).limit(count).toArray();
    return strip(docs);
  }
}

/** JSON over HTTP: ObjectId becomes a string, like Nightscout's answer */
function strip(docs: Document[]): Record<string, unknown>[] {
  return docs.map((d) => JSON.parse(JSON.stringify(d)) as Record<string, unknown>);
}
