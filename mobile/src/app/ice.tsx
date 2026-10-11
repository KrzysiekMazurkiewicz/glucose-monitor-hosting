import { useCallback, useState } from 'react';
import { Dimensions, ScrollView, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Eye, Pencil, Printer } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import type { IceCardDto } from '@/api/dto';
import { personName } from '@/api/map';
import { useIceCards } from '@/data/cards';
import { useNow } from '@/data/hooks';
import { IcePublicView } from '@/features/cardPreviews';
import { InfoBlock, LinkCard, LoadState, PersonPicker, PhoneRow, pick } from '@/features/cardParts';
import { printHtml } from '@/features/printCards';
import { iceCardHtml } from '@/features/printHtml';
import i18n from '@/i18n';
import { useFormat } from '@/i18n/format';
import { takeFlash } from '@/state/flash';
import { BottomSheet, Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Notice, SectionLabel, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

/**
 * E17 Karta ICE (polecenia właściciela 10.10 i 11.10.2026: „telefon ma w całości obsługiwać kartę ICE tak samo jak strona WWW”): cała karta na ekranie
 * z „Zadzwoń” (do pokazania ratownikowi), edycja (ice-edit), link awaryjny z kodem QR – utworzenie za zgodą, nowy link i wyłączenie z potwierdzeniem,
 * liczba otwarć – podgląd tego, co widzi obca osoba po linku, i druk karty A6 (ekran druku systemu: drukarka albo PDF). Jak panel: GET/PUT /v1/me/ice,
 * POST/DELETE /v1/me/ice/link.
 */
export default function IceScreen() {
  const t = useTheme();
  const { t: tr, date, ago } = useFormat();
  const now = useNow();
  const cards = useIceCards();
  const [chosen, setChosen] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'consent' | 'renew' | 'revoke' | 'preview' | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null);
  /** wynik akcji na linku (utworzenie, nowy, wyłączenie, druk) – w sekcji linku, przy przyciskach, nie na górze ekranu */
  const [linkNote, setLinkNote] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null);
  const item = pick(cards.items, chosen);
  const name = (i: IceCardDto) => i.card.fullName.trim() || personName(i.subdomain);
  useFocusEffect(
    useCallback(() => {
      const saved = takeFlash('ice');
      if (saved) setNote({ tone: 'info', text: saved });
    }, []),
  );

  const edit = () => item && router.push({ pathname: '/ice-edit', params: { sub: item.subscriptionId } });
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setNote(null);
    setLinkNote(null);
    try {
      await fn();
      setLinkNote({ tone: 'info', text: done });
    } catch (e) {
      setLinkNote({ tone: 'danger', text: tr('cards.actionFailed', { code: e instanceof ApiError ? e.code : 'error' }) });
    } finally {
      setBusy(false);
      setSheet(null);
    }
  };
  const print = async () => {
    const v = item?.preview;
    if (!v || !item?.link) return;
    if (!(await printHtml(iceCardHtml(v, item.link.url, (k) => i18n.t(`ice.pub.${k}`, { lng: v.lang }))))) setLinkNote({ tone: 'danger', text: tr('cards.printFailed') });
  };

  const c = item?.card;
  const link = item?.link;
  const ready = !!item?.saved && !!c?.fullName.trim();
  return (
    <Screen>
      <TopBar title={tr('more.title')} fallback="/more" />
      <ScreenTitle sub={tr('ice.sub')}>{tr('ice.title')}</ScreenTitle>
      {cards.live ? <LoadState loading={cards.loading} error={cards.error} noPlan={tr('ice.noPlan')} /> : null}
      <PersonPicker
        items={cards.items}
        value={item?.subscriptionId}
        onChange={(id) => {
          setChosen(id);
          setNote(null);
          setLinkNote(null);
        }}
        nameOf={name}
        label={tr('ice.title')}
      />
      {note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
      {item && c && !item.saved ? (
        <>
          <Notice tone="info">{tr('ice.empty', { person: name(item) })}</Notice>
          <Button label={tr('ice.fill')} onPress={edit} />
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
          {c.contacts.length || c.doctorName || c.doctorPhone ? (
            <>
              <SectionLabel>{tr('ice.contacts')}</SectionLabel>
              <Card style={{ paddingVertical: 2 }}>
                {c.contacts.map((p, i) => (
                  <PhoneRow key={`${p.name}-${p.phone}`} first={i === 0} name={p.name} sub={p.relation} phone={p.phone} />
                ))}
                {c.doctorName || c.doctorPhone ? <PhoneRow first={c.contacts.length === 0} name={c.doctorName || tr('ice.doctor')} sub={tr('ice.doctor')} phone={c.doctorPhone} /> : null}
              </Card>
            </>
          ) : null}
          <Button label={tr('ice.edit')} variant="secondary" size="md" icon={<Pencil size={18} color={t.primary} />} onPress={edit} />
          {link ? (
            <LinkCard
              title={tr('ice.linkH')}
              hint={link.active ? tr('ice.linkHint') : tr('ice.inactive')}
              url={link.url}
              qrLabel={tr('ice.qrLabel')}
              lines={[tr('ice.views', { n: link.viewCount }), link.lastViewedAt ? tr('ice.viewedAt', { ago: ago(Date.parse(link.lastViewedAt), now) }) : tr('ice.notViewed')]}
            >
              {linkNote ? <Notice tone={linkNote.tone}>{linkNote.text}</Notice> : null}
              <Button label={tr('ice.previewOpen')} variant="secondary" size="md" icon={<Eye size={18} color={t.primary} />} onPress={() => setSheet('preview')} />
              {link.active && item.preview ? <Button label={tr('ice.print')} variant="secondary" size="md" icon={<Printer size={18} color={t.primary} />} onPress={() => void print()} /> : null}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button label={tr('ice.renew')} variant="ghost" size="md" style={{ flex: 1 }} disabled={busy} onPress={() => setSheet('renew')} />
                <Button label={tr('ice.revoke')} variant="ghost" size="md" style={{ flex: 1 }} disabled={busy} onPress={() => setSheet('revoke')} />
              </View>
              <Txt size={13} color={t.muted}>
                {tr('ice.privacy')}
              </Txt>
            </LinkCard>
          ) : (
            <>
              <SectionLabel>{tr('ice.linkH')}</SectionLabel>
              <Card style={{ gap: 10 }}>
                {linkNote ? <Notice tone={linkNote.tone}>{linkNote.text}</Notice> : null}
                <Txt size={15} color={t.muted}>
                  {tr('ice.noLink')}
                </Txt>
                {!ready ? (
                  <Txt size={14} weight="semibold">
                    {tr('ice.needSave')}
                  </Txt>
                ) : null}
                <Button label={tr('ice.createLink')} variant="secondary" size="md" disabled={!ready || busy} onPress={() => setSheet('consent')} />
                <Button label={tr('ice.previewOpen')} variant="ghost" size="md" onPress={() => setSheet('preview')} />
              </Card>
            </>
          )}
        </>
      ) : null}
      <BottomSheet visible={sheet === 'consent'} onClose={() => setSheet(null)} title={tr('ice.consentH')}>
        <Txt size={15}>{tr('ice.consentText')}</Txt>
        <Button label={tr('ice.create')} disabled={busy} onPress={() => item && void run(() => cards.createLink(item.subscriptionId), tr('ice.created'))} />
        <Button label={tr('common.cancel')} variant="ghost" size="md" onPress={() => setSheet(null)} />
      </BottomSheet>
      <BottomSheet visible={sheet === 'renew'} onClose={() => setSheet(null)} title={tr('ice.confirmRenewH')}>
        <Txt size={15}>{tr('ice.confirmRenewP')}</Txt>
        <Button label={tr('ice.confirmRenewGo')} disabled={busy} onPress={() => item && void run(() => cards.createLink(item.subscriptionId), tr('ice.renewed'))} />
        <Button label={tr('common.cancel')} variant="ghost" size="md" onPress={() => setSheet(null)} />
      </BottomSheet>
      <BottomSheet visible={sheet === 'revoke'} onClose={() => setSheet(null)} title={tr('ice.confirmRevokeH')}>
        <Txt size={15}>{tr('ice.confirmRevokeP')}</Txt>
        <Button label={tr('ice.confirmRevokeGo')} variant="danger" disabled={busy} onPress={() => item && void run(() => cards.revokeLink(item.subscriptionId), tr('ice.revoked'))} />
        <Button label={tr('common.cancel')} variant="ghost" size="md" onPress={() => setSheet(null)} />
      </BottomSheet>
      <BottomSheet visible={sheet === 'preview'} onClose={() => setSheet(null)} title={tr('ice.previewH')}>
        <ScrollView style={{ maxHeight: Dimensions.get('window').height * 0.6 }} contentContainerStyle={{ gap: 10 }}>
          {item?.preview ? <IcePublicView v={item.preview} /> : <Txt color={t.muted}>{tr('ice.previewNone')}</Txt>}
          <Txt size={13} color={t.muted}>
            {tr('ice.previewNote')}
          </Txt>
        </ScrollView>
        <Button label={tr('common.close')} variant="ghost" size="md" onPress={() => setSheet(null)} />
      </BottomSheet>
    </Screen>
  );
}
