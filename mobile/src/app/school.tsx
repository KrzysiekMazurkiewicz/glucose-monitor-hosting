import { useState } from 'react';
import { Linking, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/api/client';
import type { SchoolCardDto } from '@/api/dto';
import { personName } from '@/api/map';
import { useNow, usePeople } from '@/data/hooks';
import { fmtThreshold } from '@/domain/alertSettings';
import { InfoBlock, LinkCard, LoadState, PersonPicker, PhoneRow, pick } from '@/features/cardParts';
import { useFormat } from '@/i18n/format';
import { sampleSchool } from '@/mock/sample';
import { useSession } from '@/state/session';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Notice, SectionLabel, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

const PANEL_SCHOOL = 'https://app.glucarehub.com/dashboard/school';

/**
 * E17 Pakiet szkolny (polecenie właściciela 10.10.2026): karta dla nauczycielki (co robić przy niskim i wysokim cukrze, glukagon, telefony rodziców) i link
 * z cukrem na żywo do pokazania kodem QR (GET /v1/me/school). Edycja w panelu WWW; z aplikacji tylko nowy link, gdy go nie ma albo wygasł (nowy link wyłącza
 * stary, więc działający zostaje bez zmian).
 */
export default function SchoolScreen() {
  const t = useTheme();
  const { t: tr, date, ago, locale } = useFormat();
  const qc = useQueryClient();
  const now = useNow();
  const live = useSession().source === 'live';
  const people = usePeople().data ?? [];
  const q = useQuery({ queryKey: ['live', 'school'], queryFn: async () => (await api<{ items: SchoolCardDto[] }>('GET', '/v1/me/school')).items, enabled: live, retry: false });
  const items = live ? (q.data ?? []) : sampleSchool(people, now);
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const item = pick(items, chosen);
  const name = (i: SchoolCardDto) => (i.card.childName.trim() ? i.card.childName : personName(i.subdomain));

  const createLink = async () => {
    if (!item) return;
    setError(null);
    try {
      const next = await api<SchoolCardDto>('POST', `/v1/me/school/link?subscriptionId=${encodeURIComponent(item.subscriptionId)}`);
      qc.setQueryData<SchoolCardDto[]>(['live', 'school'], (old) => old?.map((i) => (i.subscriptionId === next.subscriptionId ? next : i)));
    } catch (e) {
      setError(tr('cards.createFailed', { code: e instanceof ApiError ? e.code : 'error' }));
    }
  };

  const c = item?.card;
  const link = item?.link;
  const expired = !!link && Date.parse(link.expiresAt) <= now;
  const threshold = (v: number) => (item ? fmtThreshold({ unit: 'mgdl' }, v, item.units, locale) : '');
  return (
    <Screen>
      <TopBar title={tr('more.title')} fallback="/more" />
      <ScreenTitle sub={tr('school.sub')}>{tr('school.title')}</ScreenTitle>
      {live ? <LoadState loading={q.isLoading} error={q.error} noPlan={tr('school.noPlan')} /> : null}
      <PersonPicker items={items} value={item?.subscriptionId} onChange={setChosen} nameOf={name} label={tr('school.title')} />
      {item && c && !item.saved ? (
        <>
          <Notice tone="info">{tr('school.empty', { person: name(item) })}</Notice>
          <Button label={tr('cards.openPanel')} variant="secondary" size="md" onPress={() => void Linking.openURL(PANEL_SCHOOL)} />
        </>
      ) : null}
      {item && c && item.saved ? (
        <>
          <Card style={{ gap: 14 }}>
            <View style={{ gap: 2 }}>
              <Txt size={24} weight="extrabold" accessibilityRole="header">
                {name(item)}
              </Txt>
              {[c.className ? tr('school.classLine', { c: c.className }) : null, c.condition || null].filter(Boolean).map((l) => (
                <Txt key={l} size={15} color={t.muted}>
                  {l}
                </Txt>
              ))}
            </View>
            <InfoBlock title={tr('school.lowH', { t: threshold(c.lowThreshold) })} text={c.lowText} />
            <InfoBlock title={tr('school.highH', { t: threshold(c.highThreshold) })} text={c.highText} />
            <InfoBlock title={tr('school.glucagon')} text={c.glucagon} />
            <Txt size={14} color={t.muted}>
              {c.showValue ? tr('school.showValue') : tr('school.hideValue')}
            </Txt>
          </Card>
          {c.contacts.length ? (
            <>
              <SectionLabel>{tr('school.contacts')}</SectionLabel>
              <Card style={{ paddingVertical: 2 }}>
                {c.contacts.map((p, i) => (
                  <PhoneRow key={`${p.name}-${p.phone}`} first={i === 0} name={p.name} phone={p.phone} />
                ))}
              </Card>
            </>
          ) : null}
          {link && !expired ? (
            <LinkCard
              title={tr('school.linkH')}
              hint={tr('school.linkHint')}
              url={link.url}
              qrLabel={tr('school.qrLabel')}
              lines={[tr('school.expires', { date: date(Date.parse(link.expiresAt)) }), link.viewedAt ? tr('school.viewed', { ago: ago(Date.parse(link.viewedAt), now) }) : tr('school.neverViewed')]}
            />
          ) : (
            <>
              <SectionLabel>{tr('school.linkH')}</SectionLabel>
              <Card style={{ gap: 10 }}>
                <Txt size={15} color={t.muted}>
                  {link ? tr('school.expired', { date: date(Date.parse(link.expiresAt)) }) : tr('school.noLink')}
                </Txt>
                {live ? <Button label={tr('school.createLink')} variant="secondary" size="md" onPress={() => void createLink()} /> : null}
              </Card>
            </>
          )}
        </>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </Screen>
  );
}
