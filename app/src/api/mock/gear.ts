import type { GearDto, GlucoseDeviceDto, SupplyDto, SupplyItem, SupplyLogDto } from '../types';

/* The backend's supply outlook (backend/src/services/supplies.ts) for the mock: how long the stock at home lasts. */

const DAY = 86_400_000;
export const SUPPLY_ITEMS: SupplyItem[] = ['sensor', 'site', 'reservoir'];
export const DEFAULT_LIFE: Record<SupplyItem, number> = { sensor: 10, site: 3, reservoir: 3 };
const FIELD: Record<SupplyItem, keyof GlucoseDeviceDto> = { sensor: 'sensorStartedAt', site: 'siteChangedAt', reservoir: 'insulinChangedAt' };

export interface MockSupplies {
  items: Partial<Record<SupplyItem, { count: number | null; lifeDays: number; model: string | null }>>;
  reminder?: { enabled: boolean; daysBefore: number };
  log: SupplyLogDto[];
}

export function supplyOutlook(item: SupplyItem, row: MockSupplies['items'][SupplyItem], device: GlucoseDeviceDto | null, now: number): SupplyDto {
  const lifeDays = row?.lifeDays ?? DEFAULT_LIFE[item];
  const count = row?.count ?? null;
  const changedAt = device ? device[FIELD[item]] : null;
  const dueAt = changedAt !== null ? changedAt + lifeDays * DAY : null;
  const base = dueAt !== null && dueAt > now ? dueAt : now;
  const runsOutAt = count === null ? null : base + count * lifeDays * DAY;
  return { item, count, lifeDays, model: row?.model ?? null, changedAt, dueAt, runsOutAt, daysLeft: runsOutAt === null ? null : Math.max(0, Math.floor((runsOutAt - now) / DAY)) };
}

export function gearView(base: Pick<GearDto, 'subscriptionId' | 'instanceId' | 'subdomain' | 'running' | 'device' | 'fetchedAt'>, s: MockSupplies | undefined, now: number): GearDto {
  const items = SUPPLY_ITEMS.map((k) => supplyOutlook(k, s?.items[k], base.device, now));
  const reminder = s?.reminder ?? { enabled: true, daysBefore: 10 };
  const first = reminder.enabled ? items.filter((x) => x.runsOutAt !== null).sort((a, b) => a.runsOutAt! - b.runsOutAt!)[0] : undefined;
  return {
    ...base,
    items,
    reminder: { ...reminder, nextAt: first ? new Date(first.runsOutAt! - reminder.daysBefore * DAY).toISOString() : null, nextItem: first?.item ?? null },
    log: (s?.log ?? []).slice(0, 12),
  };
}
