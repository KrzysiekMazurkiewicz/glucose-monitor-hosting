import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/api/client';
import type { JournalDto, JournalEntryDto, JournalKind } from '@/api/dto';
import { useNow, usePeople } from '@/data/hooks';
import { fmtDelta, unitLabel, type Units } from '@/domain/glucose';
import { ADD_KINDS, byDay, emptyForm, journalBody, type JournalForm } from '@/domain/journal';
import { PersonPicker, pick } from '@/features/cardParts';
import { useFormat } from '@/i18n/format';
import { useSession } from '@/state/session';
import { Field } from '@/ui/field';
import { BottomSheet, Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Chip, Notice, SectionLabel, Segmented, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

const AGO = [0, 15, 30, 60];

/**
 * E15 Dziennik (polecenie właściciela 10.10.2026): wpisy z 7 dni (własne i z Nightscouta) z reakcją cukru po posiłku i ruchu, szybki wpis z telefonu
 * i usunięcie własnego wpisu (GET / POST / DELETE /v1/me/journal). Wersja pokazowa: wpisy zostają na tym ekranie.
 */
export default function JournalScreen() {
  const t = useTheme();
  const { t: tr, time, date, locale } = useFormat();
  const qc = useQueryClient();
  const now = useNow();
  const live = useSession().source === 'live';
  const people = usePeople().data ?? [];
  const persons = people.map((p) => ({ subscriptionId: p.id, name: p.name, units: p.units }));
  const [chosen, setChosen] = useState<string | null>(null);
  const person = pick(persons, chosen);
  const key = ['live', 'journal', person?.subscriptionId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<JournalDto>('GET', `/v1/me/journal?subscriptionId=${encodeURIComponent(person!.subscriptionId)}&days=7`),
    enabled: live && !!person,
  });
  const [demo, setDemo] = useState<JournalEntryDto[]>([]);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<JournalKind>('meal');
  const [form, setForm] = useState<JournalForm>(emptyForm);
  const [open, setOpen] = useState<JournalEntryDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const units: Units = q.data?.units ?? person?.units ?? 'mg/dl';
  const items = live ? (q.data?.items ?? []) : demo;
  const errorText = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : 'error';
    return code === 'screen_not_entitled' ? tr('journal.noPlan') : tr('journal.failed', { code });
  };

  const save = async () => {
    if (!person) return;
    const out = journalBody(kind, form);
    if ('missing' in out) {
      setFormError(tr(`journal.missing.${out.missing}`));
      return;
    }
    setFormError(null);
    if (!live) {
      const b = out.body;
      setDemo((d) => [{ id: `demo-${b.at}-${d.length}`, source: 'own', editable: true, at: b.at, kind: b.kind, title: b.title ?? null, carbs: b.carbs ?? null, insulin: b.insulin ?? null, minutes: b.minutes ?? null, value: null, note: b.note ?? null, tags: [] }, ...d]);
      done();
      return;
    }
    setBusy(true);
    try {
      await api<JournalEntryDto>('POST', `/v1/me/journal?subscriptionId=${encodeURIComponent(person.subscriptionId)}`, out.body);
      await qc.invalidateQueries({ queryKey: key });
      done();
    } catch (e) {
      setFormError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const done = () => {
    setAdding(false);
    setForm(emptyForm());
    setNote({ tone: 'info', text: tr('journal.saved') });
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

  const num = (v: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(v);
  const summary = (e: JournalEntryDto) => {
    const parts: (string | null)[] =
      e.kind === 'meal'
        ? [e.title, e.carbs != null ? `${num(e.carbs)} g` : null]
        : e.kind === 'insulin'
          ? [e.insulin != null ? `${num(e.insulin)} ${tr('units.insulinShort')}` : null, e.note]
          : e.kind === 'activity'
            ? [e.title, e.minutes != null ? `${e.minutes} min` : null]
            : e.kind === 'hba1c'
              ? [e.value != null ? `${num(e.value)}%` : null]
              : [e.title, e.note];
    return parts.filter(Boolean).join(' · ');
  };
  const reaction = (e: JournalEntryDto) => {
    // reakcja dopiero po pełnym czasie pomiaru (posiłek 3 h, ruch 2 h) – wcześniej „+0 po 5 min” tylko myli
    const m = e.response?.meal;
    if (m?.complete) return tr('journal.mealRise', { rise: `${fmtDelta(m.rise, units, locale)} ${unitLabel(units)}`, min: m.peakAfterMin });
    const a = e.response?.activity;
    if (a?.complete) return tr('journal.activityDrop', { drop: `${fmtDelta(a.drop, units, locale).replace(/^[+−-]/, '')} ${unitLabel(units)}` });
    return null;
  };
  const dayLabel = (day: number) => {
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    return day === today.getTime() ? tr('journal.today') : day === today.getTime() - 86_400_000 ? tr('journal.yesterday') : date(day);
  };

  return (
    <Screen>
      <TopBar title={tr('more.title')} fallback="/more" />
      <ScreenTitle sub={tr('journal.sub')}>{tr('journal.title')}</ScreenTitle>
      <PersonPicker items={persons} value={person?.subscriptionId} onChange={setChosen} nameOf={(p) => p.name} label={tr('journal.title')} />
      <Button label={tr('journal.add')} onPress={() => { setFormError(null); setAdding(true); }} />
      {note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
      {live && q.error ? <Notice tone="warning">{errorText(q.error)}</Notice> : null}
      {live && q.isLoading ? (
        <Txt size={15} color={t.muted}>
          {tr('cards.loading')}
        </Txt>
      ) : null}
      {!q.isLoading && items.length === 0 ? (
        <Txt size={15} color={t.muted} style={{ marginHorizontal: 4 }}>
          {tr('journal.empty')}
        </Txt>
      ) : null}
      {byDay(items).map((d) => (
        <View key={d.day} style={{ gap: 8 }}>
          <SectionLabel>{dayLabel(d.day)}</SectionLabel>
          <Card style={{ paddingVertical: 2 }}>
            {d.items.map((e, i) => {
              const r = reaction(e);
              return (
                <Pressable
                  key={e.id}
                  accessibilityRole={e.editable ? 'button' : undefined}
                  disabled={!e.editable}
                  onPress={() => setOpen(e)}
                  style={{ flexDirection: 'row', gap: 12, paddingVertical: 12, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: t.divider }}
                >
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
                    {summary(e) ? <Txt size={15}>{summary(e)}</Txt> : null}
                    {r ? (
                      <Txt size={14} color={t.muted}>
                        {r}
                      </Txt>
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </Card>
        </View>
      ))}

      <BottomSheet visible={adding} onClose={() => setAdding(false)} title={tr('journal.add')}>
        <Segmented label={tr('journal.add')} options={ADD_KINDS.map((k) => ({ value: k, label: tr(`journal.kind.${k}`) }))} value={kind} onChange={(k) => { setFormError(null); setKind(k); }} />
        {kind === 'meal' ? (
          <>
            <Field label={tr('journal.carbsField')} value={form.carbs} onChangeText={(v) => setForm({ ...form, carbs: v })} keyboardType="decimal-pad" />
            <Field label={tr('journal.titleField')} value={form.title} onChangeText={(v) => setForm({ ...form, title: v })} maxLength={80} />
          </>
        ) : kind === 'insulin' ? (
          <Field label={tr('journal.insulinField')} value={form.insulin} onChangeText={(v) => setForm({ ...form, insulin: v })} keyboardType="decimal-pad" />
        ) : kind === 'activity' ? (
          <>
            <Field label={tr('journal.minutesField')} value={form.minutes} onChangeText={(v) => setForm({ ...form, minutes: v })} keyboardType="number-pad" />
            <Field label={tr('journal.titleField')} value={form.title} onChangeText={(v) => setForm({ ...form, title: v })} maxLength={80} />
          </>
        ) : (
          <Field label={tr('journal.noteField')} value={form.note} onChangeText={(v) => setForm({ ...form, note: v })} maxLength={500} multiline />
        )}
        <Segmented
          label={tr('journal.when')}
          options={AGO.map((n) => ({ value: String(n), label: n === 0 ? tr('journal.now') : tr('journal.ago', { n }) }))}
          value={String(form.ago)}
          onChange={(v) => setForm({ ...form, ago: Number(v) })}
        />
        {formError ? <Notice tone="danger">{formError}</Notice> : null}
        <Button label={tr('journal.save')} disabled={busy} onPress={() => void save()} />
      </BottomSheet>

      <BottomSheet visible={!!open} onClose={() => setOpen(null)} title={open ? `${tr(`journal.kind.${open.kind}`)} · ${time(Date.parse(open.at))}` : ''}>
        {open && summary(open) ? <Txt size={16}>{summary(open)}</Txt> : null}
        {open ? <Button label={tr('journal.delete')} variant="danger" onPress={() => void remove(open)} /> : null}
        <Button label={tr('common.cancel')} variant="ghost" size="md" onPress={() => setOpen(null)} />
      </BottomSheet>
    </Screen>
  );
}
