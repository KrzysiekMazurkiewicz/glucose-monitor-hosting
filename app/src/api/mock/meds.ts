import type { FieldProblem, GlucoseUnit, InstanceDto, JournalEntryDto, MedicationDto, MedsFilterKind, MedsIntakeItemDto, MedsItemDto, MedsReadingItemDto, MedsViewDto, SubscriptionDto } from '../types';
import { FUTURE_SLACK_MS, READING_TYPES, type RuleIssue } from '../medsRules';
import { tzOf, unitsOf } from './journal';

/*
 * Leki i pomiary for the mock adapter: the same shapes and rules as the backend (backend/src/services/meds.ts). The state lives in
 * `db.meds[subscriptionId]`. HbA1c is not stored here: the view joins the `hba1c` entries of the Journal (read-only), like the backend.
 */

const DAY = 86_400_000;
const MAX_ITEMS = 1000;

type Slot = { subscription: SubscriptionDto; instance: InstanceDto | null };

export interface MockMeds {
  medications: MedicationDto[];
  intakes: MedsIntakeItemDto[];
  readings: MedsReadingItemDto[];
}
export const emptyMeds = (): MockMeds => ({ medications: [], intakes: [], readings: [] });

const MESSAGES: Record<RuleIssue['code'], (i: RuleIssue) => string> = {
  range: (i) => (i.rule ? `value must be between ${i.rule.min} and ${i.rule.max}` : 'value out of range'),
  decimals: (i) => (i.rule?.decimals === 0 ? 'a whole number is required' : `at most ${i.rule?.decimals ?? 1} decimal place`),
  unit: () => 'the unit does not match the type',
  required: () => 'this value is required',
  order: () => 'the systolic pressure must be higher than the diastolic',
  unexpected: () => 'value2 is only for blood pressure',
};

/** rule issues → the backend's `errors[]` (field, code `custom`, English message) */
export const toFieldProblems = (issues: RuleIssue[]): FieldProblem[] => issues.map((i) => ({ field: i.field, code: 'custom', message: MESSAGES[i.code](i) }));

/** `at` for a new or changed entry: not more than 5 minutes ahead and not older than 3 years */
export function atOutOfRange(atMs: number, now: number): boolean {
  return Number.isNaN(atMs) || atMs > now + FUTURE_SLACK_MS || atMs < now - 1095 * DAY;
}

const FILTER_KINDS: readonly string[] = ['intake', ...READING_TYPES, 'hba1c'];
export function parseKinds(kinds: MedsFilterKind[] | undefined): { set: Set<string> | null; bad: string[] } {
  if (!kinds?.length) return { set: null, bad: [] };
  return { set: new Set(kinds), bad: kinds.filter((k) => !FILTER_KINDS.includes(k)) };
}

export function buildMedsView(
  slot: Slot,
  state: MockMeds,
  journal: JournalEntryDto[],
  q: { from?: string; to?: string; days?: number; kinds?: MedsFilterKind[] },
  now: number,
): MedsViewDto {
  const to = q.to ? Date.parse(q.to) : now + FUTURE_SLACK_MS;
  const from = q.from ? Date.parse(q.from) : to - (q.days ?? 7) * DAY;
  const want = (k: string) => !q.kinds?.length || q.kinds.includes(k as MedsFilterKind);
  const inRange = (at: string) => Date.parse(at) >= from && Date.parse(at) <= to;
  const items: MedsItemDto[] = [
    ...(want('intake') ? state.intakes.filter((i) => inRange(i.at)) : []),
    ...state.readings.filter((r) => want(r.type) && inRange(r.at)),
    ...(want('hba1c')
      ? journal.filter((e) => e.kind === 'hba1c' && e.value != null && inRange(e.at)).map((e) => ({ id: e.id, source: 'journal' as const, kind: 'hba1c' as const, at: e.at, value: Number(e.value), note: e.note }))
      : []),
  ].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  const last: Record<string, string> = {};
  for (const i of state.intakes) if (!last[i.medicationId] || i.at > last[i.medicationId]!) last[i.medicationId] = i.at;
  const meds = [...state.medications].sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id));
  return {
    subscriptionId: slot.subscription.id,
    subdomain: slot.instance?.subdomain ?? null,
    units: unitsOf(slot) as GlucoseUnit,
    timeZone: tzOf(slot),
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    medications: meds,
    lastIntakes: last,
    items: items.slice(0, MAX_ITEMS),
    truncated: items.length > MAX_ITEMS,
  };
}

const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function buildMedsCsv(slot: Slot, state: MockMeds, journal: JournalEntryDto[], days: number, now: number): string {
  const from = now - days * DAY;
  const to = now + FUTURE_SLACK_MS;
  const tz = tzOf(slot);
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const inRange = (at: string) => Date.parse(at) >= from && Date.parse(at) <= to;
  const row = (at: string, kind: string, name: string | null, value: unknown, value2: unknown, unit: string, note: string | null) => [at, local.format(Date.parse(at)), kind, name, value, value2, unit, note];
  const rows = [
    ...state.intakes.filter((i) => inRange(i.at)).map((i) => row(i.at, 'intake', i.medication.name, i.dose, null, i.unit, i.note)),
    ...state.readings.filter((r) => inRange(r.at)).map((r) => row(r.at, r.type, null, r.value, r.value2, r.unit, r.note)),
    ...journal.filter((e) => e.kind === 'hba1c' && e.value != null && inRange(e.at)).map((e) => row(e.at, 'hba1c', null, e.value, null, '%', e.note)),
  ].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const head = ['time_utc', `time_local (${tz})`, 'kind', 'medication', 'value', 'value2', 'unit', 'note'];
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
