import { BookOpen, CloudCheck, CloudUpload, Footprints, Info, TrendingUp } from 'lucide-react';
import { Link } from 'react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { InstancePrefsDto, JournalDto, JournalEntryDto, JournalKind, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { ReadOnlyNotice } from '@/features/entitlements/ReadOnlyNotice';
import { useAsync } from '@/lib/async';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { ConfirmDelete } from './ConfirmDelete';
import { EntryDialog, KIND_COLOR, KINDS } from './EntryDialog';
import { useAccountMe, useNow } from './hooks';
import { journalText, type JournalText } from './journalText';
import { fmtValue } from './model';
import { PersonPicker, useEntriesPerson } from './PersonPicker';
import { withMicroGroups } from './journalModel';
import { nsText } from './nsText';
import { fill } from './text';

/*
 * Dziennik (journal) – the "Moje konto v4" journal: filter chips, entries grouped by day (own entries editable,
 * Nightscout ones read-only), each meal / workout with the measured glucose response, and an analysis column
 * (per-day totals, response to meals by time of day and tag, biggest rises, activity). GET /v1/me/journal.
 * A person whose plan lacks the Logbook keeps their own entries read-only (owner's decision 9.10.2026): the server sends them alone, without the
 * Nightscout ones and the response; no new entry, no edit, no analysis – any entry can be deleted.
 */

const RANGES = [7, 14, 30] as const;

function Seg<T extends string | number>({ label, items, value, onChange, format }: { label: string; items: readonly T[]; value: T; onChange: (v: T) => void; format: (v: T) => string }) {
  return (
    <div role="group" aria-label={label} className="flex gap-0.5 rounded-[10px] bg-surface2 p-[3px]">
      {items.map((v) => (
        <button key={String(v)} type="button" aria-pressed={v === value} onClick={() => onChange(v)} className={cn('whitespace-nowrap rounded-lg px-3 py-1.5 text-[0.8rem] font-semibold', v === value ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted hover:text-foreground')}>
          {format(v)}
        </button>
      ))}
    </div>
  );
}

export function JournalPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const T = journalText(lang);
  const api = useApi();
  const { toast } = useLive();
  const me = useAccountMe();
  const now = useNow(60_000);
  const person = useEntriesPerson(me.data, 'journal');
  const subId = person.picked?.sub.id;
  const readOnly = person.readOnly;
  const [kind, setKind] = useState<JournalKind | 'all'>('all');
  const [days, setDays] = useState<(typeof RANGES)[number]>(7);
  const [dialog, setDialog] = useState<{ entry: JournalEntryDto | null; attachAt?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const prefs = useAsync<InstancePrefsDto | null>((signal) => (subId ? api.getInstancePrefs(subId, { signal }).catch(() => null) : Promise.resolve(null)), [api, subId]);
  const N = nsText(lang).journal;
  // asked once the plans say who has the Logbook: the default person is the first who has it
  const journal = useAsync<JournalDto | null>((signal) => (subId && !person.pending ? api.getJournal({ subscriptionId: subId, days }, { signal }) : Promise.resolve(null)), [api, subId, days, person.pending]);
  // answers kept from the previous person while the new one loads are no answers: never shown under this person's name (AUD-168)
  const j = journal.data && journal.data.subscriptionId === subId ? journal.data : null;
  const pr = prefs.data && prefs.data.subscriptionId === subId ? prefs.data : null;

  /** read-only: deleting one own entry needs no plan (owner's decision 9.10.2026) */
  async function remove(e: JournalEntryDto) {
    setBusy(true);
    setProblem(null);
    try {
      await api.deleteJournalEntry(e.id);
      toast(T.dialog.deleted);
      journal.reload();
    } catch (err) {
      setProblem(toProblem(err));
    }
    setBusy(false);
  }

  const heading = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex flex-col gap-1">
        <span className="text-[0.8rem] text-muted">{tl(t, 'an_g_monitoring')}{person.name ? ` · ${person.name}` : ''}</span>
        <PageHeading title={T.journal.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <PersonPicker label={T.person} {...person} />
        {subId && !person.pending && !readOnly ? (
          <button type="button" onClick={() => setDialog({ entry: null })} data-testid="journal-new" className="h-10 whitespace-nowrap rounded-[11px] bg-primary px-4 text-[0.875rem] font-bold text-primary-foreground hover:bg-primary-hover">
            {T.journal.newEntry}
          </button>
        ) : null}
      </div>
    </div>
  );

  let body: React.ReactNode;
  if ((me.status === 'loading' && !me.data) || (subId && person.pending) || (journal.status === 'loading' && !j)) {
    body = <div aria-busy="true" className="grid gap-3"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-48 w-full" /></div>;
  } else if (me.status === 'error' && !me.data) {
    body = <ProblemAlert problem={me.error} onRetry={me.reload} />;
  } else if (journal.status === 'error' && !j) {
    body = <ProblemAlert problem={journal.error} onRetry={journal.reload} />;
  } else if (!j) {
    body = <EmptyCard T={T} readOnly={readOnly} />;
  } else {
    const items = kind === 'all' ? j.items : j.items.filter((i) => i.kind === kind);
    body = (
      <>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label={T.journal.filters} className="flex flex-wrap gap-2" data-testid="journal-filters">
            {(['all', ...KINDS] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
                className={cn('flex h-[34px] items-center gap-2 rounded-full border px-3.5 text-[0.8rem] font-semibold', kind === k ? 'border-foreground bg-foreground text-background' : 'border-border bg-surface text-muted hover:text-foreground')}
              >
                {k !== 'all' ? <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: KIND_COLOR[k].bg }} /> : null}
                {k === 'all' ? T.all : T.kinds[k]}
                {k !== 'all' && j.summary.counts[k] ? <span className="text-[0.7rem] font-medium tabular-nums">{j.summary.counts[k]}</span> : null}
              </button>
            ))}
          </div>
          <Seg label={T.journal.range} items={RANGES} value={days} onChange={setDays} format={(v) => fill(T.journal.days, { n: v })} />
        </div>
        {!readOnly ? (
          <p className="m-0 flex items-start gap-2 text-[0.8rem] text-g-high" data-testid="journal-ns-note">
            <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              {!pr ? T.journal.readOnlyNote : !pr.journalToNightscout ? N.noteOff : pr.valuesActive ? N.noteValues : N.noteText}{' '}
              {pr ? <>{N.readOnly} <Link to={`/dashboard/people${subId ? `?i=${subId}` : ''}`} className="font-semibold">{N.settings}</Link></> : null}
            </span>
          </p>
        ) : null}
        <div className="flex flex-wrap items-start gap-5">
          <div className="flex min-w-0 flex-[2_1_480px] flex-col gap-5" data-testid="journal-list">
            {items.length ? (
              <DayGroups items={items} j={j} lang={lang} T={T} now={now} onEdit={(e) => setDialog({ entry: e })} onDescribe={(at) => setDialog({ entry: null, attachAt: at })}
                readOnly={readOnly} busy={busy} onDelete={(e) => void remove(e)} />
            ) : <EmptyCard T={T} readOnly={readOnly} />}
          </div>
          {!readOnly ? <Analysis j={j} lang={lang} T={T} /> : null}
        </div>
      </>
    );
  }

  return (
    <AccountShell current="journal" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="journal">
        {heading}
        {readOnly ? <ReadOnlyNotice access={person.access} text={t('gate_ro_entries')} /> : null}
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        {body}
      </div>
      {dialog ? (
        <EntryDialog
          open
          onOpenChange={(o) => { if (!o) setDialog(null); }}
          subscriptionId={subId}
          entry={dialog.entry}
          suggestions={j?.tags ?? []}
          loopMeals={(j?.items ?? []).filter((x) => x.source === 'nightscout' && x.kind === 'meal' && !x.annotationId).map((x) => ({ at: x.at, carbs: x.carbs }))}
          attachAt={dialog.attachAt}
          onSaved={() => {
            journal.reload();
            prefs.reload();
          }}
        />
      ) : null}
    </AccountShell>
  );
}

function EmptyCard({ T, readOnly }: { T: JournalText; readOnly: boolean }) {
  return (
    <section className="flex flex-col items-start gap-2 rounded-xl border border-dashed border-border bg-surface p-6" data-testid="journal-empty">
      <BookOpen aria-hidden="true" className="h-6 w-6 text-primary" />
      <h2 className="m-0 text-[1rem] font-bold">{T.journal.emptyH}</h2>
      {/* read-only: nothing can be logged, so no invitation to log */}
      {!readOnly ? <p className="m-0 max-w-[36em] text-[0.875rem] text-muted">{T.journal.emptyP}</p> : null}
    </section>
  );
}

/** the glucose value in the instance's units, with the unit */
function useGlu(units: 'mg/dl' | 'mmol', lang: string) {
  return (v: number) => `${fmtValue(v, units, lang)} ${units === 'mmol' ? 'mmol/L' : 'mg/dL'}`;
}

function DayGroups({ items, j, lang, T, now, onEdit, onDescribe, readOnly, busy, onDelete }: {
  items: JournalEntryDto[]; j: JournalDto; lang: string; T: JournalText; now: number; onEdit: (e: JournalEntryDto) => void; onDescribe: (at: string) => void;
  /** the person's plan lacks the Logbook: own entries get "Delete" instead of "Edit" */
  readOnly: boolean; busy: boolean; onDelete: (e: JournalEntryDto) => void;
}) {
  const N = nsText(lang).journal;
  const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: j.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayLabel = new Intl.DateTimeFormat(lang, { timeZone: j.timeZone, weekday: 'long', day: 'numeric', month: 'long' });
  const time = new Intl.DateTimeFormat(lang, { timeZone: j.timeZone, hour: '2-digit', minute: '2-digit' });
  const today = dayKey.format(now);
  const yesterday = dayKey.format(now - 86_400_000);
  const groups: { key: string; items: JournalEntryDto[] }[] = [];
  for (const it of items) {
    const k = dayKey.format(new Date(it.at));
    const g = groups[groups.length - 1];
    if (g && g.key === k) g.items.push(it);
    else groups.push({ key: k, items: [it] });
  }
  const glu = useGlu(j.units, lang);
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const s = T.journal;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  return (
    <>
      {groups.map((g) => {
        const ins = g.items.reduce((a, e) => a + (e.kind === 'insulin' ? e.insulin ?? 0 : 0), 0);
        const carbs = g.items.reduce((a, e) => a + (e.kind === 'meal' ? e.carbs ?? 0 : 0), 0);
        const first = new Date(g.items[0]!.at);
        const label = g.key === today ? s.today : g.key === yesterday ? s.yesterday : dayLabel.format(first);
        return (
          <section key={g.key} className="flex flex-col gap-2" aria-label={label}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="m-0 text-[0.75rem] font-bold uppercase tracking-[0.08em] text-muted">{label}</h2>
              {ins || carbs ? (
                <span className="text-[0.78rem] font-semibold text-muted" data-testid="journal-day-sum">
                  {[ins ? fill(N.dayInsulin, { u: fill(s.units, { u: num.format(ins) }) }) : null, carbs ? fill(N.dayCarbs, { g: num.format(carbs) }) : null].filter(Boolean).join(' · ')}
                </span>
              ) : null}
            </div>
            <ul className="m-0 flex list-none flex-col overflow-hidden rounded-xl border border-border bg-surface p-0">
              {withMicroGroups(g.items).map((x) => {
                if (x.type === 'group') {
                  const open = expanded.has(x.id);
                  const total = x.items.reduce((a, i) => a + (i.insulin ?? 0), 0);
                  const t0 = time.format(new Date(x.items[x.items.length - 1]!.at));
                  const t1 = time.format(new Date(x.items[0]!.at));
                  return (
                    <li key={x.id} className="flex flex-col border-b border-border last:border-b-0" data-testid="journal-insulin-group">
                      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 px-4 py-3.5 sm:px-5">
                        <span className="w-11 text-[0.8rem] font-semibold tabular-nums text-muted">{t1}</span>
                        <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[0.75rem] font-extrabold" style={{ background: KIND_COLOR.insulin.bg, color: KIND_COLOR.insulin.fg }}>{x.items.length}</span>
                        <span className="flex min-w-0 flex-[1_1_180px] flex-col gap-0.5">
                          <span className="text-[0.95rem] font-bold">{N.micro} · {t0}–{t1}</span>
                          <span className="text-[0.8rem] text-muted">{fill(N.microN, { n: x.items.length, u: fill(s.units, { u: num.format(total) }) })}</span>
                        </span>
                        <MicroBars items={x.items} />
                        <span className="ml-auto flex items-center gap-3">
                          <span className="whitespace-nowrap text-[0.7rem] font-semibold text-muted">{s.fromNs}</span>
                          <button
                            type="button"
                            aria-expanded={open}
                            onClick={() => setExpanded((prev) => {
                              const next = new Set(prev);
                              if (next.has(x.id)) next.delete(x.id);
                              else next.add(x.id);
                              return next;
                            })}
                            className="text-[0.8rem] font-semibold text-primary hover:underline"
                          >
                            {open ? N.microHide : N.microShow}
                          </button>
                        </span>
                      </div>
                      {open ? <ul className="m-0 flex list-none flex-col border-t border-border bg-surface2/40 p-0">{x.items.map(row)}</ul> : null}
                    </li>
                  );
                }
                return row(x.e);
              })}
            </ul>
          </section>
        );
      })}
    </>
  );

  function row(e: JournalEntryDto) {
                const c = KIND_COLOR[e.kind];
                const detail = [
                  e.carbs != null ? fill(s.carbs, { g: num.format(e.carbs) }) : null,
                  e.insulin != null ? fill(s.units, { u: num.format(e.insulin) }) : null,
                  e.minutes != null ? fill(s.minutes, { m: e.minutes }) : null,
                  e.intensity ? s.intensity[e.intensity] : null,
                  e.value != null ? fill(s.hba1cValue, { v: num.format(e.value) }) : null,
                ].filter(Boolean).join(' · ');
                const title = e.title || (e.kind === 'note' ? e.note : null) || T.kinds[e.kind];
                const meal = e.response?.meal;
                // fresh meal / workout without readings after it yet: the response is still to come, not missing
                const fresh = now - Date.parse(e.at) < 3 * 3_600_000;
                const act = e.response?.activity;
                return (
                  <li key={e.id} className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-border px-4 py-3.5 last:border-b-0 sm:px-5" data-testid="journal-entry" data-kind={e.kind} data-source={e.source}>
                    <span className="w-11 text-[0.8rem] font-semibold tabular-nums text-muted">{time.format(new Date(e.at))}</span>
                    <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[0.75rem] font-extrabold" style={{ background: c.bg, color: c.fg }}>{T.initials[e.kind]}</span>
                    <span className="flex min-w-0 flex-[1_1_180px] flex-col gap-0.5">
                      <span className="truncate text-[0.95rem] font-bold">{title}</span>
                      <span className="text-[0.8rem] text-muted">
                        {T.kinds[e.kind]}{detail ? ` · ${detail}` : ''}
                        {e.note && e.kind !== 'note' ? ` · ${e.note}` : ''}
                      </span>
                    </span>
                    {meal !== undefined ? (
                      <span
                        data-testid="entry-response"
                        className={cn('flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[0.75rem] font-bold', !meal || !meal.complete ? 'bg-surface2 text-muted' : meal.rise > 90 ? 'bg-g-low-bg text-g-low' : meal.rise > 50 ? 'bg-g-high-bg text-g-high' : 'bg-g-ok-bg text-g-ok')}
                      >
                        <TrendingUp aria-hidden="true" className="h-3.5 w-3.5" />
                        {!meal ? (fresh ? s.pending : s.noData) : !meal.complete ? s.pending : meal.rise <= 20 ? s.riseFlat : fill(s.rise, { v: glu(meal.rise), m: meal.peakAfterMin })}
                      </span>
                    ) : null}
                    {act !== undefined ? (
                      <span data-testid="entry-response" className={cn('flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[0.75rem] font-bold', !act ? 'bg-surface2 text-muted' : act.wentLow ? 'bg-g-low-bg text-g-low' : 'bg-g-ok-bg text-g-ok')}>
                        <Footprints aria-hidden="true" className="h-3.5 w-3.5" />
                        {!act ? (fresh ? s.pending : s.noData) : act.wentLow ? `${fill(s.drop, { v: glu(act.drop) })} · ${s.wentLow}` : fill(s.drop, { v: glu(act.drop) })}
                      </span>
                    ) : null}
                    {e.tags.length ? (
                      <span className="flex flex-wrap gap-1.5">
                        {e.tags.map((t) => <span key={t} className="rounded-full bg-surface2 px-2.5 py-0.5 text-[0.75rem] font-semibold text-muted">#{t}</span>)}
                      </span>
                    ) : null}
                    <span className="ml-auto flex items-center gap-3">
                      {e.nightscout && e.nightscout.state !== 'none' ? (
                        <span
                          data-testid="entry-ns"
                          title={e.nightscout.error ?? undefined}
                          className={cn('flex items-center gap-1 whitespace-nowrap text-[0.7rem] font-semibold', e.nightscout.state === 'synced' ? 'text-g-ok' : e.nightscout.error ? 'text-g-high' : 'text-muted')}
                        >
                          {e.nightscout.state === 'synced' ? <CloudCheck aria-hidden="true" className="h-3.5 w-3.5" /> : <CloudUpload aria-hidden="true" className="h-3.5 w-3.5" />}
                          {e.nightscout.state === 'synced' ? N.synced : e.nightscout.error ? N.failing : N.pending}
                        </span>
                      ) : null}
                      {readOnly ? (
                        e.source === 'own' ? (
                          <ConfirmDelete text={T.dialog.delete} label={`${T.dialog.delete}: ${title}`} ask={T.dialog.confirmDelete} yes={T.dialog.confirmYes} cancel={T.dialog.cancel}
                            busy={busy} onDelete={() => onDelete(e)} testId="journal-entry-delete" />
                        ) : null
                      ) : e.editable ? (
                        <button type="button" onClick={() => onEdit(e)} className="text-[0.8rem] font-semibold text-primary hover:underline" aria-label={`${s.edit}: ${title}`}>{s.edit}</button>
                      ) : e.annotationId ? (
                        <>
                          <span className="whitespace-nowrap text-[0.7rem] font-semibold text-muted">{s.fromNs} · {N.described}</span>
                          <button
                            type="button"
                            onClick={() => onEdit({ ...e, id: e.annotationId!, source: 'own', editable: true, carbs: null, insulin: null, attachedTo: e.at })}
                            className="text-[0.8rem] font-semibold text-primary hover:underline"
                            aria-label={`${s.edit}: ${title}`}
                          >
                            {s.edit}
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="whitespace-nowrap text-[0.7rem] font-semibold text-muted">{s.fromNs}</span>
                          {e.kind === 'meal' ? (
                            <button type="button" onClick={() => onDescribe(e.at)} data-testid="entry-describe" className="text-[0.8rem] font-semibold text-primary hover:underline" aria-label={`${N.describe}: ${title}`}>{N.describe}</button>
                          ) : null}
                        </>
                      )}
                    </span>
                  </li>
                );
  }
}

/** tiny bars of the doses in a group, oldest on the left */
function MicroBars({ items }: { items: JournalEntryDto[] }) {
  const max = Math.max(0.1, ...items.map((i) => i.insulin ?? 0));
  return (
    <span aria-hidden="true" className="hidden h-6 items-end gap-[2px] sm:flex">
      {[...items].reverse().slice(-40).map((i) => <span key={i.id} className="w-[3px] rounded-t-sm" style={{ height: `${Math.max(12, ((i.insulin ?? 0) / max) * 100)}%`, background: KIND_COLOR.insulin.bg }} />)}
    </span>
  );
}

function Analysis({ j, lang, T }: { j: JournalDto; lang: string; T: JournalText }) {
  const s = T.journal;
  const sum = j.summary;
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const glu = useGlu(j.units, lang);
  const time = new Intl.DateTimeFormat(lang, { timeZone: j.timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const maxRise = Math.max(1, ...sum.meals.byPart.map((p) => p.avgRise ?? 0));
  const card = 'flex flex-col gap-3 rounded-2xl border border-border bg-surface p-[18px]';
  return (
    <aside className="flex min-w-0 flex-[1_1_300px] flex-col gap-3" aria-label={fill(s.analysisH, { n: sum.days })} data-testid="journal-analysis">
      <div className="flex flex-col gap-3.5 rounded-2xl bg-[#14201E] p-[18px] text-[#F6F4EF] dark:border dark:border-white/10">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#8FA09C]">{fill(s.analysisH, { n: sum.days })}</span>
          <span className="text-[0.7rem] text-[#A9B3B1]">{s.perDay}</span>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div className="flex flex-col gap-0.5"><span className="text-[0.7rem] text-[#A9B3B1]">{s.carbsDay}</span><span className="text-[1.15rem] font-bold">{num.format(sum.carbsPerDay)} g</span></div>
          <div className="flex flex-col gap-0.5"><span className="text-[0.7rem] text-[#A9B3B1]">{s.insulinDay}</span><span className="text-[1.15rem] font-bold">{fill(s.units, { u: num.format(sum.insulinPerDay) })}</span></div>
          <div className="flex flex-col gap-0.5"><span className="text-[0.7rem] text-[#A9B3B1]">{s.activityDay}</span><span className="text-[1.15rem] font-bold">{fill(s.minutes, { m: sum.activityMinutesPerDay })}</span></div>
        </div>
      </div>

      <section className={card} aria-labelledby="ja-meals">
        <h3 id="ja-meals" className="m-0 text-[0.9rem] font-bold">{s.mealsH}</h3>
        {sum.meals.analysed ? (
          <>
            <dl className="m-0 grid grid-cols-3 gap-2">
              <div className="flex flex-col gap-0.5"><dt className="text-[0.7rem] text-muted">{s.avgRise}</dt><dd className="m-0 text-[1rem] font-extrabold" data-testid="journal-avg-rise">+{glu(sum.meals.avgRise ?? 0)}</dd></div>
              <div className="flex flex-col gap-0.5"><dt className="text-[0.7rem] text-muted">{s.avgPeak}</dt><dd className="m-0 text-[1rem] font-extrabold">{fill(s.minutes, { m: sum.meals.avgPeakAfterMin ?? 0 })}</dd></div>
              <div className="flex flex-col gap-0.5"><dt className="text-[0.7rem] text-muted">{s.highPeak}</dt><dd className="m-0 text-[1rem] font-extrabold">{sum.meals.highPeakPct ?? 0}%</dd></div>
            </dl>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {sum.meals.byPart.filter((p) => p.count).map((p) => (
                <li key={p.part} className="flex flex-col gap-1">
                  <span className="flex justify-between gap-2 text-[0.8rem]"><span className="text-muted">{s.parts[p.part]} · {fill(s.meals, { n: p.count })}</span><b>+{glu(p.avgRise ?? 0)}</b></span>
                  <span aria-hidden="true" className="h-1.5 overflow-hidden rounded bg-surface2"><span className="block h-full rounded" style={{ width: `${((p.avgRise ?? 0) / maxRise) * 100}%`, background: (p.avgRise ?? 0) > 90 ? '#E05A5A' : (p.avgRise ?? 0) > 50 ? '#F2B45A' : '#16A36E' }} /></span>
                </li>
              ))}
            </ul>
          </>
        ) : <p className="m-0 text-[0.8rem] text-muted">{s.mealsNone}</p>}
      </section>

      {sum.topRises.length ? (
        <section className={card} aria-labelledby="ja-top">
          <h3 id="ja-top" className="m-0 text-[0.9rem] font-bold">{s.topH}</h3>
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {sum.topRises.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 text-[0.8rem]">
                <span className="min-w-0"><b className="block truncate">{r.title || T.kinds.meal}{r.carbs != null ? ` · ${num.format(r.carbs)} g` : ''}</b><span className="text-muted">{time.format(new Date(r.at))}</span></span>
                <span className="whitespace-nowrap rounded-full bg-g-high-bg px-2 py-0.5 font-bold text-g-high">+{glu(r.rise)}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <section className={card} aria-labelledby="ja-tags">
        <h3 id="ja-tags" className="m-0 text-[0.9rem] font-bold">{s.tagsH}</h3>
        {sum.tags.length ? (
          <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" data-testid="journal-tags">
            {sum.tags.map((t) => (
              <li key={t.tag} className="flex items-center gap-1.5 rounded-full bg-surface2 px-2.5 py-1 text-[0.75rem] font-semibold">
                #{t.tag} <span className="text-muted">×{t.count}</span>
                {t.avgRise != null ? <span className="text-g-high">{fill(s.tagRise, { v: glu(t.avgRise) })}</span> : null}
              </li>
            ))}
          </ul>
        ) : <p className="m-0 text-[0.8rem] text-muted">{s.tagsNone}</p>}
      </section>

      <section className={card} aria-labelledby="ja-act">
        <h3 id="ja-act" className="m-0 text-[0.9rem] font-bold">{s.activityH}</h3>
        {sum.activity.analysed ? (
          <>
            <p className="m-0 text-[0.8rem]">{fill(s.activityAvg, { v: glu(sum.activity.avgDrop ?? 0) })}</p>
            {sum.activity.wentLow ? <p className="m-0 text-[0.8rem] font-semibold text-g-low">{fill(s.activityLow, { n: sum.activity.wentLow })}</p> : null}
          </>
        ) : <p className="m-0 text-[0.8rem] text-muted">{s.activityNone}</p>}
      </section>
    </aside>
  );
}
