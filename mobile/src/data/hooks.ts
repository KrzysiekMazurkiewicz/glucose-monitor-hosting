import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { currentShifts } from '@/domain/shifts';
import { sampleAlarm, sampleHistory, samplePeople, samplePhones, sampleWeek } from '@/mock/sample';

/*
 * Data hooks of the screens. A1 serves the sample family; A2 swaps the query functions for the API client
 * (GET /v1/me/glucose/current, /v1/me/alerts, …) without touching the screens.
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

/** history and phones are anchored once per app start */
const startedAt = Date.now();

/** the sample family gets a "new reading" every 5 minutes, like a sensor would, so a long test does not go stale */
const SAMPLE_REFRESH_MS = 5 * 60_000;

export function usePeople() {
  return useQuery({
    queryKey: ['people'],
    queryFn: async () => samplePeople(Date.now()),
    staleTime: SAMPLE_REFRESH_MS,
    refetchInterval: SAMPLE_REFRESH_MS,
  });
}

export function usePerson(id: string | undefined) {
  const q = usePeople();
  return { ...q, data: q.data?.find((p) => p.id === id) };
}

export function useActiveAlarm() {
  const q = usePeople();
  const first = q.data?.[0];
  const since = first?.readings[first.readings.length - 1]?.[0] ?? Date.now();
  return { ...q, data: q.data ? sampleAlarm(q.data, currentShifts(since, sampleWeek).current.who) : undefined };
}

export function useAlarmHistory() {
  return useQuery({ queryKey: ['alarm-history'], queryFn: async () => sampleHistory(startedAt), staleTime: Infinity });
}

export function usePhones() {
  return useQuery({ queryKey: ['phones'], queryFn: async () => samplePhones(startedAt), staleTime: Infinity });
}
