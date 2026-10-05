import type { Ctx } from '../ctx.js';
import { ENTERED_BY, type ProfileBlock, type TherapyProfile } from './glucose.js';

/*
 * Dziennik → Nightscout (zadanie orchestratora `journalSync`, co tick). API nie ma trasy do instancji, więc zapis
 * idzie stąd: wpisy w stanie `pending` trafiają do `/api/v1/treatments` (POST nowy, PUT zmieniony), usunięte w panelu
 * są kasowane (DELETE). Każdy wpis ma `enteredBy: GlucareHub` (dawne wpisy `GlucoHost` też są rozpoznawane) i `glucohost_id` – archiwum go pomija (bez dubli).
 * `glucohost_id` zostaje pod starą nazwą: to klucz techniczny wpisów już zapisanych w Nightscoutach klientów.
 *
 * Bezpieczeństwo dawkowania: domyślnie posiłek i insulina idą jako NOTATKA tekstowa (eventType `Note`, bez pól
 * `carbs` / `insulin`) – pętla (AAPS, Loop) ich nie użyje. Wartości (`Carb Correction` z `carbs`, `Correction Bolus`
 * z `insulin`) tylko po włączeniu i potwierdzeniu przez klienta oraz gdy instancja nie ma pętli (brak aktywności pętli
 * przez 7 dni). Opis wpisu, który dołącza do posiłku z pętli, jest zawsze tylko notatką.
 */

const DAY = 86_400_000;
/** pętla widziana w tym oknie = zapis wartości zablokowany */
export const LOOP_BLOCK_MS = 7 * DAY;
const MAX_ATTEMPTS = 20;

export interface SyncEntry {
  id: string;
  at: Date | string;
  kind: 'meal' | 'insulin' | 'activity' | 'note' | 'hba1c';
  title: string | null;
  carbs: number | string | null;
  insulin: number | string | null;
  minutes: number | null;
  intensity: string | null;
  value: number | string | null;
  tags: string[];
  note: string | null;
  attached_to: Date | string | null;
}

const WORDS: Record<string, { kinds: Record<SyncEntry['kind'], string>; carbs: string; units: string; min: string; intensity: Record<string, string>; about: string }> = {
  pl: { kinds: { meal: 'Posiłek', insulin: 'Insulina', activity: 'Ruch', note: 'Notatka', hba1c: 'HbA1c' }, carbs: 'g węglowodanów', units: 'j', min: 'min', intensity: { light: 'lekki', moderate: 'umiarkowany', hard: 'intensywny' }, about: 'opis posiłku' },
  en: { kinds: { meal: 'Meal', insulin: 'Insulin', activity: 'Activity', note: 'Note', hba1c: 'HbA1c' }, carbs: 'g carbs', units: 'U', min: 'min', intensity: { light: 'light', moderate: 'moderate', hard: 'hard' }, about: 'meal details' },
  de: { kinds: { meal: 'Mahlzeit', insulin: 'Insulin', activity: 'Bewegung', note: 'Notiz', hba1c: 'HbA1c' }, carbs: 'g KH', units: 'IE', min: 'Min.', intensity: { light: 'leicht', moderate: 'mittel', hard: 'intensiv' }, about: 'Mahlzeit-Details' },
};

const n = (v: number | string | null | undefined) => (v === null || v === undefined || v === '' ? null : Number(v));

/** czytelny opis wpisu w języku konta (to widzi rodzina w Nightscoucie / xDrip+) */
export function noteText(e: SyncEntry, locale: string): string {
  const w = WORDS[locale] ?? WORDS.en!;
  const nf = new Intl.NumberFormat(locale === 'pl' ? 'pl-PL' : locale === 'de' ? 'de-DE' : 'en-GB', { maximumFractionDigits: 2 });
  const parts: string[] = [];
  const head = e.attached_to ? `${w.kinds.meal} (${w.about})` : w.kinds[e.kind];
  parts.push(e.title ? `${head}: ${e.title}` : head);
  const carbs = n(e.carbs);
  const insulin = n(e.insulin);
  const value = n(e.value);
  if (carbs !== null) parts.push(`${nf.format(carbs)} ${w.carbs}`);
  if (insulin !== null) parts.push(`${nf.format(insulin)} ${w.units}`);
  if (e.minutes !== null && e.minutes !== undefined) parts.push(`${e.minutes} ${w.min}`);
  if (e.intensity && w.intensity[e.intensity]) parts.push(w.intensity[e.intensity]!);
  if (value !== null) parts.push(`${nf.format(value)}%`);
  let text = parts.join(' · ');
  if (e.tags?.length) text += ` ${e.tags.map((t) => `#${t}`).join(' ')}`;
  if (e.note) text += ` – ${e.note}`;
  return text.slice(0, 600);
}

/** dokument treatment dla Nightscouta; `values` = wolno zapisać węglowodany / insulinę jako wartości */
export function treatmentDoc(e: SyncEntry, o: { values: boolean; locale: string }): Record<string, unknown> {
  const base = {
    created_at: new Date(e.at).toISOString(),
    enteredBy: ENTERED_BY,
    notes: noteText(e, o.locale),
    glucohost_id: e.id,
    // Nightscout 15 scala wpisy bez identifier po (created_at, eventType) i przy takiej aktualizacji nie zwraca _id.
    // Id wpisu dziennika rozdziela wpisy z tą samą minutą i sprawia, że ponowienie POST oddaje to samo _id.
    identifier: e.id,
  };
  if (e.attached_to) return { ...base, eventType: 'Note' };
  if (e.kind === 'activity') return { ...base, eventType: 'Exercise', duration: e.minutes ?? 0 };
  const carbs = n(e.carbs);
  const insulin = n(e.insulin);
  if (o.values && e.kind === 'meal' && carbs !== null && carbs > 0) return { ...base, eventType: 'Carb Correction', carbs };
  if (o.values && e.kind === 'insulin' && insulin !== null && insulin > 0) return { ...base, eventType: 'Correction Bolus', insulin };
  return { ...base, eventType: 'Note' };
}

/** zapis wartości dozwolony: klient włączył i potwierdził, a instancja nie ma pętli */
export function valuesAllowed(p: { ns_values: boolean; ns_values_confirmed_at: Date | null; loop_seen_at: Date | null }, now: number): boolean {
  return !!p.ns_values && !!p.ns_values_confirmed_at && !(p.loop_seen_at && now - new Date(p.loop_seen_at).getTime() < LOOP_BLOCK_MS);
}

const idOf = (res: unknown): string | null => {
  const doc = Array.isArray(res) ? res[0] : res;
  return doc && typeof doc === 'object' && typeof (doc as { _id?: unknown })._id === 'string' ? (doc as { _id: string })._id : null;
};

const MGDL_PER_MMOL = 18.016;
const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** dokument profilu Nightscouta z profilu edytowanego w panelu (wartości w mg/dL → jednostki instancji) */
export function profileDoc(p: TherapyProfile, at: Date): Record<string, unknown> {
  const mmol = p.units === 'mmol';
  const g = (v: number) => (mmol ? Math.round((v / MGDL_PER_MMOL) * 10) / 10 : Math.round(v));
  const list = (b: ProfileBlock[], f: (v: number) => number = (v) => v) => b.map((x) => ({ time: hhmm(x.min), value: f(x.value), timeAsSeconds: x.min * 60 }));
  const store = {
    dia: p.dia ?? 5,
    carbratio: list(p.carbRatio),
    carbs_hr: 20,
    delay: 20,
    sens: list(p.sens, g),
    timezone: p.timezone ?? 'Europe/Warsaw',
    basal: list(p.basal),
    target_low: list(p.targetLow, g),
    target_high: list(p.targetHigh, g),
    units: mmol ? 'mmol' : 'mg/dl',
    startDate: new Date(0).toISOString(),
  };
  return {
    defaultProfile: p.name,
    store: { [p.name]: store },
    startDate: at.toISOString(),
    mills: at.getTime(),
    created_at: at.toISOString(),
    units: store.units,
    enteredBy: ENTERED_BY,
  };
}

/**
 * Profil edytowany w panelu → Nightscout: nowy dokument `/api/v1/profile` (najnowszy `startDate` = aktywny). Po zapisie
 * podgląd terapii pokazuje go od razu (glucose_snapshots.profile). Zmieniony w trakcie zapisu zostaje do kolejnego ticku.
 */
export async function syncProfiles(ctx: Ctx, opts: { budgetMs?: number; started?: number } = {}): Promise<{ written: number; failed: number }> {
  const out = { written: 0, failed: 0 };
  const client = ctx.nightscout;
  if (!client) return out;
  const started = opts.started ?? Date.now();
  const budget = opts.budgetMs ?? 20_000;
  const now = ctx.clock.now();
  const rows = (await ctx.db.query(
    `SELECT w.*, i.subdomain, i.api_secret_enc FROM ns_profile_writes w
       JOIN instances i ON i.id = w.instance_id AND i.status = 'running' AND i.host_id = $1 AND i.api_secret_enc IS NOT NULL
      WHERE w.state = 'pending' AND w.attempts < $2 ORDER BY w.requested_at LIMIT 50`,
    [ctx.config.hostId, MAX_ATTEMPTS],
  )).rows;
  for (const r of rows) {
    if (Date.now() - started > budget) break;
    try {
      const target = { subdomain: r.subdomain as string, apiSecret: ctx.secretBox.decrypt(r.api_secret_enc, `instances.api_secret:${r.instance_id}`) };
      const res = await client.send(target, 'POST', '/api/v1/profile', profileDoc(r.profile as TherapyProfile, now));
      const id = idOf(res);
      const done = await ctx.db.query(
        `UPDATE ns_profile_writes SET state='synced', synced_at=$3, ns_id=$4, error=NULL, attempts=0 WHERE instance_id=$1 AND requested_at=$2`,
        [r.instance_id, r.requested_at, now, id],
      );
      if (done.rowCount) {
        await ctx.db.query('UPDATE glucose_snapshots SET profile=$2, profile_at=$3 WHERE instance_id=$1', [r.instance_id, JSON.stringify({ ...r.profile, startDate: now.getTime() }), now]);
      }
      out.written += 1;
    } catch (e) {
      out.failed += 1;
      await ctx.db.query('UPDATE ns_profile_writes SET attempts=attempts+1, error=$3 WHERE instance_id=$1 AND requested_at=$2', [r.instance_id, r.requested_at, (e as Error).message.slice(0, 200)]);
    }
  }
  return out;
}

export async function syncJournal(ctx: Ctx, opts: { budgetMs?: number } = {}): Promise<{ written: number; deleted: number; failed: number; profiles: number }> {
  const out = { written: 0, deleted: 0, failed: 0, profiles: 0 };
  const client = ctx.nightscout;
  if (!client) return out;
  const started = Date.now();
  const budget = opts.budgetMs ?? 20_000;
  const now = ctx.clock.now();
  const rows = (await ctx.db.query(
    `SELECT e.*, i.id AS instance_id, i.subdomain, i.api_secret_enc, a.locale,
            COALESCE(p.journal_to_ns, true) AS journal_to_ns, COALESCE(p.ns_values, false) AS ns_values, p.ns_values_confirmed_at, g.loop_seen_at
       FROM journal_entries e
       JOIN instances i ON i.subscription_id = e.subscription_id AND i.status = 'running' AND i.host_id = $1 AND i.api_secret_enc IS NOT NULL
       JOIN accounts a ON a.id = e.account_id
       LEFT JOIN instance_prefs p ON p.instance_id = i.id
       LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
      WHERE e.ns_state = 'pending' AND e.ns_attempts < $2
      ORDER BY e.updated_at LIMIT 100`,
    [ctx.config.hostId, MAX_ATTEMPTS],
  )).rows;
  const secrets = new Map<string, string>();
  const secretOf = (instanceId: string, enc: string) => {
    if (!secrets.has(instanceId)) secrets.set(instanceId, ctx.secretBox.decrypt(enc, `instances.api_secret:${instanceId}`));
    return secrets.get(instanceId)!;
  };
  for (const r of rows) {
    if (Date.now() - started > budget) break;
    if (!r.journal_to_ns) {
      await ctx.db.query(`UPDATE journal_entries SET ns_state='none', ns_error=NULL WHERE id=$1 AND ns_state='pending'`, [r.id]);
      continue;
    }
    const target = { subdomain: r.subdomain as string, apiSecret: secretOf(r.instance_id, r.api_secret_enc) };
    const doc = treatmentDoc(r as SyncEntry, { values: valuesAllowed(r, now.getTime()), locale: r.locale ?? 'en' });
    try {
      let id: string | null = r.ns_id;
      if (id) {
        try {
          await client.send(target, 'PUT', '/api/v1/treatments', { ...doc, _id: id });
        } catch {
          // usunięty w Nightscoucie ręcznie – zapisz od nowa
          id = idOf(await client.send(target, 'POST', '/api/v1/treatments', [doc]));
        }
      } else {
        id = idOf(await client.send(target, 'POST', '/api/v1/treatments', [doc]));
      }
      if (!id) throw new Error('nightscout: no _id in the response');
      // zmieniony w trakcie zapisu → zostaje do kolejnego ticku
      await ctx.db.query(
        `UPDATE journal_entries SET ns_id=$2, ns_state=CASE WHEN updated_at=$3 THEN 'synced' ELSE 'pending' END, ns_synced_at=$4, ns_error=NULL, ns_attempts=0 WHERE id=$1`,
        [r.id, id, r.updated_at, now],
      );
      out.written += 1;
    } catch (e) {
      out.failed += 1;
      await ctx.db.query('UPDATE journal_entries SET ns_attempts=ns_attempts+1, ns_error=$2 WHERE id=$1', [r.id, (e as Error).message.slice(0, 200)]);
    }
  }
  const dels = (await ctx.db.query(
    `SELECT d.id, d.ns_id, i.id AS instance_id, i.subdomain, i.api_secret_enc FROM ns_deletions d
       JOIN instances i ON i.id = d.instance_id AND i.status = 'running' AND i.host_id = $1 AND i.api_secret_enc IS NOT NULL
      WHERE d.attempts < $2 ORDER BY d.id LIMIT 100`,
    [ctx.config.hostId, MAX_ATTEMPTS],
  )).rows;
  for (const d of dels) {
    if (Date.now() - started > budget) break;
    try {
      await client.send({ subdomain: d.subdomain, apiSecret: secretOf(d.instance_id, d.api_secret_enc) }, 'DELETE', `/api/v1/treatments/${encodeURIComponent(d.ns_id)}`);
      await ctx.db.query('DELETE FROM ns_deletions WHERE id=$1', [d.id]);
      out.deleted += 1;
    } catch {
      out.failed += 1;
      await ctx.db.query('UPDATE ns_deletions SET attempts=attempts+1 WHERE id=$1', [d.id]);
    }
  }
  const prof = await syncProfiles(ctx, { budgetMs: budget, started });
  out.profiles = prof.written;
  out.failed += prof.failed;
  return out;
}
