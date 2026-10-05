import { Pencil, Play, Plus, Power, ShieldCheck, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ModeDto, ModeInput, ModeKind, ModesDto, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { MedicalNotice } from '@/components/MedicalNotice';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { useAccountMe, useNow } from './hooks';
import { DURATIONS, OPEN_END, defaultDuration, effectiveOf, fmtGlucose, fmtStamp, fmtUntil, highOptions, lowOptions, nameProblem, nameTaken, presetValues, sameName, snoozeOptions } from './modesModel';
import { modesText, type ModesText } from './modesText';
import { PersonPicker, usePerson } from './PersonPicker';
import { fill } from './text';

/*
 * Opieka › Tryby – GET/POST /v1/me/modes, PUT/DELETE /v1/me/modes/:id, POST /v1/me/modes/:id/activate, POST /v1/me/modes/deactivate.
 * A mode lays the thresholds of the "Low glucose" and "High glucose" alarms (and their snooze) over the person's own settings for a chosen
 * time. The server enforces the bounds and the rules (the low threshold only rises, "very low" and "no data" are never touched, the mode ends
 * on time on the server clock). This screen explains the effect before it is switched on and follows what the server says.
 */

const card = 'flex min-w-0 flex-col rounded-xl border border-border bg-surface';
const note = 'm-0 rounded-lg border border-warn bg-warn-bg px-3 py-2 text-[0.8rem]';
const hint = 'm-0 text-[0.8rem] text-muted';
const chip = 'rounded-full bg-surface2 px-2 py-0.5 text-[0.7rem] font-semibold text-muted';

type Units = ModesDto['units'];

export function ModesPage() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const M = modesText(lang);
  const api = useApi();
  const { toast } = useLive();
  const me = useAccountMe();
  const { rows, picked, pick } = usePerson(me.data);
  const sub = picked?.sub.id ?? null;
  const data = useAsync<ModesDto | null>((signal) => (sub ? api.getModes(sub, { signal }) : Promise.resolve(null)), [api, sub]);
  // never show (or act on) the previous person's modes while the next person loads
  const d = data.data && data.data.subscriptionId === sub ? data.data : null;
  const [editor, setEditor] = useState<{ id: string | null; init: ModeInput } | null>(null);
  const [activating, setActivating] = useState<ModeDto | null>(null);
  const [deleting, setDeleting] = useState<ModeDto | null>(null);
  const now = useNow(15_000);

  // The end of a mode passes: ask the server again (it ends the mode on its own clock, this screen only follows). At most once a minute.
  const asked = useRef('');
  const endMs = d?.active ? Date.parse(d.active.endsAt) : null;
  const activeId = d?.active?.id ?? null;
  const { reload } = data;
  useEffect(() => {
    if (activeId === null || endMs === null || now < endMs) return;
    const key = `${activeId}:${Math.floor(now / 60_000)}`;
    if (asked.current === key) return;
    asked.current = key;
    reload();
  }, [activeId, endMs, now, reload]);

  const loadingMe = me.status === 'loading' && !me.data;
  const loadingData = !!sub && !d && data.status !== 'error';
  const saved = (dto: ModesDto, text: string) => {
    data.setData(dto);
    toast(text);
  };

  return (
    <AccountShell current="modes" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="modes">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-[0.8rem] text-muted">{M.kicker}</span>
            <PageHeading title={M.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
            <p className="m-0 max-w-[720px] text-[0.9rem] leading-relaxed text-muted">{M.lead}</p>
          </div>
          <PersonPicker label={M.person} rows={rows} picked={picked} pick={pick} />
        </div>
        <MedicalNotice />

        <section className={cn(card, 'gap-2 p-5')} aria-labelledby="md-safe" data-testid="modes-safety">
          <h2 id="md-safe" className="m-0 flex items-center gap-2 text-[1rem] font-bold"><ShieldCheck aria-hidden="true" className="h-4 w-4 text-primary" />{M.safetyH}</h2>
          <ul className="m-0 grid list-disc gap-1 pl-5 text-[0.88rem] text-muted">{M.safety.map((x) => <li key={x}>{x}</li>)}</ul>
        </section>

        {me.status === 'error' && !me.data ? <ProblemAlert problem={me.error} onRetry={me.reload} /> : null}
        {sub && data.status === 'error' && !d ? <ProblemAlert problem={data.error} onRetry={data.reload} /> : null}
        {loadingMe || loadingData ? (
          <div aria-busy="true" className="flex flex-col gap-4" data-testid="modes-loading">
            <p role="status" className="m-0 text-muted">{M.loading}</p>
            <Skeleton className="h-40 w-full rounded-xl" />
            <Skeleton className="h-48 w-full rounded-xl" />
          </div>
        ) : null}
        {!loadingMe && me.data && !sub ? (
          <section className={cn(card, 'gap-2 p-6')} data-testid="modes-empty"><h2 className="m-0 text-[1.05rem] font-bold">{M.emptyH}</h2><p className="m-0 text-muted">{M.emptyP}</p></section>
        ) : null}

        {d ? (
          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
            <div className="flex min-w-0 flex-col gap-5">
              {d.active ? <ActiveCard d={d} M={M} lang={lang} now={now} onChanged={(dto) => saved(dto, M.deactivated)} /> : null}
              <MyModes d={d} M={M} lang={lang} onEdit={(m) => setEditor({ id: m.id, init: m })} onActivate={setActivating} onDelete={setDeleting} />
              <History d={d} M={M} lang={lang} />
            </div>
            <div className="flex min-w-0 flex-col gap-5">
              <AddCard d={d} M={M} onNew={(init) => setEditor({ id: null, init })} />
            </div>
          </div>
        ) : null}
      </div>

      {d && editor ? <ModeFormDialog d={d} M={M} lang={lang} editor={editor} onClose={() => setEditor(null)} onSaved={(dto) => { setEditor(null); saved(dto, M.saved); }} /> : null}
      {d && activating ? <ActivateDialog d={d} M={M} lang={lang} mode={activating} onClose={() => setActivating(null)} onDone={(dto) => { setActivating(null); saved(dto, fill(M.activated, { name: activating.name })); }} /> : null}
      {d && deleting ? <DeleteDialog d={d} M={M} mode={deleting} onClose={() => setDeleting(null)} onDone={(dto) => { setDeleting(null); saved(dto, M.deleted); }} /> : null}
    </AccountShell>
  );
}

/* ------------------------------------------------------------------ the mode in force */

function ActiveCard({ d, M, lang, now, onChanged }: { d: ModesDto; M: ModesText; lang: string; now: number; onChanged: (dto: ModesDto) => void }) {
  const api = useApi();
  const a = d.active!;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const g = (v: number) => fmtGlucose(v, d.units, lang);
  const low = a.effective.low === d.base.low.threshold ? fill(M.effLowSame, { v: g(a.effective.low) }) : fill(M.effLow, { v: g(a.effective.low), base: g(d.base.low.threshold) });
  const high = a.effective.high === d.base.high.threshold ? fill(M.effHighSame, { v: g(a.effective.high) }) : fill(M.effHigh, { v: g(a.effective.high), base: g(d.base.high.threshold) });
  async function off() {
    setBusy(true);
    setProblem(null);
    try {
      onChanged(await api.deactivateMode(d.subscriptionId));
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={cn(card, 'gap-3 border-primary p-5 sm:p-6')} aria-labelledby="md-active" data-testid="mode-active">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="text-[0.72rem] font-bold uppercase tracking-[0.08em] text-primary">{M.activeH}</span>
          <h2 id="md-active" className="m-0 break-words text-[1.3rem] font-bold">{a.name}</h2>
          <p className="m-0 text-[0.9rem] text-muted" data-testid="mode-active-until">{M.kinds[a.kind]} · {fill(M.activeUntil, { time: fmtUntil(a.endsAt, d.timeZone, now, lang) })}</p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void off()} disabled={busy} data-testid="mode-deactivate"><Power aria-hidden="true" className="h-4 w-4" />{busy ? M.deactivating : M.deactivate}</Button>
      </div>
      <ul className="m-0 grid list-none gap-1 p-0 text-[0.9rem]" data-testid="mode-active-effective">
        <li>{low}</li>
        <li>{high}</li>
        <li>{fill(M.effSnooze, { n: a.effective.snoozeMin })}</li>
        <li className="text-muted">{M.effUrgent}</li>
      </ul>
      {a.openEnded ? <p className={hint}>{M.activeOpen}</p> : null}
      {a.effective.high > d.base.high.threshold ? <p role="note" className={note} data-testid="mode-active-warn">{fill(M.highLater, { base: g(d.base.high.threshold) })}</p> : null}
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </section>
  );
}

/* ------------------------------------------------------------------ the person's modes */

function summaryOf(m: ModeInput, units: Units, lang: string, M: ModesText): string {
  const parts = [
    ...(m.lowThreshold !== null ? [fill(M.valLow, { v: fmtGlucose(m.lowThreshold, units, lang) })] : []),
    ...(m.highThreshold !== null ? [fill(M.valHigh, { v: fmtGlucose(m.highThreshold, units, lang) })] : []),
    ...(m.snoozeMin !== null ? [fill(M.valSnooze, { n: m.snoozeMin })] : []),
  ];
  return parts.length ? parts.join(' · ') : M.valNone;
}

function MyModes({ d, M, lang, onEdit, onActivate, onDelete }: { d: ModesDto; M: ModesText; lang: string; onEdit: (m: ModeDto) => void; onActivate: (m: ModeDto) => void; onDelete: (m: ModeDto) => void }) {
  return (
    <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="md-list" data-testid="modes-list">
      <h2 id="md-list" className="m-0 mb-1 text-[1.1rem] font-bold">{M.listH}</h2>
      {d.modes.length ? (
        <ul className="m-0 grid list-none p-0">
          {d.modes.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-3.5 last:border-0 last:pb-0" data-testid={`mode-row-${m.name}`}>
              <div className="min-w-0 flex-[1_1_13rem]">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="break-words text-[1rem]">{m.name}</b>
                  <span className={chip}>{M.kinds[m.kind]}</span>
                  {d.active?.modeId === m.id ? <span className="rounded-full bg-primary-soft px-2 py-0.5 text-[0.7rem] font-bold text-primary" data-testid="mode-running">{M.running}</span> : null}
                </div>
                <p className="m-0 mt-0.5 text-[0.85rem] text-muted">{summaryOf(m, d.units, lang, M)}</p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" onClick={() => onActivate(m)} aria-label={fill(M.activateLabel, { name: m.name })} data-testid="mode-activate"><Play aria-hidden="true" className="h-4 w-4" />{M.activate}</Button>
                <Button size="sm" variant="secondary" onClick={() => onEdit(m)} aria-label={fill(M.editLabel, { name: m.name })} data-testid="mode-edit"><Pencil aria-hidden="true" className="h-4 w-4" />{M.edit}</Button>
                <Button size="sm" variant="secondary" onClick={() => onDelete(m)} aria-label={fill(M.removeLabel, { name: m.name })} data-testid="mode-delete"><Trash2 aria-hidden="true" className="h-4 w-4" /><span className="sr-only sm:not-sr-only">{M.remove}</span></Button>
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="m-0 text-[0.9rem] text-muted" data-testid="modes-list-empty">{M.listEmpty}</p>}
    </section>
  );
}

function AddCard({ d, M, onNew }: { d: ModesDto; M: ModesText; onNew: (init: ModeInput) => void }) {
  const full = d.modes.length >= d.bounds.maxModes;
  return (
    <section className={cn(card, 'gap-3 p-5 sm:p-6')} aria-labelledby="md-add" data-testid="modes-add">
      <div>
        <h2 id="md-add" className="m-0 text-[1.1rem] font-bold">{M.addH}</h2>
        <p className="m-0 mt-0.5 text-[0.85rem] text-muted">{M.addLead}</p>
      </div>
      <ul className="m-0 grid list-none gap-2 p-0">
        {d.presets.map((p) => {
          const text = M.presets[p.key]!;
          const used = d.modes.some((m) => sameName(m.name, text.name));
          return (
            <li key={p.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border p-3">
              <div className="min-w-0 flex-[1_1_11rem]">
                <b className="block text-[0.95rem]">{text.name}</b>
                <span className="text-[0.8rem] text-muted">{text.desc}</span>
              </div>
              <Button size="sm" variant="secondary" disabled={used || full} onClick={() => onNew(presetValues(p, text.name))} data-testid={`mode-preset-${p.key}`}>
                {used ? M.presetAdded : <><Plus aria-hidden="true" className="h-4 w-4" />{M.presetAdd}</>}
                <span className="sr-only">: {text.name}</span>
              </Button>
            </li>
          );
        })}
      </ul>
      <Button variant="secondary" size="sm" disabled={full} onClick={() => onNew({ name: '', kind: 'day', lowThreshold: null, highThreshold: null, snoozeMin: null })} data-testid="mode-add-custom"><Plus aria-hidden="true" className="h-4 w-4" />{M.custom}</Button>
      {full ? <p className={hint} data-testid="modes-limit">{fill(M.limit, { n: d.bounds.maxModes })}</p> : null}
    </section>
  );
}

/* ------------------------------------------------------------------ history */

function History({ d, M, lang }: { d: ModesDto; M: ModesText; lang: string }) {
  return (
    <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="md-hist" data-testid="modes-history">
      <h2 id="md-hist" className="m-0 mb-1 text-[1.1rem] font-bold">{M.historyH}</h2>
      {d.history.length ? (
        <ul className="m-0 grid list-none p-0">
          {d.history.map((h) => (
            <li key={h.id} className="flex flex-col gap-0.5 border-b border-border py-2.5 text-[0.88rem] last:border-0 last:pb-0" data-testid="mode-history-item">
              <span><b className="break-words">{h.name}</b> <span className="text-muted">· {M.kinds[h.kind]}</span></span>
              <span className="text-muted">{fill(M.historyLine, { from: fmtStamp(h.startedAt, d.timeZone, lang), to: fmtStamp(h.endedAt, d.timeZone, lang) })} · {M.reasons[h.endedReason]}</span>
            </li>
          ))}
        </ul>
      ) : <p className="m-0 text-[0.9rem] text-muted" data-testid="modes-history-empty">{M.historyEmpty}</p>}
    </section>
  );
}

/* ------------------------------------------------------------------ create / edit */

const KIND_ORDER: ModeKind[] = ['day', 'illness', 'activity'];

function ModeFormDialog({ d, M, lang, editor, onClose, onSaved }: { d: ModesDto; M: ModesText; lang: string; editor: { id: string | null; init: ModeInput }; onClose: () => void; onSaved: (dto: ModesDto) => void }) {
  const api = useApi();
  const uid = useId();
  const [name, setName] = useState(editor.init.name);
  const [kind, setKind] = useState<ModeKind>(editor.init.kind);
  const [low, setLow] = useState(editor.init.lowThreshold === null ? '' : String(editor.init.lowThreshold));
  const [high, setHigh] = useState(editor.init.highThreshold === null ? '' : String(editor.init.highThreshold));
  const [snooze, setSnooze] = useState(editor.init.snoozeMin === null ? '' : String(editor.init.snoozeMin));
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const g = (v: number) => fmtGlucose(v, d.units, lang);
  const num = (s: string) => (s === '' ? null : Number(s));
  const lowN = num(low);
  const highN = num(high);
  const problemOfName = nameProblem(name, d.bounds.nameMax);
  const taken = nameTaken(d.modes, name, editor.id ?? undefined);
  const nameError = problemOfName ? fill(M.nameErr[problemOfName], { max: d.bounds.nameMax }) : taken ? M.nameTaken : null;
  const range = (b: { min: number; max: number }, f: (v: number) => string) => `${f(b.min)}–${f(b.max)}`;

  const lowNote = d.base.low.enabled === false ? M.lowOff
    : lowN === null ? null
      : lowN > d.base.low.threshold ? fill(M.lowRaised, { v: g(lowN), base: g(d.base.low.threshold) })
        : lowN < d.base.low.threshold ? fill(M.lowBelow, { base: g(d.base.low.threshold) }) : null;
  const highNote = d.base.high.enabled === false ? M.highOff
    : highN === null ? null
      : highN > d.base.high.threshold ? fill(M.highLater, { base: g(d.base.high.threshold) })
        : highN < d.base.high.threshold ? fill(M.highEarlier, { v: g(highN), base: g(d.base.high.threshold) }) : null;
  const highWarn = d.base.high.enabled !== false && highN !== null && highN > d.base.high.threshold;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (nameError) return;
    setBusy(true);
    setProblem(null);
    const body: ModeInput = { name: name.trim(), kind, lowThreshold: lowN, highThreshold: highN, snoozeMin: num(snooze) };
    try {
      onSaved(editor.id ? await api.updateMode(editor.id, body, d.subscriptionId) : await api.createMode(body, d.subscriptionId));
    } catch (err) {
      setProblem(toProblem(err));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={editor.id ? M.formEditH : M.formNewH} description={M.formLead} data-testid="mode-form">
        <form onSubmit={(e) => void submit(e)} noValidate className="grid gap-4">
          <div className="grid gap-1">
            <label htmlFor={`${uid}-name`} className="text-[0.85rem] font-semibold">{M.name}</label>
            <Input id={`${uid}-name`} value={name} maxLength={d.bounds.nameMax} onChange={(e) => setName(e.target.value)} disabled={busy} aria-invalid={touched && !!nameError} aria-describedby={`${uid}-name-h ${uid}-name-e`} data-testid="mode-name" autoComplete="off" />
            <p id={`${uid}-name-h`} className={hint}>{fill(M.nameHint, { max: d.bounds.nameMax })}</p>
            <p id={`${uid}-name-e`} role="alert" className="m-0 text-[0.8rem] font-semibold text-bad" data-testid="mode-name-error">{touched && nameError ? nameError : ''}</p>
          </div>
          <div className="grid gap-1">
            <label htmlFor={`${uid}-kind`} className="text-[0.85rem] font-semibold">{M.kind}</label>
            <Select id={`${uid}-kind`} value={kind} onChange={(e) => setKind(e.target.value as ModeKind)} disabled={busy} data-testid="mode-kind">
              {KIND_ORDER.map((k) => <option key={k} value={k}>{M.kinds[k]}</option>)}
            </Select>
          </div>
          <div className="grid gap-1">
            <label htmlFor={`${uid}-low`} className="text-[0.85rem] font-semibold">{M.low}</label>
            <Select id={`${uid}-low`} value={low} onChange={(e) => setLow(e.target.value)} disabled={busy} aria-describedby={`${uid}-low-h`} data-testid="mode-low">
              <option value="">{M.noChange}</option>
              {lowOptions(d.bounds, editor.init.lowThreshold).map((n) => <option key={n} value={n}>{g(n)}</option>)}
            </Select>
            <p id={`${uid}-low-h`} className={hint} data-testid="mode-low-hint">{fill(M.lowHint, { base: g(d.base.low.threshold) })}</p>
            {lowNote ? <p className={hint} data-testid="mode-low-note">{lowNote}</p> : null}
          </div>
          <div className="grid gap-1">
            <label htmlFor={`${uid}-high`} className="text-[0.85rem] font-semibold">{M.high}</label>
            <Select id={`${uid}-high`} value={high} onChange={(e) => setHigh(e.target.value)} disabled={busy} aria-describedby={`${uid}-high-h`} data-testid="mode-high">
              <option value="">{M.noChange}</option>
              {highOptions(d.bounds, editor.init.highThreshold).map((n) => <option key={n} value={n}>{g(n)}</option>)}
            </Select>
            <p id={`${uid}-high-h`} className={hint} data-testid="mode-high-hint">{fill(M.highHint, { base: g(d.base.high.threshold) })}</p>
            {highNote ? <p role={highWarn ? 'note' : undefined} className={highWarn ? note : hint} data-testid="mode-high-note">{highNote}</p> : null}
          </div>
          <div className="grid gap-1">
            <label htmlFor={`${uid}-snooze`} className="text-[0.85rem] font-semibold">{M.snooze}</label>
            <Select id={`${uid}-snooze`} value={snooze} onChange={(e) => setSnooze(e.target.value)} disabled={busy} aria-describedby={`${uid}-snooze-h`} data-testid="mode-snooze">
              <option value="">{fill(M.snoozeDefault, { n: d.bounds.defaultSnoozeMin })}</option>
              {snoozeOptions(d.bounds, editor.init.snoozeMin).map((n) => <option key={n} value={n}>{fill(M.snoozeOption, { n })}</option>)}
            </Select>
            <p id={`${uid}-snooze-h`} className={hint}>{M.snoozeHint}</p>
          </div>
          <p className={hint} data-testid="mode-bounds">{fill(M.bounds, { low: range(d.bounds.low, g), high: range(d.bounds.high, g), snooze: `${d.bounds.snoozeMin.min}–${d.bounds.snoozeMin.max} min` })}</p>
          {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={busy}>{M.cancel}</Button>
            <Button type="submit" disabled={busy} data-testid="mode-form-save">{busy ? M.saving : M.save}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ switch on */

function ActivateDialog({ d, M, lang, mode, onClose, onDone }: { d: ModesDto; M: ModesText; lang: string; mode: ModeDto; onClose: () => void; onDone: (dto: ModesDto) => void }) {
  const api = useApi();
  const uid = useId();
  const now = useNow(15_000);
  const [dur, setDur] = useState<string>(String(defaultDuration(mode.kind)));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const g = (v: number) => fmtGlucose(v, d.units, lang);
  const eff = effectiveOf(d.base, d.bounds, mode);
  const endMs = now + (dur === OPEN_END ? d.bounds.maxDurationMin : Number(dur)) * 60_000;
  const later = d.base.high.enabled !== false && eff.high > d.base.high.threshold;
  const lowText = eff.low === d.base.low.threshold ? fill(M.effLowSame, { v: g(eff.low) }) : fill(M.effLow, { v: g(eff.low), base: g(d.base.low.threshold) });
  const highText = eff.high === d.base.high.threshold ? fill(M.effHighSame, { v: g(eff.high) }) : fill(M.effHigh, { v: g(eff.high), base: g(d.base.high.threshold) });
  const sameActive = d.active?.modeId === mode.id;
  const replaced = d.active && !sameActive ? d.active : null;

  async function go() {
    setBusy(true);
    setProblem(null);
    try {
      onDone(await api.activateMode(mode.id, dur === OPEN_END ? {} : { durationMin: Number(dur) }, d.subscriptionId));
    } catch (err) {
      setProblem(toProblem(err));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={fill(M.actTitle, { name: mode.name })} description={M.actLead} data-testid="mode-activate-dialog">
        <div className="grid gap-4">
          <div className="grid gap-1">
            <label htmlFor={`${uid}-dur`} className="text-[0.85rem] font-semibold">{M.actDuration}</label>
            <Select id={`${uid}-dur`} value={dur} onChange={(e) => setDur(e.target.value)} disabled={busy} data-testid="mode-duration">
              {DURATIONS.map((m) => <option key={m} value={m}>{M.durations[String(m)]}</option>)}
              <option value={OPEN_END}>{M.actOpen}</option>
            </Select>
          </div>
          <p className="m-0 text-[0.9rem] font-semibold" data-testid="mode-activate-end">{fill(M.actEnds, { time: fmtUntil(new Date(endMs).toISOString(), d.timeZone, now, lang), tz: d.timeZone })}</p>
          <p className="m-0 text-[0.88rem] text-muted" data-testid="mode-activate-effect">{fill(M.actEffect, { low: lowText, high: highText, n: eff.snoozeMin })}</p>
          {later ? <p role="note" className={note} data-testid="mode-activate-warn">{fill(M.highLater, { base: g(d.base.high.threshold) })}</p> : null}
          {replaced ? <p className={hint} data-testid="mode-activate-replace">{fill(M.actReplace, { name: replaced.name })}</p> : null}
          {sameActive ? <p className={hint} data-testid="mode-activate-same">{M.actSame}</p> : null}
          {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={busy}>{M.cancel}</Button>
            <Button onClick={() => void go()} disabled={busy} data-testid="mode-activate-go">{busy ? M.activating : M.actGo}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ delete */

function DeleteDialog({ d, M, mode, onClose, onDone }: { d: ModesDto; M: ModesText; mode: ModeDto; onClose: () => void; onDone: (dto: ModesDto) => void }) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  async function go() {
    setBusy(true);
    setProblem(null);
    try {
      onDone(await api.deleteMode(mode.id, d.subscriptionId));
    } catch (err) {
      setProblem(toProblem(err));
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={fill(M.delTitle, { name: mode.name })} description={d.active?.modeId === mode.id ? M.delActive : M.delText} data-testid="mode-delete-dialog">
        <div className="grid gap-3">
          {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={busy}>{M.cancel}</Button>
            <Button variant="danger" onClick={() => void go()} disabled={busy} data-testid="mode-delete-go">{busy ? M.deleting : M.delGo}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
