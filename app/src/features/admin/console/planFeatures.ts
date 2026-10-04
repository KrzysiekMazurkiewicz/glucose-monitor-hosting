import { KNOWN_FEATURES, type PlanFeatureDto } from '@/api/types';

/**
 * Differentiating plan modules from `KNOWN_FEATURES` (copies, export, support, AAPS build).
 * Panel screens that every plan includes are `PANEL_FEATURES` and stay read-only.
 * Do not add keys here — the catalogue is the backend `features` table.
 */
export const MATRIX_FEATURE_KEYS = ['backups', 'export', 'support', 'aaps_build'] as const;

const MATRIX_SET = new Set<string>(MATRIX_FEATURE_KEYS);

export function matrixRows(): PlanFeatureDto[] {
  return MATRIX_FEATURE_KEYS.map((key) => {
    const row = KNOWN_FEATURES.find((f) => f.key === key);
    if (!row) throw new Error(`missing feature ${key}`);
    return row;
  });
}

export function draftFrom(plans: { id: string; features: { key: string }[] }[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const p of plans) out[p.id] = p.features.map((f) => f.key);
  return out;
}

export function withHold(next: Record<string, string[]>, hold: Record<string, string[]> | null): Record<string, string[]> {
  if (!hold) return next;
  const out = { ...next };
  for (const [id, keys] of Object.entries(hold)) {
    if (id in out) out[id] = [...keys];
  }
  return out;
}

export function plansStamp(plans: { id: string; planVersion: number; active: boolean; features: { key: string }[] }[]): string {
  return plans.map((p) => `${p.id}:${p.planVersion}:${p.active ? 1 : 0}:${[...p.features.map((f) => f.key)].sort().join(',')}`).join('|');
}

export function toggleKey(keys: readonly string[], key: string, on: boolean): string[] {
  const has = keys.includes(key);
  if (on === has) return [...keys];
  return on ? [...keys, key] : keys.filter((k) => k !== key);
}

/** Known keys in catalogue order, then any key the plan already had that is not in the matrix. */
export function orderedFeatures(keys: readonly string[]): string[] {
  const set = new Set(keys);
  const known = MATRIX_FEATURE_KEYS.filter((k) => set.has(k));
  const extras = keys.filter((k) => !MATRIX_SET.has(k));
  return [...known, ...extras];
}

export function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sb = new Set(b);
  return a.every((k) => sb.has(k));
}

/** How many differentiating cells differ. Keys outside the matrix are ignored. */
export function cellChanges(before: readonly string[], after: readonly string[]): number {
  const a = new Set(before);
  const b = new Set(after);
  let n = 0;
  for (const k of MATRIX_FEATURE_KEYS) if (a.has(k) !== b.has(k)) n += 1;
  return n;
}

export function changeCount(plans: { id: string; features: { key: string }[] }[], draft: Record<string, string[]>): number {
  return plans.reduce((n, p) => n + cellChanges(p.features.map((f) => f.key), draft[p.id] ?? []), 0);
}

/**
 * Feature × plan inclusion for the matrix (and for tests). Only `MATRIX_FEATURE_KEYS`.
 */
export function featureMatrix(plans: { id: string; features: { key: string }[] }[]): Record<string, Record<string, boolean>> {
  const out: Record<string, Record<string, boolean>> = {};
  for (const key of MATRIX_FEATURE_KEYS) {
    out[key] = {};
    for (const p of plans) out[key]![p.id] = p.features.some((f) => f.key === key);
  }
  return out;
}

/**
 * The plans screen must not mark a plan as on sale while it includes AAPS builds and the builder is off.
 * A price-only save of a plan that was already in that state is left alone (the warning stays).
 */
export function blocksPurchasableAaps(input: {
  builderOff: boolean;
  active: boolean;
  wasActive: boolean;
  features: readonly string[];
  hadAaps: boolean;
  featuresDirty: boolean;
}): boolean {
  if (!input.builderOff || !input.active || !input.features.includes('aaps_build')) return false;
  if (input.wasActive && input.hadAaps && !input.featuresDirty) return false;
  return input.featuresDirty || !input.wasActive;
}

/** A feature-set write that would leave an on-sale plan with AAPS builds while the builder is off. */
export function matrixPlanBlocked(active: boolean, features: readonly string[], builderOff: boolean): boolean {
  return builderOff && active && features.includes('aaps_build');
}

/**
 * `AAPS_BUILDER_ENABLED` is `builderEnabled` on GET /v1/me/aaps/builder. An admin session is 403 on `/v1/me/*`,
 * and GET /v1/admin/settings has no such field. The builds list sets `runner.state` to `off` only when the
 * builder is disabled and nothing is currently building.
 */
export function builderOffFromRunner(state: 'working' | 'idle' | 'off' | undefined): boolean {
  return state === 'off';
}
