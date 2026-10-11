import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { AccountPhoneDto, AlertPersonDto, AlertsDto, AppDeviceDto, CaregiverMeDto, GlucoseItemDto, MlPreviewsDto, ShiftsDto } from '@/api/dto';
import { activeAlarmFrom, historyFrom, personFromGlucose, shiftsFrom } from '@/api/map';
import type { PhoneDevice, Recipient, ShiftsView } from '@/domain/people';
import { currentShifts } from '@/domain/shifts';
import { SAMPLE_FAMILY, sampleAlarm, sampleAlertPeople, sampleHistory, samplePeople, samplePhones, sampleRecipients, sampleWeek } from '@/mock/sample';
import { useSession } from '@/state/session';

/*
 * Data hooks of the screens. `live` (A2): the server – GET /v1/me/glucose every 60 s like the web panel, /v1/me/alerts and /v1/me/shifts;
 * a caregiver's phone (B8) reads the same shapes from /v1/care/* (no /v1/me* for it). `demo`: the sample family (A1). Every hook calls both
 * queries with `enabled`, so the hook order never changes when the source does.
 */

/** the clock the screens use for "X min ago"; ticks every 30 s */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** history and phones of the sample are anchored once per app start */
const startedAt = Date.now();
/** the sample family gets a "new reading" every 5 minutes, like a sensor would, so a long test does not go stale */
const SAMPLE_REFRESH_MS = 5 * 60_000;
/** like useGlucose in the web panel: the server reads Nightscout once a minute */
const LIVE_REFRESH_MS = 60_000;

function useLive() {
  return useSession().source === 'live';
}

/**
 * where the screens of this phone read: the owner's /v1/me, a caregiver's phone /v1/care (B8). The cache keys stay the same for both: a phone changes its
 * role only by signing out, signing in or pairing, and each of them drops every `live` query (session.tsx).
 */
function useBase(): '/v1/me' | '/v1/care' {
  return useSession().mode === 'caregiver' ? '/v1/care' : '/v1/me';
}

export function usePeople() {
  const live = useLive();
  const base = useBase();
  const server = useQuery({
    queryKey: ['live', 'glucose'],
    queryFn: async () => (await api<{ items: GlucoseItemDto[] }>('GET', `${base}/glucose`)).items.map((i) => personFromGlucose(i, Date.now())),
    enabled: live,
    refetchInterval: LIVE_REFRESH_MS,
    staleTime: 30_000,
  });
  const sample = useQuery({
    queryKey: ['demo', 'people'],
    queryFn: async () => samplePeople(Date.now()),
    enabled: !live,
    staleTime: SAMPLE_REFRESH_MS,
    refetchInterval: SAMPLE_REFRESH_MS,
  });
  return live ? server : sample;
}

export function usePerson(id: string | undefined) {
  const q = usePeople();
  return { ...q, data: q.data?.find((p) => p.id === id) };
}

function useAlertsDto() {
  const live = useLive();
  const base = useBase();
  return useQuery({ queryKey: ['live', 'alerts'], queryFn: () => api<AlertsDto>('GET', `${base}/alerts`), enabled: live, refetchInterval: LIVE_REFRESH_MS, staleTime: 30_000 });
}

/**
 * Alarm settings of every person (GET /v1/me/alerts → items) and whether this phone may change them (`appEdit`, a switch in the web panel). Demo: the sample
 * family with the server's default rules.
 */
export function useAlertSettings(): {
  data: { items: AlertPersonDto[]; appEdit: boolean; smsFallbackMin: number | null } | undefined; isLoading: boolean; error: unknown; refetch: () => unknown;
} {
  const live = useLive();
  const alerts = useAlertsDto();
  const people = usePeople();
  if (live) {
    const d = alerts.data;
    return { data: d ? { items: d.items, appEdit: d.appEdit !== false, smsFallbackMin: d.smsFallbackMin ?? null } : undefined, isLoading: alerts.isLoading, error: alerts.error, refetch: alerts.refetch };
  }
  return { data: people.data ? { items: sampleAlertPeople(people.data), appEdit: true, smsFallbackMin: 3 } : undefined, isLoading: people.isLoading, error: null, refetch: people.refetch };
}

function useShiftsDto() {
  const live = useLive();
  const base = useBase();
  return useQuery({ queryKey: ['live', 'shifts'], queryFn: () => api<ShiftsDto>('GET', `${base}/shifts`), enabled: live, refetchInterval: 5 * 60_000, staleTime: 60_000, retry: false });
}

/** on-call rota: names on the week grid, who is on call now and next */
export function useShifts(): { data: ShiftsView | undefined; isLoading: boolean; error: unknown } {
  const live = useLive();
  const server = useShiftsDto();
  // the clock is state (no Date.now() during render); a minute is enough for the rota
  const now = useNow(60_000);
  if (live) return { data: server.data ? shiftsFrom(server.data) : undefined, isLoading: server.isLoading, error: server.error };
  const { current, next } = currentShifts(now, sampleWeek);
  return {
    data: {
      enabled: true,
      dayStart: '07:00',
      nightStart: '19:00',
      nightReport: true,
      week: sampleWeek.map(([d, n]) => [d, n]),
      now: { who: current.who, slot: current.kind, until: current.end, overridden: false },
      next: { who: next.who, slot: next.kind, from: next.start, until: next.end },
      nowDay: current.day,
      escalateMin: 10,
      urgentAll: true,
    },
    isLoading: false,
    error: null,
  };
}

export function useActiveAlarm() {
  const live = useLive();
  const people = usePeople();
  const alerts = useAlertsDto();
  const shifts = useShifts();
  const now = useNow(60_000);
  if (live) {
    return { ...alerts, data: alerts.data ? (activeAlarmFrom(alerts.data, now, shifts.data?.now.who ?? null) ?? undefined) : undefined };
  }
  const first = people.data?.[0];
  const since = first?.readings[first.readings.length - 1]?.[0] ?? now;
  return { ...people, data: people.data ? sampleAlarm(people.data, currentShifts(since, sampleWeek).current.who) : undefined };
}

export function useAlarmHistory() {
  const live = useLive();
  const alerts = useAlertsDto();
  const sample = useQuery({ queryKey: ['demo', 'alarm-history'], queryFn: async () => sampleHistory(startedAt), staleTime: Infinity, enabled: !live });
  const now = useNow(60_000);
  if (live) return { ...alerts, data: alerts.data ? historyFrom(alerts.data, now) : undefined };
  return sample;
}

/** one alarm of the history (live data) – the timeline screen */
export function useAlertHistoryItem(id: string | undefined) {
  const alerts = useAlertsDto();
  return { ...alerts, data: alerts.data?.history.find((h) => h.id === id) };
}

export function useRecipients(): { data: Recipient[] | undefined; refetch: () => unknown } {
  const live = useLive();
  const alerts = useAlertsDto();
  const phones = useAccountPhones();
  if (!live) return { data: sampleRecipients, refetch: () => undefined };
  return {
    data: alerts.data?.recipients.map((r) => ({
      id: r.id,
      name: r.name,
      role: '',
      isOwner: r.isOwner,
      // the person's own phones with the app (B8: caregivers; the owner's phones are not "theirs" on this list)
      appDevice: (phones.data ?? []).filter((d) => d.role === 'caregiver' && d.recipientId === r.id).map((d) => d.label ?? 'Android').join(', ') || null,
      sms: r.channels.some((c) => c.kind === 'sms' && c.enabled),
      email: r.channels.some((c) => c.kind === 'email' && c.enabled),
    })),
    refetch: () => {
      void alerts.refetch();
      void phones.refetch();
    },
  };
}

export function usePhones() {
  const live = useLive();
  const server = useQuery({
    queryKey: ['live', 'device'],
    queryFn: async (): Promise<PhoneDevice[]> => {
      const d = await api<AppDeviceDto>('GET', '/v1/app/device');
      return [{ id: d.id, name: d.label ?? 'Android', owner: '', role: d.role, lastSeen: Date.parse(d.lastSeenAt), thisPhone: true }];
    },
    enabled: live,
  });
  const sample = useQuery({ queryKey: ['demo', 'phones'], queryFn: async () => samplePhones(startedAt), staleTime: Infinity, enabled: !live });
  return live ? server : sample;
}

/** a caregiver's phone (B8): its name on the family list, whose family and whose alarms (GET /v1/care/me); demo: the sample family */
export function useCareMe(): { data: { name: string; family: string; locale: string | null; units: 'mg/dl' | 'mmol' | null } | undefined; isLoading: boolean; error: unknown } {
  const live = useLive();
  const caregiver = useSession().mode === 'caregiver';
  const q = useQuery({ queryKey: ['live', 'care-me'], queryFn: () => api<CaregiverMeDto>('GET', '/v1/care/me'), enabled: live && caregiver, staleTime: 5 * 60_000 });
  if (!live) return { data: { name: SAMPLE_FAMILY.caregiverName, family: SAMPLE_FAMILY.owner, locale: null, units: null }, isLoading: false, error: null };
  const d = q.data;
  return { data: d ? { name: d.recipient.name, family: d.family, locale: d.recipient.locale, units: d.recipient.units } : undefined, isLoading: q.isLoading, error: q.error };
}

/** the owner's phones and the caregivers' phones of the account (GET /v1/me/devices); live owner only, a server before B8 has no recipient on them */
export function useAccountPhones() {
  const live = useLive();
  const owner = useSession().mode === 'owner';
  return useQuery({
    queryKey: ['live', 'account-phones'],
    queryFn: async () => (await api<{ items: AccountPhoneDto[] }>('GET', '/v1/me/devices')).items,
    enabled: live && owner,
    staleTime: 30_000,
  });
}

/** this phone on the server (GET /v1/app/device): alarms on, Firebase token registered; live data only */
export function useThisDevice() {
  const live = useLive();
  return useQuery({ queryKey: ['live', 'app-device'], queryFn: () => api<AppDeviceDto>('GET', '/v1/app/device'), enabled: live, staleTime: 30_000 });
}

/**
 * AI forecast preview (experiment, GET /v1/me/ml-preview): live owner only, every minute like the glucose (the server computes a forecast every ~5 min).
 * A server without the route or an account off the server's list = no card.
 */
export function useMlPreview() {
  const live = useLive();
  const owner = useSession().mode === 'owner';
  return useQuery({
    queryKey: ['live', 'ml-preview'],
    queryFn: () => api<MlPreviewsDto>('GET', '/v1/me/ml-preview'),
    enabled: live && owner,
    refetchInterval: LIVE_REFRESH_MS,
    staleTime: 30_000,
    retry: false,
  });
}
