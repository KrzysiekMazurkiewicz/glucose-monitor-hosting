import { Download, Info, Pencil, Pill, Plus, Undo2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { GlucoseUnit, MedicationDto, MedsFilterKind, MedsIntakeItemDto, MedsItemDto, MedsReadingItemDto, MedsViewDto, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { MedicalNotice } from '@/components/MedicalNotice';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { ReadOnlyNotice } from '@/features/entitlements/ReadOnlyNotice';
import { useAsync } from '@/lib/async';
import { useIdempotencyKey } from '@/lib/idempotency';
import { cn } from '@/lib/utils';
import { ConfirmDelete } from './ConfirmDelete';
import { useAccountMe, useNow } from './hooks';
import { IntakeDialog, MedicationDialog, ReadingDialog, type IntakeMed } from './MedsDialogs';
import { RANGE_PRESETS, addDays, dayKey, fmtClock, fmtDay, fmtDose, fmtHba1c, fmtReading, fmtWhen, glucoseConverted, groupByDay, nowMs, rangeFor, type RangePreset } from './medsModel';
import { medsText, type MedsText } from './medsText';
import { PersonPicker, useEntriesPerson } from './PersonPicker';
import { fill } from './text';

/*
 * Zdrowie › Leki i pomiary – GET /v1/me/meds. The person's medication with a one-click intake (and "Undo"), extra readings next to glucose
 * (finger-stick glucose, weight, blood pressure, ketones, temperature) and one history by day with a date range and a type filter.
 * HbA1c comes from the Journal and stays read-only here. Nothing on this screen is sent to Nightscout. Times are UTC in the API and
 * shown on the person's clock (`timeZone` of the view). A person whose plan lacks the screen keeps it read-only (owner's decision 9.10.2026):
 * no adding, no intake, no edit or archive; an intake, a reading and a medication without intakes can be deleted, the export stays.
 */

const FILTERS: readonly MedsFilterKind[] = ['intake', 'glucose', 'weight', 'blood_pressure', 'ketones', 'temperature', 'hba1c'];
const DOT: Record<MedsFilterKind, string> = {
  intake: '#4F72B8', glucose: '#C77A12', weight: '#3FA372', blood_pressure: '#B5527A', ketones: '#8A9492', temperature: '#2E8FA3', hba1c: '#8A5BB0',
};
const card = 'flex min-w-0 flex-col rounded-xl border border-border bg-surface';
const CSV_DAYS = 90;

function Seg<T extends string>({ label, items, value, onChange, format, testId }: { label: string; items: readonly T[]; value: T; onChange: (v: T) => void; format: (v: T) => string; testId: string }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-0.5 rounded-[10px] bg-surface2 p-[3px]" data-testid={testId}>
      {items.map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === value}
          onClick={() => onChange(v)}
          className={cn('min-h-11 whitespace-nowrap rounded-lg px-3 py-1.5 text-[0.8rem] font-semibold', v === value ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted hover:text-foreground')}
        >
          {format(v)}
        </button>
      ))}
    </div>
  );
}

type Dialog =
  | { kind: 'med'; med: MedicationDto | null }
  | { kind: 'intake'; med: IntakeMed; entry: MedsIntakeItemDto | null }
  | { kind: 'reading'; entry: MedsReadingItemDto | null };

export function MedsPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const M = medsText(lang);
  const api = useApi();
  const { toast } = useLive();
  const me = useAccountMe();
  const now = useNow(60_000);
  const person = useEntriesPerson(me.data, 'meds');
  const subId = person.picked?.sub.id;
  const readOnly = person.readOnly;
  const browserTz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Warsaw', []);
  const [tz, setTz] = useState(browserTz);
  const [preset, setPreset] = useState<RangePreset>('7d');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [kind, setKind] = useState<MedsFilterKind | 'all'>('all');
  /** the instant the presets end at ("now"): renewed on every refresh and every change of the range, not every minute (no polling) */
  const [anchor, setAnchor] = useState(nowMs);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busyMed, setBusyMed] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ id: string; text: string } | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [deleting, setDeleting] = useState(false);
  const quickKey = useIdempotencyKey();
  const inFlight = useRef(false);

  const range = rangeFor(preset, anchor, tz, custom);
  const rangeOk = typeof range === 'object';
  // asked once the plans say who has the screen: the default person is the first who has it
  const view = useAsync<MedsViewDto | null>(
    (signal) => (subId && rangeOk && !person.pending ? api.getMeds({ subscriptionId: subId, from: range.from, to: range.to, ...(kind !== 'all' ? { kinds: [kind] } : {}) }, { signal }) : Promise.resolve(null)),
    [api, subId, rangeOk ? range.from : '', rangeOk ? range.to : '', kind, person.pending],
  );
  // The last good answer of THIS person stays on screen while the range is impossible (the request is not made then, `view.data` is null) and while
  // a new one loads: the controls the person is typing in are never replaced by a skeleton. Another person's answer is never shown.
  const fresh = view.data && view.data.subscriptionId === subId ? view.data : null;
  const [kept, setKept] = useState<MedsViewDto | null>(null);
  if (fresh && fresh !== kept) setKept(fresh);
  const data = kept && kept.subscriptionId === subId ? kept : null;

  // the person's time zone comes with the first answer; a day boundary computed with the browser's zone is redone once with theirs
  // ("adjust state while rendering", guarded by a condition: it settles on the next render)
  if (data?.timeZone && data.timeZone !== tz) setTz(data.timeZone);
  // the "Undo" offer expires with the next action or after a while
  useEffect(() => {
    if (!undo) return;
    const id = window.setTimeout(() => setUndo(null), 45_000);
    return () => window.clearTimeout(id);
  }, [undo]);

  const refresh = () => {
    if (preset === 'custom') view.reload();
    else setAnchor(nowMs());
  };
  const pickPreset = (p: RangePreset) => {
    setPreset(p);
    setAnchor(nowMs());
    if (p === 'custom' && !custom.from) {
      const today = dayKey(nowMs(), tz);
      setCustom({ from: addDays(today, -6), to: today });
    }
  };

  const units: GlucoseUnit = data?.units ?? 'mg/dl';
  const timeZone = data?.timeZone ?? tz;
  const active = (data?.medications ?? []).filter((m) => !m.archived);
  const archived = (data?.medications ?? []).filter((m) => m.archived);
  const lastIntakes = data?.lastIntakes ?? {};

  async function quickSave(m: MedicationDto) {
    // a ref, not the state: two clicks in a row can arrive before the button is re-rendered as disabled
    if (inFlight.current) return;
    inFlight.current = true;
    setBusyMed(m.id);
    setProblem(null);
    try {
      const saved = await api.createIntake({ medicationId: m.id }, quickKey.keyFor(m.id));
      quickKey.settle();
      setUndo({ id: saved.id, text: fill(M.savedIntake, { name: m.name, dose: fmtDose(saved.dose, m.unit, M.units, lang), time: fmtClock(saved.at, timeZone, lang) }) });
      refresh();
    } catch (e) {
      setProblem(toProblem(e));
    }
    inFlight.current = false;
    setBusyMed(null);
  }

  async function undoQuick() {
    if (!undo) return;
    const id = undo.id;
    setProblem(null);
    try {
      await api.deleteIntake(id);
      setUndo(null);
      toast(M.undone);
      refresh();
    } catch (e) {
      const p = toProblem(e);
      if (p.code === 'intake_not_found') {
        setUndo(null);
        refresh();
      } else setProblem(p);
    }
  }

  async function setArchived(m: MedicationDto, value: boolean) {
    setProblem(null);
    try {
      await api.updateMedication(m.id, { archived: value });
      toast(value ? M.dlg.archived : M.dlg.restored);
      refresh();
    } catch (e) {
      setProblem(toProblem(e));
    }
  }

  /** read-only: deleting a medication without intakes, an intake or a reading needs no plan (owner's decision 9.10.2026) */
  async function remove(run: () => Promise<void>, done: string) {
    setDeleting(true);
    setProblem(null);
    try {
      await run();
      toast(done);
      refresh();
    } catch (e) {
      setProblem(toProblem(e));
    }
    setDeleting(false);
  }

  async function exportCsv() {
    setProblem(null);
    try {
      const text = await api.exportMedsCsv({ subscriptionId: subId, days: CSV_DAYS });
      const url = URL.createObjectURL(new Blob([text.startsWith('\ufeff') ? text : `\ufeff${text}`], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `glucarehub-leki-${data?.subdomain ?? 'export'}-${CSV_DAYS}d.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(M.exported);
    } catch (e) {
      setProblem(toProblem(e));
    }
  }

  const asIntakeMed = (m: MedicationDto): IntakeMed => ({ id: m.id, name: m.name, unit: m.unit, defaultDose: m.defaultDose });

  const heading = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-[0.8rem] text-muted">{M.kicker}{person.name ? ` · ${person.name}` : ''}</span>
        <PageHeading title={M.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
        <p className="m-0 max-w-[680px] text-[0.95rem] text-muted">{M.lead}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <PersonPicker label={M.person} {...person} />
        {subId ? (
          <>
            {!person.pending && !readOnly ? <Button size="sm" onClick={() => setDialog({ kind: 'reading', entry: null })} data-testid="meds-add-reading"><Plus aria-hidden="true" className="h-4 w-4" />{M.addReading}</Button> : null}
            <Button size="sm" variant="secondary" onClick={() => void exportCsv()} data-testid="meds-export"><Download aria-hidden="true" className="h-4 w-4" />{M.export}</Button>
          </>
        ) : null}
      </div>
    </div>
  );

  let body: React.ReactNode;
  if ((me.status === 'loading' && !me.data) || (subId && person.pending) || (subId && view.status === 'loading' && !data && rangeOk)) {
    body = <div aria-busy="true" className="grid gap-3"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div>;
  } else if (me.status === 'error' && !me.data) {
    body = <ProblemAlert problem={me.error} onRetry={me.reload} />;
  } else if (!subId) {
    body = (
      <section className={cn(card, 'items-start gap-3 p-6')} data-testid="meds-no-person">
        <Pill aria-hidden="true" className="h-6 w-6 text-primary" />
        <h2 className="m-0 text-[1.1rem] font-bold">{M.noPersonH}</h2>
        <p className="m-0 max-w-[640px] text-[0.9rem] leading-relaxed text-muted">{M.noPersonP}</p>
        <Link to="/dashboard" className="flex h-11 items-center rounded-xl bg-primary px-5 text-[0.875rem] font-bold text-primary-foreground no-underline hover:bg-primary-hover">{M.noPersonCta}</Link>
      </section>
    );
  } else if (view.status === 'error' && !data) {
    body = <ProblemAlert problem={view.error} onRetry={view.reload} />;
  } else {
    body = (
      <>
        <p className="m-0 flex items-start gap-2 text-[0.8rem] text-g-high" data-testid="meds-privacy">
          <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{M.privacy}</span>
        </p>

        <section className={card} aria-labelledby="meds-h" data-testid="meds-list">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-5">
            <h2 id="meds-h" className="m-0 text-[1.05rem] font-bold">{M.medsH}</h2>
            {!readOnly ? <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'med', med: null })} data-testid="meds-add-med"><Plus aria-hidden="true" className="h-4 w-4" />{M.addMed}</Button> : null}
          </div>
          {active.length ? (
            <ul className="m-0 mt-2 list-none p-0">
              {active.map((m) => {
                const last = lastIntakes[m.id];
                const dose = m.defaultDose != null ? fmtDose(m.defaultDose, m.unit, M.units, lang) : null;
                return (
                  <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-border px-4 py-3.5 sm:px-5" data-testid="med-card">
                    <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5">
                      <b className="text-[1rem] [overflow-wrap:anywhere]" data-testid="med-name-text">{m.name}</b>
                      <span className="text-[0.8rem] text-muted">{M.kinds[m.kind]} · {dose ? fill(M.defaultDose, { dose }) : M.noDefaultDose}</span>
                      <span className="text-[0.8rem] text-muted" data-testid="med-last">{last ? fill(M.lastTaken, { when: fmtWhen(last, now, timeZone, lang) }) : M.neverTaken}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {readOnly ? (
                        // a medication with intakes is archived, not deleted – a change: its intakes go first
                        !last ? <MedDelete M={M} name={m.name} busy={deleting} onDelete={() => void remove(() => api.deleteMedication(m.id), M.dlg.deletedMed)} /> : null
                      ) : (
                        <>
                          {dose ? (
                            <Button size="sm" disabled={busyMed !== null} onClick={() => void quickSave(m)} aria-label={fill(M.quickAria, { name: m.name, dose })} data-testid="med-quick">{fill(M.quick, { dose })}</Button>
                          ) : (
                            <Button size="sm" onClick={() => setDialog({ kind: 'intake', med: asIntakeMed(m), entry: null })} aria-label={fill(M.quickNoDoseAria, { name: m.name })} data-testid="med-quick">{M.quickNoDose}</Button>
                          )}
                          {dose ? <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'intake', med: asIntakeMed(m), entry: null })} aria-label={fill(M.otherTimeAria, { name: m.name })} data-testid="med-other">{M.otherTime}</Button> : null}
                          <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'med', med: m })} aria-label={fill(M.editMedAria, { name: m.name })} data-testid="med-edit"><Pencil aria-hidden="true" className="h-4 w-4" />{M.editMed}</Button>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="flex flex-col items-start gap-2 p-5" data-testid="meds-empty">
              <Pill aria-hidden="true" className="h-6 w-6 text-primary" />
              <h3 className="m-0 text-[1rem] font-bold">{M.medsEmptyH}</h3>
              {!readOnly ? <p className="m-0 max-w-[640px] text-[0.9rem] leading-relaxed text-muted">{M.medsEmptyP}</p> : null}
            </div>
          )}
          {archived.length ? (
            <details className="border-t border-border px-4 py-3 sm:px-5" data-testid="meds-archived">
              <summary className="min-h-11 cursor-pointer py-2 text-[0.85rem] font-semibold text-muted">{fill(M.archivedH, { n: archived.length })}</summary>
              <ul className="m-0 list-none p-0">
                {archived.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="med-archived-row">
                    <span className="min-w-0 text-[0.9rem] text-muted [overflow-wrap:anywhere]">{m.name} · {M.kinds[m.kind]}</span>
                    <span className="flex gap-2">
                      {readOnly ? (
                        !lastIntakes[m.id] ? <MedDelete M={M} name={m.name} busy={deleting} onDelete={() => void remove(() => api.deleteMedication(m.id), M.dlg.deletedMed)} /> : null
                      ) : (
                        <>
                          <Button size="sm" variant="secondary" onClick={() => void setArchived(m, false)} aria-label={`${M.restore}: ${m.name}`} data-testid="med-restore">{M.restore}</Button>
                          <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'med', med: m })} aria-label={fill(M.editMedAria, { name: m.name })}><Pencil aria-hidden="true" className="h-4 w-4" />{M.editMed}</Button>
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>

        <section className="flex flex-col gap-3" aria-labelledby="meds-hist-h" data-testid="meds-history">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="meds-hist-h" className="m-0 text-[1.05rem] font-bold">{M.historyH}</h2>
            <Seg label={M.range} items={RANGE_PRESETS} value={preset} onChange={pickPreset} format={(p) => M.ranges[p]} testId="meds-range" />
          </div>
          {preset === 'custom' ? (
            <div className="flex flex-wrap items-end gap-3" data-testid="meds-custom">
              <label className="flex flex-col gap-1.5"><span className="text-[0.85rem] font-semibold">{M.from}</span><Input type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} data-testid="meds-from" /></label>
              <label className="flex flex-col gap-1.5"><span className="text-[0.85rem] font-semibold">{M.to}</span><Input type="date" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} data-testid="meds-to" /></label>
            </div>
          ) : null}
          {!rangeOk ? <p className="m-0 text-[0.85rem] font-semibold text-bad" role="alert" data-testid="meds-range-error">{M.rangeErr[range]}</p> : null}
          <div role="group" aria-label={M.filter} className="flex flex-wrap gap-2" data-testid="meds-filters">
            {(['all', ...FILTERS] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
                data-testid={`meds-filter-${k}`}
                className={cn('flex min-h-11 items-center gap-2 rounded-full border px-3.5 text-[0.8rem] font-semibold', kind === k ? 'border-foreground bg-foreground text-background' : 'border-border bg-surface text-muted hover:text-foreground')}
              >
                {k !== 'all' ? <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: DOT[k] }} /> : null}
                {k === 'all' ? M.all : M.filters[k]}
              </button>
            ))}
          </div>
          {data && rangeOk ? (
            data.items.length ? (
              <>
                <Timeline items={data.items} timeZone={timeZone} units={units} lang={lang} M={M} subId={subId}
                  onEdit={(it) => {
                    if (it.kind === 'intake') {
                      const m = data.medications.find((x) => x.id === it.medicationId);
                      setDialog({ kind: 'intake', med: m ? asIntakeMed(m) : { id: it.medicationId, name: it.medication.name, unit: it.unit, defaultDose: null }, entry: it });
                    } else if (it.kind === 'reading') setDialog({ kind: 'reading', entry: it });
                  }}
                  onDelete={readOnly ? (it) => void remove(() => (it.kind === 'intake' ? api.deleteIntake(it.id) : api.deleteReading(it.id)), M.dlg.deletedEntry) : undefined} deleting={deleting} />
                {data.truncated ? <p className="m-0 text-[0.8rem] text-muted" data-testid="meds-truncated">{M.truncated}</p> : null}
              </>
            ) : (
              <section className={cn(card, 'items-start gap-1 border-dashed p-6')} data-testid="meds-history-empty">
                <h3 className="m-0 text-[1rem] font-bold">{kind === 'all' ? M.emptyRange : M.emptyFilter}</h3>
                {!readOnly ? <p className="m-0 text-[0.9rem] text-muted">{M.emptyHint}</p> : null}
              </section>
            )
          ) : null}
        </section>
      </>
    );
  }

  return (
    <AccountShell current="meds" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="meds">
        {heading}
        {readOnly ? <ReadOnlyNotice access={person.access} text={t('gate_ro_entries')} /> : null}
        <MedicalNotice />
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        {undo ? (
          <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-primary/40 bg-primary-soft px-4 py-3" data-testid="meds-undo">
            <span className="min-w-0 text-[0.9rem] font-semibold [overflow-wrap:anywhere]">{undo.text}</span>
            <span className="flex items-center gap-1">
              <Button size="sm" variant="secondary" onClick={() => void undoQuick()} data-testid="meds-undo-btn"><Undo2 aria-hidden="true" className="h-4 w-4" />{M.undo}</Button>
              <button type="button" onClick={() => setUndo(null)} aria-label={M.closeNote} className="grid h-11 w-11 place-items-center rounded-lg hover:bg-surface2"><X aria-hidden="true" className="h-4 w-4" /></button>
            </span>
          </div>
        ) : null}
        {body}
      </div>
      {dialog?.kind === 'med' ? (
        <MedicationDialog open onOpenChange={(o) => { if (!o) setDialog(null); }} med={dialog.med} hasHistory={!!(dialog.med && lastIntakes[dialog.med.id])} subscriptionId={subId} onDone={refresh} />
      ) : null}
      {dialog?.kind === 'intake' ? (
        <IntakeDialog open onOpenChange={(o) => { if (!o) setDialog(null); }} med={dialog.med} entry={dialog.entry} timeZone={timeZone} onDone={() => { setUndo(null); refresh(); }} />
      ) : null}
      {dialog?.kind === 'reading' ? (
        <ReadingDialog open onOpenChange={(o) => { if (!o) setDialog(null); }} entry={dialog.entry} subscriptionId={subId} units={units} timeZone={timeZone} onDone={refresh} />
      ) : null}
    </AccountShell>
  );
}

/** "Delete" of a medication on the read-only screen, after a second click */
function MedDelete({ M, name, busy, onDelete }: { M: MedsText; name: string; busy: boolean; onDelete: () => void }) {
  return <ConfirmDelete text={M.dlg.delete} label={`${M.dlg.delete}: ${name}`} ask={M.dlg.confirmDelete} yes={M.dlg.confirmYes} cancel={M.dlg.cancel} busy={busy} onDelete={onDelete} testId="med-delete" />;
}

/** `onDelete` (read-only screen): an intake or a reading gets "Delete" instead of "Edit" */
function Timeline({ items, timeZone, units, lang, M, subId, onEdit, onDelete, deleting }: {
  items: MedsItemDto[]; timeZone: string; units: GlucoseUnit; lang: string; M: MedsText; subId: string; onEdit: (it: MedsItemDto) => void; onDelete?: (it: MedsItemDto) => void; deleting: boolean;
}) {
  return (
    <div className="flex flex-col gap-5" data-testid="meds-timeline">
      {groupByDay(items, timeZone).map((g) => (
        <section key={g.day} className="flex flex-col gap-2" aria-label={fmtDay(g.day, lang)} data-testid="meds-day">
          <h3 className="m-0 text-[0.75rem] font-bold uppercase tracking-[0.08em] text-muted">{fmtDay(g.day, lang)}</h3>
          <ul className={cn(card, 'm-0 list-none p-0')}>
            {g.items.map((it) => {
              const kindKey: MedsFilterKind = it.kind === 'reading' ? it.type : it.kind;
              const title = it.kind === 'intake' ? it.medication.name : M.filters[kindKey];
              const value = it.kind === 'intake' ? fmtDose(it.dose, it.unit, M.units, lang) : it.kind === 'reading' ? fmtReading(it, lang) : fmtHba1c(it.value, lang);
              const converted = it.kind === 'reading' ? glucoseConverted(it, units, lang) : null;
              const time = fmtClock(it.at, timeZone, lang);
              return (
                <li key={`${it.kind}-${it.id}`} className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-border px-4 py-3 last:border-b-0 sm:px-5" data-testid="meds-entry" data-kind={kindKey}>
                  <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: DOT[kindKey] }} />
                  <time dateTime={it.at} className="w-12 shrink-0 text-[0.85rem] font-semibold tabular-nums text-muted">{time}</time>
                  <div className="flex min-w-0 flex-[1_1_200px] flex-col">
                    <span className="text-[0.95rem] font-semibold [overflow-wrap:anywhere]">
                      {title}
                      {it.kind === 'hba1c' ? <span className="ml-2 rounded-full bg-surface2 px-2 py-0.5 text-[0.7rem] font-semibold text-muted">{M.fromJournal}</span> : null}
                    </span>
                    {it.note ? <span className="text-[0.8rem] text-muted [overflow-wrap:anywhere]" data-testid="meds-entry-note">{it.note}</span> : null}
                  </div>
                  <span className="text-[0.95rem] font-bold tabular-nums" data-testid="meds-entry-value">
                    {value}
                    {converted ? <span className="ml-2 text-[0.8rem] font-medium text-muted" data-testid="meds-entry-converted">{fill(M.glucoseOther, { value: converted })}</span> : null}
                  </span>
                  {it.kind === 'hba1c' ? (
                    <Link to={`/dashboard/journal?i=${subId}`} className="min-h-11 content-center text-[0.8rem] font-semibold text-primary hover:underline" aria-label={`${M.editInJournal}: ${title}, ${time}`}>{M.editInJournal}</Link>
                  ) : onDelete ? (
                    <ConfirmDelete text={M.dlg.delete} label={`${M.dlg.delete}: ${title} ${value}, ${time}`} ask={M.dlg.confirmDelete} yes={M.dlg.confirmYes} cancel={M.dlg.cancel}
                      busy={deleting} onDelete={() => onDelete(it)} testId="meds-entry-delete" />
                  ) : (
                    <button type="button" onClick={() => onEdit(it)} className="min-h-11 px-1 text-[0.8rem] font-semibold text-primary hover:underline" aria-label={fill(M.editAria, { what: `${title} ${value}`, time })} data-testid="meds-entry-edit">{M.edit}</button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
