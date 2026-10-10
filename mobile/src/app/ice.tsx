import { useState } from 'react';
import { Linking, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/api/client';
import type { IceCardDto } from '@/api/dto';
import { personName } from '@/api/map';
import { usePeople } from '@/data/hooks';
import { InfoBlock, LinkCard, LoadState, PersonPicker, PhoneRow, pick } from '@/features/cardParts';
import { useFormat } from '@/i18n/format';
import { sampleIce } from '@/mock/sample';
import { useSession } from '@/state/session';
import { BottomSheet, Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Notice, SectionLabel, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

const PANEL_ICE = 'https://app.glucarehub.com/dashboard/ice';

/**
 * E17 Karta ICE (polecenie właściciela 10.10.2026): najważniejsze informacje dla ratownika na ekranie telefonu, telefony z przyciskiem „Zadzwoń” i link
 * z kodem QR (GET /v1/me/ice). Edycja karty w panelu WWW; z aplikacji tylko utworzenie pierwszego linku (ze zgodą – każdy z linkiem widzi pola publiczne).
 */
export default function IceScreen() {
  const t = useTheme();
  const { t: tr, date } = useFormat();
  const qc = useQueryClient();
  const live = useSession().source === 'live';
  const people = usePeople().data ?? [];
  const q = useQuery({ queryKey: ['live', 'ice'], queryFn: async () => (await api<{ items: IceCardDto[] }>('GET', '/v1/me/ice')).items, enabled: live, retry: false });
  const items = live ? (q.data ?? []) : sampleIce(people);
  const [chosen, setChosen] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const item = pick(items, chosen);
  const name = (i: IceCardDto) => personName(i.subdomain);

  const createLink = async () => {
    if (!item) return;
    setConsent(false);
    setError(null);
    try {
      const next = await api<IceCardDto>('POST', `/v1/me/ice/link?subscriptionId=${encodeURIComponent(item.subscriptionId)}`, { consent: true });
      qc.setQueryData<IceCardDto[]>(['live', 'ice'], (old) => old?.map((i) => (i.subscriptionId === next.subscriptionId ? next : i)));
    } catch (e) {
      setError(tr('cards.createFailed', { code: e instanceof ApiError ? e.code : 'error' }));
    }
  };

  const c = item?.card;
  return (
    <Screen>
      <TopBar title={tr('more.title')} fallback="/more" />
      <ScreenTitle sub={tr('ice.sub')}>{tr('ice.title')}</ScreenTitle>
      {live ? <LoadState loading={q.isLoading} error={q.error} noPlan={tr('ice.noPlan')} /> : null}
      <PersonPicker items={items} value={item?.subscriptionId} onChange={setChosen} nameOf={name} label={tr('ice.title')} />
      {item && c && !item.saved ? (
        <>
          <Notice tone="info">{tr('ice.empty', { person: name(item) })}</Notice>
          <Button label={tr('cards.openPanel')} variant="secondary" size="md" onPress={() => void Linking.openURL(PANEL_ICE)} />
        </>
      ) : null}
      {item && c && item.saved ? (
        <>
          <Card style={{ gap: 14 }}>
            <View style={{ gap: 2 }}>
              <Txt size={24} weight="extrabold" accessibilityRole="header">
                {c.fullName}
              </Txt>
              {[c.diabetesType !== 'unspecified' ? tr(`ice.type.${c.diabetesType}`) : null, c.birthDate ? tr('ice.born', { date: date(Date.parse(c.birthDate)) }) : null]
                .filter(Boolean)
                .map((l) => (
                  <Txt key={l} size={15} color={t.muted}>
                    {l}
                  </Txt>
                ))}
            </View>
            <InfoBlock title={tr('ice.helps')} text={c.helps} />
            <InfoBlock title={tr('ice.equipment')} text={c.equipment} />
            <InfoBlock title={tr('ice.allergies')} text={c.allergies} />
            <InfoBlock title={tr('ice.medications')} text={c.medications} />
            <InfoBlock title={tr('ice.notes')} text={c.notes} />
          </Card>
          {c.contacts.length || c.doctorName ? (
            <>
              <SectionLabel>{tr('ice.contacts')}</SectionLabel>
              <Card style={{ paddingVertical: 2 }}>
                {c.contacts.map((p, i) => (
                  <PhoneRow key={`${p.name}-${p.phone}`} first={i === 0} name={p.name} sub={p.relation} phone={p.phone} />
                ))}
                {c.doctorName ? <PhoneRow first={c.contacts.length === 0} name={c.doctorName} sub={tr('ice.doctor')} phone={c.doctorPhone} /> : null}
              </Card>
            </>
          ) : null}
          {item.link?.active ? (
            <LinkCard title={tr('ice.linkH')} hint={tr('ice.linkHint')} url={item.link.url} qrLabel={tr('ice.qrLabel')} lines={[tr('ice.views', { n: item.link.viewCount })]} />
          ) : (
            <>
              <SectionLabel>{tr('ice.linkH')}</SectionLabel>
              <Card style={{ gap: 10 }}>
                <Txt size={15} color={t.muted}>
                  {item.link ? tr('ice.inactive') : tr('ice.noLink')}
                </Txt>
                {!item.link && live ? <Button label={tr('ice.createLink')} variant="secondary" size="md" onPress={() => setConsent(true)} /> : null}
              </Card>
            </>
          )}
        </>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <BottomSheet visible={consent} onClose={() => setConsent(false)} title={tr('ice.consentH')}>
        <Txt size={15}>{tr('ice.consentText')}</Txt>
        <Button label={tr('ice.create')} onPress={() => void createLink()} />
        <Button label={tr('common.cancel')} variant="ghost" size="md" onPress={() => setConsent(false)} />
      </BottomSheet>
    </Screen>
  );
}
