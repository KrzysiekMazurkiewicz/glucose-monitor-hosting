import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Pencil, Printer } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import type { SchoolCardDto } from '@/api/dto';
import { personName } from '@/api/map';
import { useSchoolCards } from '@/data/cards';
import { useNow } from '@/data/hooks';
import { fmtThreshold } from '@/domain/alertSettings';
import { schoolLinkExpired, teacherPreview } from '@/domain/school';
import { InfoBlock, LinkCard, LoadState, PersonPicker, PhoneRow, pick } from '@/features/cardParts';
import { TeacherPreviewCard } from '@/features/cardPreviews';
import { printHtml } from '@/features/printCards';
import { schoolCardHtml } from '@/features/printHtml';
import i18n from '@/i18n';
import { useFormat } from '@/i18n/format';
import { takeFlash } from '@/state/flash';
import { BottomSheet, Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Notice, SectionLabel, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

/**
 * E17 Pakiet szkolny (polecenia właściciela 10.10 i 11.10.2026: „w całości tak samo jak strona WWW”): karta dla szkoły, edycja (school-edit), podgląd
 * tego, co widzi nauczycielka, link z cukrem na żywo i kodem QR (ważny pół roku; nowy link wyłącza stary), wyłączenie linku i druk karty do klasy.
 * Jak panel: GET/PUT /v1/me/school, POST/DELETE /v1/me/school/link.
 */
export default function SchoolScreen() {
  const t = useTheme();
  const { t: tr, date, ago, locale } = useFormat();
  const now = useNow();
  const cards = useSchoolCards();
  const [chosen, setChosen] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'renew' | 'revoke' | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null);
  /** wynik akcji na linku (utworzenie, nowy, wyłączenie, druk) – w sekcji linku, przy przyciskach, nie na górze ekranu */
  const [linkNote, setLinkNote] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null);
  const item = pick(cards.items, chosen);
  const name = (i: SchoolCardDto) => (i.card.childName.trim() ? i.card.childName : personName(i.subdomain));
  useFocusEffect(
    useCallback(() => {
      const saved = takeFlash('school');
      if (saved) setNote({ tone: 'info', text: saved });
    }, []),
  );

  const edit = () => item && router.push({ pathname: '/school-edit', params: { sub: item.subscriptionId } });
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

  const c = item?.card;
  const link = item?.link;
  const live = !!link && !schoolLinkExpired(link, now);
  const threshold = (v: number) => (item ? fmtThreshold({ unit: 'mgdl' }, v, item.units, locale) : '');
  const print = async () => {
    if (!item) return;
    const html = schoolCardHtml(item.card, live && link ? link.url : null, (k, o) => tr(k, o), threshold, i18n.language);
    if (!(await printHtml(html))) setLinkNote({ tone: 'danger', text: tr('cards.printFailed') });
  };
  const preview = item ? teacherPreview(item.card, item.units, now) : null;
  return (
    <Screen>
      <TopBar title={tr('more.title')} fallback="/more" />
      <ScreenTitle sub={tr('school.sub')}>{tr('school.title')}</ScreenTitle>
      {cards.live ? <LoadState loading={cards.loading} error={cards.error} noPlan={tr('school.noPlan')} /> : null}
      <PersonPicker
        items={cards.items}
        value={item?.subscriptionId}
        onChange={(id) => {
          setChosen(id);
          setNote(null);
          setLinkNote(null);
        }}
        nameOf={name}
        label={tr('school.title')}
      />
      {note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
      {item && c && !item.saved ? (
        <>
          <Notice tone="info">{tr('school.empty', { person: name(item) })}</Notice>
          <Button label={tr('school.fill')} onPress={edit} />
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
          <Button label={tr('school.edit')} variant="secondary" size="md" icon={<Pencil size={18} color={t.primary} />} onPress={edit} />
          {preview ? (
            <>
              <SectionLabel>{tr('school.previewH')}</SectionLabel>
              <TeacherPreviewCard p={preview.ok} now={now} />
              {preview.low ? <TeacherPreviewCard p={preview.low} now={now} /> : null}
            </>
          ) : null}
          {link && live ? (
            <LinkCard
              title={tr('school.linkH')}
              hint={tr('school.linkHint')}
              url={link.url}
              qrLabel={tr('school.qrLabel')}
              lines={[tr('school.expires', { date: date(Date.parse(link.expiresAt)) }), link.viewedAt ? tr('school.viewed', { ago: ago(Date.parse(link.viewedAt), now) }) : tr('school.neverViewed')]}
            >
              {linkNote ? <Notice tone={linkNote.tone}>{linkNote.text}</Notice> : null}
              <Button label={tr('school.print')} variant="secondary" size="md" icon={<Printer size={18} color={t.primary} />} onPress={() => void print()} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button label={tr('school.renew')} variant="ghost" size="md" style={{ flex: 1 }} disabled={busy} onPress={() => setSheet('renew')} />
                <Button label={tr('school.revoke')} variant="ghost" size="md" style={{ flex: 1 }} disabled={busy} onPress={() => setSheet('revoke')} />
              </View>
              <Txt size={13} color={t.muted}>
                {c.showValue ? tr('school.privacy') : tr('school.privacyStatus')}
              </Txt>
            </LinkCard>
          ) : (
            <>
              <SectionLabel>{tr('school.linkH')}</SectionLabel>
              <Card style={{ gap: 10 }}>
                {linkNote ? <Notice tone={linkNote.tone}>{linkNote.text}</Notice> : null}
                <Txt size={15} color={t.muted}>
                  {link ? tr('school.expired', { date: date(Date.parse(link.expiresAt)) }) : tr('school.noLink')}
                </Txt>
                <Button label={link ? tr('school.renew') : tr('school.createLink')} variant="secondary" size="md" disabled={busy} onPress={() => item && void run(() => cards.createLink(item.subscriptionId), tr('school.created'))} />
                {link ? <Button label={tr('school.revoke')} variant="ghost" size="md" disabled={busy} onPress={() => setSheet('revoke')} /> : null}
              </Card>
            </>
          )}
        </>
      ) : null}
      <BottomSheet visible={sheet === 'renew'} onClose={() => setSheet(null)} title={tr('school.confirmRenewH')}>
        <Txt size={15}>{tr('school.confirmRenewP')}</Txt>
        <Button label={tr('school.confirmRenewGo')} disabled={busy} onPress={() => item && void run(() => cards.createLink(item.subscriptionId), tr('school.renewed'))} />
        <Button label={tr('common.cancel')} variant="ghost" size="md" onPress={() => setSheet(null)} />
      </BottomSheet>
      <BottomSheet visible={sheet === 'revoke'} onClose={() => setSheet(null)} title={tr('school.confirmRevokeH')}>
        <Txt size={15}>{tr('school.confirmRevokeP')}</Txt>
        <Button label={tr('school.confirmRevokeGo')} variant="danger" disabled={busy} onPress={() => item && void run(() => cards.revokeLink(item.subscriptionId), tr('school.revoked'))} />
        <Button label={tr('common.cancel')} variant="ghost" size="md" onPress={() => setSheet(null)} />
      </BottomSheet>
    </Screen>
  );
}
