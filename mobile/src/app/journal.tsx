import { memo, useCallback, useMemo, useState } from 'react';
import { Pressable, SectionList, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/api/client';
import type { JournalDto, JournalEntryDto, JournalEntryInputDto, JournalKind } from '@/api/dto';
import { useNow, usePeople } from '@/data/hooks';
import { fmtDelta, unitLabel, type Units } from '@/domain/glucose';
import { ADD_KINDS, byDay, emptyForm, filterEntries, insulinTotal, JOURNAL_FILTERS, journalBody, type JournalFilter, type JournalForm } from '@/domain/journal';
import { PersonPicker, pick } from '@/features/cardParts';
import { localeTagOf, minuteUnit, percentText } from '@/i18n';
import { useFormat } from '@/i18n/format';
import { useSession } from '@/state/session';
import { Field } from '@/ui/field';
import { BottomSheet, Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Chip, Notice, Segmented, Txt } from '@/ui/primitives';
import { radius, useTheme } from '@/ui/theme';

const AGO = [0, 15, 30, 60];

/**
 * E15 Dziennik (polecenie właściciela 10.10.2026): wpisy z 7 dni (własne i z Nightscouta) z reakcją cukru po posiłku i ruchu, szybki wpis z telefonu
 * i usunięcie własnego wpisu (GET / POST / DELETE /v1/me/journal). Z pętlą AAPS to kilkaset wpisów tygodniowo (małe dawki insuliny), więc lista jest
 * wirtualna (SectionList rysuje tylko widoczne wiersze), a formularz ma własny stan – pisanie nie przerysowuje listy (właściciel 11.10.2026: „wolno
 * chodziło, jak miałem coś wprowadzić”). Wersja pokazowa: wpisy zostają na tym ekranie.
 */
export default function JournalScreen() {
  const t = useTheme();
  const { t: tr, language, date, time } = useFormat();
  const qc = useQueryClient();
  const live = useSession().source === 'live';
  const now = useNow(60_000);
  const people = usePeople().data;
  const persons = useMemo(() => (people ?? []).map((p) => ({ subscriptionId: p.id, name: p.name, units: p.units })), [people]);
  const [chosen, setChosen] = useState<string | null>(null);
  const person = pick(persons, chosen);
  const key = useMemo(() => ['live', 'journal', person?.subscriptionId], [person?.subscriptionId]);
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<JournalDto>('GET', `/v1/me/journal?subscriptionId=${encodeURIComponent(person!.subscriptionId)}&days=7`),
    enabled: live && !!person,
  });
  const [demo, setDemo] = useState<JournalEntryDto[]>([]);
  const [filter, setFilter] = useState<JournalFilter>('all');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<JournalEntryDto | null>(null);
  const [note, setNote] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null);

  const units: Units = q.data?.units ?? person?.units ?? 'mg/dl';
  const items = live ? q.data?.items : demo;
  const sections = useMemo(
    () => byDay(filterEntries(items ?? [], filter)).map((d) => ({ day: d.day, data: d.items, insulin: insulinTotal(d.items) })),
    [items, filter],
  );
  const errorText = useCallback(
    (e: unknown) => {
      const code = e instanceof ApiError ? e.code : 'error';
      return code === 'screen_not_entitled' ? tr('journal.noPlan') : tr('journal.failed', { code });
    },
    [tr],
  );

  /** zapis z okienka: null = zapisane, tekst = błąd do pokazania w okienku */
  const save = async (body: JournalEntryInputDto): Promise<string | null> => {
    if (!person) return null;
    if (!live) {
      setDemo((d) => [{ id: `demo-${body.at}-${d.length}`, source: 'own', editable: true, at: body.at, kind: body.kind, title: body.title ?? null, carbs: body.carbs ?? null, insulin: body.insulin ?? null, minutes: body.minutes ?? null, value: null, note: body.note ?? null, tags: [] }, ...d]);
    } else {
      try {
        await api<JournalEntryDto>('POST', `/v1/me/journal?subscriptionId=${encodeURIComponent(person.subscriptionId)}`, body);
        await qc.invalidateQueries({ queryKey: key });
      } catch (e) {
        return errorText(e);
      }
    }
    setAdding(false);
    setNote({ tone: 'info', text: tr('journal.saved') });
    return null;
  };
  const remove = async (e: JournalEntryDto) => {
    setOpen(null);
    if (!live) {
      setDemo((d) => d.filter((x) => x.id !== e.id));
      return;
    }
    try {
      await api<void>('DELETE', `/v1/me/journal/${encodeURIComponent(e.id)}`);
      await qc.invalidateQueries({ queryKey: key });
      setNote({ tone: 'info', text: tr('journal.deleted') });
    } catch (err) {
      setNote({ tone: 'danger', text: errorText(err) });
    }
  };
  const dayLabel = (day: number) => {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const m = midnight.getTime();
    return day === m ? tr('journal.today') : day === m - 86_400_000 ? tr('journal.yesterday') : date(day);
  };
  const onOpen = useCallback((e: JournalEntryDto) => setOpen(e), []);

  const header = (
    <View style={{ gap: 12, paddingBottom: 4 }}>
      <TopBar title={tr('more.title')} fallback="/more" />
      <ScreenTitle sub={tr('journal.sub')}>{tr('journal.title')}</ScreenTitle>
      <PersonPicker items={persons} value={person?.subscriptionId} onChange={setChosen} nameOf={(p) => p.name} label={tr('journal.title')} />
      <Button label={tr('journal.add')} onPress={() => setAdding(true)} />
      <Segmented label={tr('journal.filter')} options={JOURNAL_FILTERS.map((f) => ({ value: f, label: tr(`journal.filters.${f}`) }))} value={filter} onChange={setFilter} />
      {note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
      {live && q.error ? <Notice tone="warning">{errorText(q.error)}</Notice> : null}
      {live && q.isLoading ? (
        <Txt size={15} color={t.muted}>
          {tr('cards.loading')}
        </Txt>
      ) : null}
      {!q.isLoading && sections.length === 0 ? (
        <Txt size={15} color={t.muted} style={{ marginHorizontal: 4 }}>
          {tr('journal.empty')}
        </Txt>
      ) : null}
    </View>
  );

  return (
    <Screen scroll={false} contentStyle={{ paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0 }}>
      <SectionList
        sections={sections}
        keyExtractor={(e) => e.id}
        ListHeaderComponent={header}
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24 }}
        stickySectionHeadersEnabled={false}
        initialNumToRender={15}
        windowSize={7}
        keyboardShouldPersistTaps="handled"
        renderSectionHeader={({ section }) => (
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: 16, marginBottom: 8, marginHorizontal: 4 }}>
            <Txt size={14} weight="bold" color={t.muted} style={{ letterSpacing: 0.4 }}>
              {dayLabel(section.day)}
            </Txt>
            {section.insulin !== null ? (
              <Txt size={13} color={t.muted}>
                {tr('journal.dayInsulin', { v: String(section.insulin).replace('.', ',') })}
              </Txt>
            ) : null}
          </View>
        )}
        renderItem={({ item, index, section }) => <EntryRow entry={item} first={index === 0} last={index === section.data.length - 1} units={units} onOpen={onOpen} />}
      />
      <AddEntrySheet visible={adding} onClose={() => setAdding(false)} onSave={save} />
      <BottomSheet visible={!!open} onClose={() => setOpen(null)} title={open ? `${tr(`journal.kind.${open.kind}`)} · ${time(Date.parse(open.at))}` : ''}>
        {open ? <Txt size={16}>{entrySummary(open, tr, language)}</Txt> : null}
        {open ? <Button label={tr('journal.delete')} variant="danger" onPress={() => void remove(open)} /> : null}
        <Button label={tr('common.cancel')} variant="ghost" size="md" onPress={() => setOpen(null)} />
      </BottomSheet>
    </Screen>
  );
}

type Tr = (k: string, o?: Record<string, unknown>) => string;

function entrySummary(e: JournalEntryDto, tr: Tr, language: string): string {
  // ułamki z przecinkiem albo kropką jak w języku aplikacji („1,5 IE”, „1.5 U”)
  const num = (v: number) => new Intl.NumberFormat(localeTagOf(language), { maximumFractionDigits: 2 }).format(v);
  const parts: (string | null)[] =
    e.kind === 'meal'
      ? [e.title, e.carbs != null ? tr('units.carbs', { v: num(e.carbs) }) : null]
      : e.kind === 'insulin'
        ? [e.insulin != null ? tr('units.insulin', { v: num(e.insulin) }) : null, e.note]
        : e.kind === 'activity'
          ? [e.title, e.minutes != null ? `${e.minutes}\u00a0${minuteUnit(language)}` : null]
          : e.kind === 'hba1c'
            ? [e.value != null ? percentText(e.value, language, 2) : null]
            : [e.title, e.note];
  return parts.filter(Boolean).join(' · ');
}

/** jeden wpis listy; memo – przewijanie i nowe wpisy nie przerysowują pozostałych wierszy */
const EntryRow = memo(function EntryRow({ entry: e, first, last, units, onOpen }: { entry: JournalEntryDto; first: boolean; last: boolean; units: Units; onOpen: (e: JournalEntryDto) => void }) {
  const t = useTheme();
  const { t: tr, language, time, locale } = useFormat();
  // reakcja dopiero po pełnym czasie pomiaru (posiłek 3 h, ruch 2 h) – wcześniej „+0 po 5 min” tylko myli
  const m = e.response?.meal;
  const a = e.response?.activity;
  const reaction = m?.complete
    ? tr('journal.mealRise', { rise: `${fmtDelta(m.rise, units, locale)}\u00a0${unitLabel(units)}`, min: m.peakAfterMin })
    : a?.complete
      ? tr('journal.activityDrop', { drop: `${fmtDelta(a.drop, units, locale).replace(/^[+−-]/, '')}\u00a0${unitLabel(units)}` })
      : null;
  const summary = entrySummary(e, tr, language);
  return (
    <Pressable
      accessibilityRole={e.editable ? 'button' : undefined}
      disabled={!e.editable}
      onPress={() => onOpen(e)}
      style={{
        flexDirection: 'row',
        gap: 12,
        paddingVertical: 12,
        paddingHorizontal: 16,
        backgroundColor: t.surface,
        borderColor: t.border,
        borderLeftWidth: 1,
        borderRightWidth: 1,
        borderTopWidth: first ? 1 : 0,
        borderBottomWidth: last ? 1 : 0,
        borderTopLeftRadius: first ? radius.xl : 0,
        borderTopRightRadius: first ? radius.xl : 0,
        borderBottomLeftRadius: last ? radius.xl : 0,
        borderBottomRightRadius: last ? radius.xl : 0,
      }}
    >
      {!first ? <View style={{ position: 'absolute', top: 0, left: 16, right: 16, height: 1, backgroundColor: t.divider }} /> : null}
      <Txt size={15} weight="bold" color={t.muted} style={{ width: 48 }}>
        {time(Date.parse(e.at))}
      </Txt>
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Txt size={16} weight="bold">
            {tr(`journal.kind.${e.kind}`)}
          </Txt>
          {e.source === 'nightscout' ? <Chip label={tr('journal.fromNs')} bg={t.surface2} fg={t.muted} /> : null}
        </View>
        {summary ? <Txt size={15}>{summary}</Txt> : null}
        {reaction ? (
          <Txt size={14} color={t.muted}>
            {reaction}
          </Txt>
        ) : null}
      </View>
    </Pressable>
  );
});

/** formularz wpisu z własnym stanem: każda litera przerysowuje tylko okienko, nie listę kilkuset wpisów */
function AddEntrySheet({ visible, onClose, onSave }: { visible: boolean; onClose: () => void; onSave: (body: JournalEntryInputDto) => Promise<string | null> }) {
  const { t: tr } = useFormat();
  const [kind, setKind] = useState<JournalKind>('meal');
  const [form, setForm] = useState<JournalForm>(emptyForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const out = journalBody(kind, form);
    if ('missing' in out) {
      setError(tr(`journal.missing.${out.missing}`));
      return;
    }
    setBusy(true);
    const failed = await onSave(out.body);
    setBusy(false);
    setError(failed);
    if (!failed) setForm(emptyForm());
  };
  return (
    <BottomSheet visible={visible} onClose={onClose} title={tr('journal.add')}>
      <Segmented
        label={tr('journal.add')}
        options={ADD_KINDS.map((k) => ({ value: k, label: tr(`journal.kind.${k}`) }))}
        value={kind}
        onChange={(k) => {
          setError(null);
          setKind(k);
        }}
      />
      {kind === 'meal' ? (
        <>
          <Field label={tr('journal.carbsField')} value={form.carbs} onChangeText={(v) => setForm((f) => ({ ...f, carbs: v }))} keyboardType="decimal-pad" />
          <Field label={tr('journal.titleField')} value={form.title} onChangeText={(v) => setForm((f) => ({ ...f, title: v }))} maxLength={80} />
        </>
      ) : kind === 'insulin' ? (
        <Field label={tr('journal.insulinField')} value={form.insulin} onChangeText={(v) => setForm((f) => ({ ...f, insulin: v }))} keyboardType="decimal-pad" />
      ) : kind === 'activity' ? (
        <>
          <Field label={tr('journal.minutesField')} value={form.minutes} onChangeText={(v) => setForm((f) => ({ ...f, minutes: v }))} keyboardType="number-pad" />
          <Field label={tr('journal.titleField')} value={form.title} onChangeText={(v) => setForm((f) => ({ ...f, title: v }))} maxLength={80} />
        </>
      ) : (
        <Field label={tr('journal.noteField')} value={form.note} onChangeText={(v) => setForm((f) => ({ ...f, note: v }))} maxLength={500} multiline />
      )}
      <Segmented
        label={tr('journal.when')}
        options={AGO.map((n) => ({ value: String(n), label: n === 0 ? tr('journal.now') : tr('journal.ago', { n }) }))}
        value={String(form.ago)}
        onChange={(v) => setForm((f) => ({ ...f, ago: Number(v) }))}
      />
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button label={tr('journal.save')} disabled={busy} onPress={() => void submit()} />
    </BottomSheet>
  );
}
