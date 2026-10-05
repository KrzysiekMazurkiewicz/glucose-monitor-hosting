import type { FieldProblem, ModeActivateInput, ModeDto, ModeHistoryDto, ModeInput, ModePresetDto, ModesDto } from '../types';

/*
 * Opieka › Tryby in the mock: the same bounds, rules and errors as the backend (backend/src/services/mode-rules.ts and modes.ts).
 * A mode changes only the low threshold, the high threshold and the snooze of those two alarms (mg/dL, minutes). The effective low is
 * max(the person's own threshold, the mode), the effective high is the mode's value, "very low" and "no data" are never touched.
 * Nothing runs in the background here, so ended activations are closed lazily on every read and write.
 */

export const MODE_LIMITS = {
  low: { min: 60, max: 120 },
  high: { min: 140, max: 350 },
  snoozeMin: { min: 5, max: 30 },
  nameMax: 40,
  maxModes: 12,
  minDurationMin: 5,
  maxDurationMin: 10_080,
  defaultSnoozeMin: 15,
  historyLimit: 20,
} as const;

export const MODE_PRESETS: ModePresetDto[] = [
  { key: 'sport', kind: 'activity', lowThreshold: 90, highThreshold: null, snoozeMin: null },
  { key: 'illness', kind: 'illness', lowThreshold: 80, highThreshold: 200, snoozeMin: null },
  { key: 'night', kind: 'day', lowThreshold: 80, highThreshold: null, snoozeMin: null },
];

const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.,+/()-]*$/u;
const KINDS = ['day', 'illness', 'activity'];

export interface MockActivation extends ModeInput {
  id: string;
  modeId: string | null;
  startedAt: string;
  endsAt: string;
  openEnded: boolean;
  startedBy: string;
  endedAt: string | null;
  endedReason: ModeHistoryDto['endedReason'] | null;
}

export interface MockModes {
  modes: Record<string, ModeDto[]>;
  activations: Record<string, MockActivation[]>;
}

export const emptyModes = (): MockModes => ({ modes: {}, activations: {} });

/** the same checks as the backend (a value outside a bound is an error, never clipped); `null` = no change of that value */
export function validateModeInput(b: ModeInput): FieldProblem[] {
  const errors: FieldProblem[] = [];
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (name.length < 1 || name.length > MODE_LIMITS.nameMax || !NAME_RE.test(name)) errors.push({ field: 'name', code: 'invalid_string', message: `1–${MODE_LIMITS.nameMax}` });
  if (!KINDS.includes(b.kind)) errors.push({ field: 'kind', code: 'invalid_enum_value', message: KINDS.join(', ') });
  const chk = (field: string, v: number | null, bound: { min: number; max: number }) => {
    if (v !== null && v !== undefined && (!Number.isInteger(v) || v < bound.min || v > bound.max)) errors.push({ field, code: 'out_of_range', message: `${bound.min}–${bound.max}` });
  };
  chk('lowThreshold', b.lowThreshold, MODE_LIMITS.low);
  chk('highThreshold', b.highThreshold, MODE_LIMITS.high);
  chk('snoozeMin', b.snoozeMin, MODE_LIMITS.snoozeMin);
  return errors;
}

/** `{ endsAt, openEnded }` for an activation at `now` (ms), or the field errors the backend answers with */
export function resolveEnd(b: ModeActivateInput, now: number): { endsAt: number; openEnded: boolean } | FieldProblem[] {
  const { minDurationMin: min, maxDurationMin: max } = MODE_LIMITS;
  if (b.durationMin !== undefined && b.endsAt !== undefined) return [{ field: 'endsAt', code: 'conflict', message: 'durationMin or endsAt, not both' }];
  if (b.durationMin !== undefined) {
    if (!Number.isInteger(b.durationMin) || b.durationMin < min || b.durationMin > max) return [{ field: 'durationMin', code: 'out_of_range', message: `${min}–${max}` }];
    return { endsAt: now + b.durationMin * 60_000, openEnded: false };
  }
  if (b.endsAt !== undefined) {
    const t = Date.parse(b.endsAt);
    if (!Number.isFinite(t) || t < now + min * 60_000 || t > now + max * 60_000) return [{ field: 'endsAt', code: 'out_of_range', message: `+${min} min – +${max / 1440} d` }];
    return { endsAt: t, openEnded: false };
  }
  return { endsAt: now + max * 60_000, openEnded: true };
}

/** ends the activations whose time has passed (reason `expired`, end = `endsAt`), like the orchestrator tick does */
export function closeStale(m: MockModes, subscriptionId: string, now: number): void {
  for (const a of m.activations[subscriptionId] ?? []) {
    if (a.endedAt === null && Date.parse(a.endsAt) <= now) Object.assign(a, { endedAt: a.endsAt, endedReason: 'expired' as const });
  }
}

/** ends the open activation(s) at `now`; one that is already past its end counts as expired, not as `reason` */
export function endOpen(m: MockModes, subscriptionId: string, now: number, reason: 'manual' | 'replaced' | 'deleted', modeId?: string): number {
  let n = 0;
  for (const a of m.activations[subscriptionId] ?? []) {
    if (a.endedAt !== null || (modeId !== undefined && a.modeId !== modeId)) continue;
    const past = Date.parse(a.endsAt) <= now;
    Object.assign(a, { endedAt: past ? a.endsAt : new Date(now).toISOString(), endedReason: past ? ('expired' as const) : reason });
    n += 1;
  }
  return n;
}

export interface ModesBase {
  subscriptionId: string;
  instanceId: string;
  subdomain: string;
  units: 'mg/dl' | 'mmol';
  timeZone: string;
  low: { threshold: number; enabled: boolean };
  high: { threshold: number; enabled: boolean };
}

/** the whole screen of one person; closes ended activations first */
export function modesView(m: MockModes, base: ModesBase, now: number): ModesDto {
  closeStale(m, base.subscriptionId, now);
  const all = m.activations[base.subscriptionId] ?? [];
  const open = all.filter((a) => a.endedAt === null && Date.parse(a.startedAt) <= now && Date.parse(a.endsAt) > now).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  const clean = ({ endedAt: _e, endedReason: _r, ...rest }: MockActivation) => rest;
  return {
    subscriptionId: base.subscriptionId,
    instanceId: base.instanceId,
    subdomain: base.subdomain,
    timeZone: base.timeZone,
    units: base.units,
    bounds: {
      low: { ...MODE_LIMITS.low }, high: { ...MODE_LIMITS.high }, snoozeMin: { ...MODE_LIMITS.snoozeMin }, nameMax: MODE_LIMITS.nameMax, maxModes: MODE_LIMITS.maxModes,
      minDurationMin: MODE_LIMITS.minDurationMin, maxDurationMin: MODE_LIMITS.maxDurationMin, defaultSnoozeMin: MODE_LIMITS.defaultSnoozeMin,
    },
    base: { low: { ...base.low }, high: { ...base.high } },
    presets: MODE_PRESETS.map((p) => ({ ...p })),
    modes: [...(m.modes[base.subscriptionId] ?? [])].sort((a, b) => a.name.toLocaleLowerCase().localeCompare(b.name.toLocaleLowerCase()) || a.id.localeCompare(b.id)).map((x) => ({ ...x })),
    active: open ? {
      ...clean(open),
      effective: {
        low: open.lowThreshold === null ? base.low.threshold : Math.max(base.low.threshold, open.lowThreshold),
        high: open.highThreshold === null ? base.high.threshold : open.highThreshold,
        snoozeMin: open.snoozeMin ?? MODE_LIMITS.defaultSnoozeMin,
      },
    } : null,
    history: all
      .filter((a): a is MockActivation & { endedAt: string; endedReason: NonNullable<MockActivation['endedReason']> } => a.endedAt !== null && a.endedReason !== null)
      // newest first; two activations of the same millisecond (calls need not be a millisecond apart) keep the later one first: the array is in the order of starting
      .reverse()
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
      .slice(0, MODE_LIMITS.historyLimit)
      .map((a) => ({ ...clean(a), endedAt: a.endedAt, endedReason: a.endedReason })),
  };
}
