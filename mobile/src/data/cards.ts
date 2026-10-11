import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { IceCardDto, IceCardInput, SchoolCardDto, SchoolCardInput } from '@/api/dto';
import { icePublicOf } from '@/domain/ice';
import { sampleIce, sampleSchool } from '@/mock/sample';
import { useSession } from '@/state/session';
import { usePeople } from './hooks';

/*
 * Karta ICE i Pakiet szkolny – dane i zmiany (polecenie właściciela 11.10.2026: aplikacja ma je obsługiwać w całości, jak strona WWW).
 * Z serwerem: GET/PUT /v1/me/ice|school, POST/DELETE …/link (sesja telefonu właściciela, jak panel). Odpowiedź zapisu podmienia kartę w pamięci,
 * więc ekran karty po powrocie z edycji widzi to samo co serwer. Wersja pokazowa: te same zmiany, tylko w pamięci aplikacji.
 */

const q = (subscriptionId: string) => `?subscriptionId=${encodeURIComponent(subscriptionId)}`;
const SCHOOL_LINK_DAYS = 180;
const demoToken = () => Math.random().toString(36).slice(2, 12);

export function useIceCards() {
  const live = useSession().source === 'live';
  const people = usePeople().data ?? [];
  const qc = useQueryClient();
  const key = [live ? 'live' : 'demo', 'ice'];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => (live ? (await api<{ items: IceCardDto[] }>('GET', '/v1/me/ice')).items : sampleIce(people)),
    enabled: live || people.length > 0,
    retry: false,
    staleTime: live ? 0 : Infinity,
  });
  const items = query.data ?? [];
  const find = (id: string) => items.find((i) => i.subscriptionId === id);
  const replace = (next: IceCardDto) => {
    qc.setQueryData<IceCardDto[]>(key, (old) => old?.map((i) => (i.subscriptionId === next.subscriptionId ? next : i)));
    return next;
  };
  return {
    live,
    items,
    loading: query.isLoading,
    error: query.error,
    /** PUT /v1/me/ice: serwer zwraca kartę po normalizacji (telefony, przycięte teksty) i nowy podgląd publiczny */
    save: async (subscriptionId: string, card: IceCardInput) =>
      replace(live ? await api<IceCardDto>('PUT', `/v1/me/ice${q(subscriptionId)}`, card) : { ...find(subscriptionId)!, card, saved: true, preview: icePublicOf(card, new Date().toISOString()) }),
    /** POST /v1/me/ice/link – po zgodzie właściciela (serwer jej wymaga); drugi raz = nowy link, stary przestaje działać */
    createLink: async (subscriptionId: string) =>
      replace(
        live
          ? await api<IceCardDto>('POST', `/v1/me/ice/link${q(subscriptionId)}`, { consent: true })
          : { ...find(subscriptionId)!, link: { url: `https://app.glucarehub.com/i/demo-${demoToken()}`, createdAt: new Date().toISOString(), lastViewedAt: null, viewCount: 0, active: true } },
      ),
    /** DELETE /v1/me/ice/link (204): wydrukowane karty przestają działać */
    revokeLink: async (subscriptionId: string) => {
      if (live) await api<void>('DELETE', `/v1/me/ice/link${q(subscriptionId)}`);
      return replace({ ...find(subscriptionId)!, link: null });
    },
  };
}

export function useSchoolCards() {
  const live = useSession().source === 'live';
  const people = usePeople().data ?? [];
  const qc = useQueryClient();
  const key = [live ? 'live' : 'demo', 'school'];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => (live ? (await api<{ items: SchoolCardDto[] }>('GET', '/v1/me/school')).items : sampleSchool(people, Date.now())),
    enabled: live || people.length > 0,
    retry: false,
    staleTime: live ? 0 : Infinity,
  });
  const items = query.data ?? [];
  const find = (id: string) => items.find((i) => i.subscriptionId === id);
  const replace = (next: SchoolCardDto) => {
    qc.setQueryData<SchoolCardDto[]>(key, (old) => old?.map((i) => (i.subscriptionId === next.subscriptionId ? next : i)));
    return next;
  };
  return {
    live,
    items,
    loading: query.isLoading,
    error: query.error,
    save: async (subscriptionId: string, card: SchoolCardInput) =>
      replace(live ? await api<SchoolCardDto>('PUT', `/v1/me/school${q(subscriptionId)}`, card) : { ...find(subscriptionId)!, card, saved: true }),
    /** POST /v1/me/school/link: nowy link (stary przestaje działać), ważny pół roku */
    createLink: async (subscriptionId: string) =>
      replace(
        live
          ? await api<SchoolCardDto>('POST', `/v1/me/school/link${q(subscriptionId)}`, {})
          : {
              ...find(subscriptionId)!,
              link: { url: `https://app.glucarehub.com/s/demo-${demoToken()}`, createdAt: new Date().toISOString(), viewedAt: null, expiresAt: new Date(Date.now() + SCHOOL_LINK_DAYS * 86_400_000).toISOString() },
            },
      ),
    revokeLink: async (subscriptionId: string) =>
      replace(live ? await api<SchoolCardDto>('DELETE', `/v1/me/school/link${q(subscriptionId)}`) : { ...find(subscriptionId)!, link: null }),
  };
}
