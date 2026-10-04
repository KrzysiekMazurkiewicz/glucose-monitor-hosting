import { CloudCheck, CloudUpload, Info, Pencil, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ProblemDetails, ProfileBlockDto, ProfileInput, TherapyDto } from '@/api/types';
import { config } from '@/config';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useAsync } from '@/lib/async';
import { formatDateTime } from '@/lib/format';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { KIND_COLOR } from './EntryDialog';
import { useAccountMe } from './hooks';
import { fmtValue, MMOL } from './model';
import { nsText } from './nsText';
import { PersonPicker, usePerson } from './PersonPicker';
import { fill } from './text';
import { therapyText } from './therapyText';

/*
 * Terapia (therapy) – GET /v1/me/therapy and PUT /v1/me/therapy/profile: insulin per day (boluses from Nightscout and
 * the journal, basal from the profile and the loop's temp basals), the therapy profile (basal rates, carb ratios,
 * sensitivity, targets, DIA) and its editor. The orchestrator writes an edited profile to the person's Nightscout;
 * with a loop the profile belongs to AAPS / Loop and stays read-only here.
 */

const DAYS = 14;
const BASAL_COLOR = '#9DB3E3';
const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const TIMES = Array.from({ length: 48 }, (_, i) => i * 30);
const card = 'flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-surface p-5 sm:p-6';

/* ------------------------------------------------------------------ view */

function BasalChart({ blocks, label, unit, lang }: { blocks: ProfileBlockDto[]; label: string; unit: string; lang: string }) {
  const max = Math.max(0.1, ...blocks.map((b) => b.value)) * 1.15;
  const y = (v: number) => 100 - (v / max) * 100;
  const x = (min: number) => (min / 1440) * 600;
  let d = '';
  blocks.forEach((b, i) => {
    const end = blocks[i + 1]?.min ?? 1440;
    d += `${i ? 'L' : 'M'}${x(b.min).toFixed(1)},${y(b.value).toFixed(1)} L${x(end).toFixed(1)},${y(b.value).toFixed(1)} `;
  });
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 });
  return (
    <div className="flex flex-col gap-1.5">
      <svg viewBox="0 0 600 100" preserveAspectRatio="none" role="img" aria-label={label} className="block h-[110px] w-full">
        <path d={`${d} L600,100 L0,100 Z`} className="fill-[#DCEBE6] dark:fill-[#1D3B33]" />
        <path d={d} fill="none" stroke="var(--chart-line)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <div aria-hidden="true" className="flex justify-between text-[0.7rem] text-muted"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>
      <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0 text-[0.75rem]">
        {blocks.map((b) => <li key={b.min} className="rounded-full bg-surface2 px-2.5 py-0.5"><b>{hhmm(b.min)}</b> {nf.format(b.value)} {unit}</li>)}
      </ul>
    </div>
  );
}

function BlockList({ title, blocks }: { title: string; blocks: { min: number; text: string }[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <h3 className="m-0 text-[0.85rem] font-bold">{title}</h3>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[0.85rem]">
        {blocks.map((b) => <li key={b.min} className="flex justify-between gap-3 border-b border-border pb-1 last:border-b-0"><span className="tabular-nums text-muted">{hhmm(b.min)}</span><b>{b.text}</b></li>)}
      </ul>
    </div>
  );
}

/** a column per day: basal (light) under boluses (dark), the total on top */
function InsulinDays({ t, lang }: { t: TherapyDto; lang: string }) {
  const S = therapyText(lang);
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const days = t.days.slice(-DAYS);
  const max = Math.max(1, ...days.map((d) => d.bolus + (d.basal ?? 0)));
  const label = new Intl.DateTimeFormat(lang, { day: 'numeric', timeZone: 'UTC' });
  const wd = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' });
  const today = days.at(-1)?.date;
  return (
    <figure className="m-0 flex flex-col gap-2" data-testid="therapy-days">
      <figcaption className="sr-only">{fill(S.insulinAlt, { n: days.length })}</figcaption>
      <ol className="m-0 grid h-[170px] list-none items-end gap-1 p-0" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
        {days.map((d) => {
          const total = d.bolus + (d.basal ?? 0);
          const dt = new Date(`${d.date}T12:00:00Z`);
          return (
            <li key={d.date} className="flex h-full min-w-0 flex-col items-center justify-end gap-1">
              <span className="text-[0.68rem] font-bold tabular-nums">{total > 0 ? nf.format(total) : ''}</span>
              <span className="flex w-full max-w-[34px] flex-col justify-end overflow-hidden rounded-t-md" style={{ height: `${(total / max) * 120}px` }} title={`${d.date}: ${S.legendBolus} ${nf.format(d.bolus)}${d.basal !== null ? `, ${S.legendBasal} ${nf.format(d.basal)}` : ''}`}>
                <span className="block w-full" style={{ height: `${total ? (d.bolus / total) * 100 : 0}%`, background: KIND_COLOR.insulin.bg }} />
                <span className="block w-full" style={{ height: `${total && d.basal ? (d.basal / total) * 100 : 0}%`, background: BASAL_COLOR }} />
              </span>
              <span className={cn('text-[0.66rem] leading-tight text-muted', d.date === today && 'font-bold text-foreground')}>
                {d.date === today ? S.today : <>{wd.format(dt)}<br />{label.format(dt)}</>}
              </span>
            </li>
          );
        })}
      </ol>
      <div className="flex gap-4 text-[0.75rem] text-muted">
        <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-xs" style={{ background: KIND_COLOR.insulin.bg }} />{S.legendBolus}</span>
        {t.basalSource ? <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-xs" style={{ background: BASAL_COLOR }} />{S.legendBasal}</span> : null}
      </div>
    </figure>
  );
}

/* ---------------------------------------------------------------- editor */

type Row = { min: number; v: string };
type TRow = { min: number; lo: string; hi: string };
interface Draft { name: string; dia: string; basal: Row[]; ratio: Row[]; sens: Row[]; targets: TRow[] }

const parse = (s: string): number | null => {
  const v = s.trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(v) ? Number(v) : null;
};

function draftOf(t: TherapyDto, lang: string): Draft {
  const p = t.profile;
  const mmol = t.units === 'mmol';
  const nf = (n: number, d: number) => new Intl.NumberFormat(lang, { maximumFractionDigits: d, useGrouping: false }).format(n);
  const g = (v: number) => (mmol ? nf(v / MMOL, 1) : nf(Math.round(v), 0));
  const rows = (b: ProfileBlockDto[] | undefined, def: string, f: (v: number) => string) => (b?.length ? b.map((x) => ({ min: x.min, v: f(x.value) })) : [{ min: 0, v: def }]);
  const highAt = (min: number) => [...(p?.targetHigh ?? [])].reverse().find((h) => h.min <= min) ?? p?.targetHigh[0];
  return {
    name: p?.name ?? config.brand,
    dia: nf(p?.dia ?? 5, 1),
    basal: rows(p?.basal, nf(0.5, 2), (v) => nf(v, 3)),
    ratio: rows(p?.carbRatio, '10', (v) => nf(v, 1)),
    sens: rows(p?.sens, mmol ? nf(2.8, 1) : '50', g),
    targets: p?.targetLow.length
      ? p.targetLow.map((l) => ({ min: l.min, lo: g(l.value), hi: g(highAt(l.min)?.value ?? l.value) }))
      : [{ min: 0, lo: mmol ? nf(5.5, 1) : '100', hi: mmol ? nf(6.7, 1) : '120' }],
  };
}

type Errors = Record<string, string>;

function validate(d: Draft, mmol: boolean, S: ReturnType<typeof therapyText>, lang: string): { errors: Errors; body: ProfileInput | null } {
  const errors: Errors = {};
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const k = mmol ? MMOL : 1;
  const range = (key: string, s: string, lo: number, hi: number): number | null => {
    const v = parse(s);
    if (v === null) errors[key] = S.errNumber;
    else if (v < lo || v > hi) errors[key] = fill(S.errRange, { min: nf.format(lo), max: nf.format(hi) });
    else return v;
    return null;
  };
  const order = (key: string, list: { min: number }[]) => list.forEach((r, i) => { if (i && r.min <= list[i - 1]!.min) errors[`${key}.${i}.min`] = S.errOrder; });
  const dia = range('dia', d.dia, 2, 10);
  const blocks = (key: string, list: Row[], lo: number, hi: number, f = 1) => {
    order(key, list);
    return list.map((r, i) => ({ min: r.min, value: (range(`${key}.${i}`, r.v, lo, hi) ?? 0) * f }));
  };
  const basal = blocks('basal', d.basal, 0, 15);
  const carbRatio = blocks('ratio', d.ratio, 1, 150);
  const sens = blocks('sens', d.sens, 5 / k, 600 / k, k);
  order('targets', d.targets);
  const targets = d.targets.map((r, i) => {
    const low = range(`targets.${i}.lo`, r.lo, 60 / k, 270 / k);
    const high = range(`targets.${i}.hi`, r.hi, 60 / k, 270 / k);
    if (low !== null && high !== null && high < low) errors[`targets.${i}.hi`] = S.errTarget;
    return { min: r.min, low: Math.round((low ?? 0) * k), high: Math.round((high ?? 0) * k) };
  });
  if (Object.keys(errors).length) return { errors, body: null };
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return { errors, body: { name: d.name.trim() || config.brand, dia: dia!, basal, carbRatio, sens: sens.map((b) => ({ ...b, value: r1(b.value) })), targets } };
}

function TimeSelect({ value, onChange, disabled, label }: { value: number; onChange: (v: number) => void; disabled?: boolean; label: string }) {
  return (
    <Select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} className="min-h-[42px]! w-[104px] py-1.5!">
      {TIMES.map((m) => <option key={m} value={m}>{hhmm(m)}</option>)}
    </Select>
  );
}

function RowsEditor<R extends { min: number }>({
  title, rows, setRows, errors, prefix, cols, make, S, testId,
}: {
  title: string;
  rows: R[];
  setRows: (r: R[]) => void;
  errors: Errors;
  prefix: string;
  cols: { key: keyof R & string; label: string }[];
  make: (last: R, min: number) => R;
  S: ReturnType<typeof therapyText>;
  testId: string;
}) {
  const last = rows[rows.length - 1]!;
  const nextMin = Math.min(1410, last.min + 60);
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" data-testid={testId}>
      <legend className="mb-1 p-0 text-[0.9rem] font-bold">{title}</legend>
      {rows.map((r, i) => {
        const err = [errors[`${prefix}.${i}.min`], ...cols.map((c) => errors[cols.length === 1 ? `${prefix}.${i}` : `${prefix}.${i}.${c.key}`])].filter(Boolean);
        return (
          <div key={i} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <TimeSelect value={r.min} disabled={i === 0} label={`${S.from} (${i + 1})`} onChange={(min) => setRows(rows.map((x, j) => (j === i ? { ...x, min } : x)))} />
              {cols.map((c) => {
                const key = cols.length === 1 ? `${prefix}.${i}` : `${prefix}.${i}.${c.key}`;
                return (
                  <Input
                    key={c.key}
                    inputMode="decimal"
                    aria-label={`${c.label} ${hhmm(r.min)}`}
                    aria-invalid={errors[key] ? true : undefined}
                    value={String(r[c.key])}
                    onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, [c.key]: e.target.value } : x)))}
                    className="min-h-[42px]! w-[96px] py-1.5! tabular-nums"
                  />
                );
              })}
              {i > 0 ? (
                <button type="button" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={fill(S.removeRow, { time: hhmm(r.min) })} className="rounded-lg p-2 text-muted hover:bg-surface2 hover:text-foreground">
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                </button>
              ) : null}
            </div>
            {err.length ? <p className="m-0 text-[0.78rem] font-semibold text-bad" role="alert">{err[0]}</p> : null}
          </div>
        );
      })}
      {rows.length < 48 && last.min < 1410 ? (
        <button type="button" onClick={() => setRows([...rows, make(last, nextMin)])} className="flex w-fit items-center gap-1 text-[0.85rem] font-semibold text-primary hover:underline">
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />{S.add.replace(/^\+\s*/, '')}
        </button>
      ) : null}
    </fieldset>
  );
}

function ProfileEditor({ t, subscriptionId, confirmLoop, onDone, onCancel }: { t: TherapyDto; subscriptionId: string; confirmLoop: boolean; onDone: (t: TherapyDto) => void; onCancel: () => void }) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const S = therapyText(lang);
  const api = useApi();
  const { toast } = useLive();
  const uid = useId();
  const mmol = t.units === 'mmol';
  const u = mmol ? 'mmol/L' : 'mg/dL';
  const [d, setD] = useState<Draft>(() => draftOf(t, lang));
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 });
  const basalPreview = d.basal.map((r) => ({ min: r.min, value: parse(r.v) ?? 0 })).sort((a, b) => a.min - b.min);
  const basalSum = basalPreview.reduce((a, b, i) => a + (b.value * ((basalPreview[i + 1]?.min ?? 1440) - b.min)) / 60, 0);

  async function save() {
    const v = validate(d, mmol, S, lang);
    setErrors(v.errors);
    if (!v.body) return;
    setBusy(true);
    setProblem(null);
    try {
      const next = await api.updateTherapyProfile(confirmLoop ? { ...v.body, confirmLoop: true } : v.body, subscriptionId);
      toast(S.saved);
      onDone(next);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  const copy = <R extends Row>(last: R, min: number) => ({ ...last, min });
  return (
    <form
      className="flex flex-col gap-6"
      data-testid="profile-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      noValidate
    >
      <h3 className="m-0 text-[1rem] font-bold">{S.editorH}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-[0.85rem] font-semibold" htmlFor={`${uid}-name`}>
          {S.name}
          <Input id={`${uid}-name`} value={d.name} maxLength={40} onChange={(e) => setD({ ...d, name: e.target.value })} data-testid="profile-name" />
        </label>
        <label className="flex flex-col gap-1.5 text-[0.85rem] font-semibold" htmlFor={`${uid}-dia`}>
          {S.dia}
          <Input id={`${uid}-dia`} inputMode="decimal" value={d.dia} aria-invalid={errors.dia ? true : undefined} onChange={(e) => setD({ ...d, dia: e.target.value })} data-testid="profile-dia" className="max-w-[140px]" />
          {errors.dia ? <span className="text-[0.78rem] text-bad" role="alert">{errors.dia}</span> : null}
        </label>
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-3">
          <RowsEditor title={S.basalH} rows={d.basal} setRows={(basal) => setD({ ...d, basal })} errors={errors} prefix="basal" cols={[{ key: 'v', label: S.basalH }]} make={copy} S={S} testId="profile-basal" />
          <p className="m-0 text-[0.85rem] font-semibold" data-testid="profile-basal-sum">{fill(S.basalSum, { n: nf.format(basalSum) })}</p>
        </div>
        <div className="min-w-0 self-start rounded-xl bg-surface2/60 p-3">
          <BasalChart blocks={basalPreview.length ? basalPreview : [{ min: 0, value: 0 }]} label={S.basalH} unit="" lang={lang} />
        </div>
      </div>
      <div className="grid gap-6 md:grid-cols-3">
        <RowsEditor title={S.ratioH} rows={d.ratio} setRows={(ratio) => setD({ ...d, ratio })} errors={errors} prefix="ratio" cols={[{ key: 'v', label: S.ratioH }]} make={copy} S={S} testId="profile-ratio" />
        <RowsEditor title={fill(S.sensH, { u })} rows={d.sens} setRows={(sens) => setD({ ...d, sens })} errors={errors} prefix="sens" cols={[{ key: 'v', label: fill(S.sensH, { u }) }]} make={copy} S={S} testId="profile-sens" />
        <RowsEditor
          title={fill(S.targetH, { u })}
          rows={d.targets}
          setRows={(targets) => setD({ ...d, targets })}
          errors={errors}
          prefix="targets"
          cols={[{ key: 'lo', label: S.low }, { key: 'hi', label: S.high }]}
          make={(last: TRow, min) => ({ ...last, min })}
          S={S}
          testId="profile-targets"
        />
      </div>
      <p className="m-0 flex items-start gap-2 rounded-lg bg-g-high-bg px-3 py-2 text-[0.85rem] text-g-high"><ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />{S.note}</p>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      <div className="flex flex-wrap justify-end gap-3">
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>{S.cancel}</Button>
        <Button type="submit" disabled={busy} data-testid="profile-save">{S.save}</Button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ page */

function SyncState({ t, lang }: { t: TherapyDto; lang: string }) {
  const S = therapyText(lang);
  const e = t.profileEdit;
  if (e?.state === 'pending') {
    return (
      <span className={cn('flex items-center gap-1.5 text-[0.8rem] font-semibold', e.error ? 'text-g-high' : 'text-muted')} data-testid="profile-sync" title={e.error ?? undefined}>
        <CloudUpload aria-hidden="true" className="h-4 w-4" />{e.error ? S.pendingError : S.pending}
      </span>
    );
  }
  if (e?.state === 'synced' && e.syncedAt) {
    return <span className="flex items-center gap-1.5 text-[0.8rem] font-semibold text-g-ok" data-testid="profile-sync"><CloudCheck aria-hidden="true" className="h-4 w-4" />{fill(S.synced, { time: formatDateTime(e.syncedAt, lang) })}</span>;
  }
  return t.profileAt ? <span className="text-[0.8rem] text-muted">{fill(S.checked, { time: formatDateTime(t.profileAt, lang) })}</span> : null;
}

export function TherapyPage() {
  const { t: tr, i18n } = useTranslation();
  const lang = i18n.language;
  const S = therapyText(lang);
  const T = nsText(lang).therapy;
  const api = useApi();
  const me = useAccountMe();
  const person = usePerson(me.data);
  const subId = person.picked?.sub.id;
  const th = useAsync<TherapyDto | null>((signal) => (subId ? api.getTherapy({ subscriptionId: subId, days: DAYS }, { signal }) : Promise.resolve(null)), [api, subId]);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [ack, setAck] = useState(false);
  // with a loop the editor opens after a conscious confirmation
  const startEdit = () => {
    if (t?.profileEditable) setEditing(true);
    else {
      setAck(false);
      setConfirm(true);
    }
  };
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const U = T.perHour.split('/')[0];

  const heading = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex flex-col gap-1">
        <span className="text-[0.8rem] text-muted">{tl(tr, 'an_g_health')}{person.name ? ` · ${person.name}` : ''}</span>
        <PageHeading title={S.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
        <p className="m-0 max-w-[60ch] text-[0.9rem] text-muted">{S.intro}</p>
      </div>
      <PersonPicker label={S.person} {...person} />
    </div>
  );

  let body: React.ReactNode;
  const t = th.data;
  if ((me.status === 'loading' && !me.data) || (th.status === 'loading' && !t)) {
    body = <div aria-busy="true" className="grid gap-3"><Skeleton className="h-48 w-full" /><Skeleton className="h-64 w-full" /></div>;
  } else if (me.status === 'error' && !me.data) {
    body = <ProblemAlert problem={me.error} onRetry={me.reload} />;
  } else if (th.status === 'error' && !t) {
    body = <ProblemAlert problem={th.error} onRetry={th.reload} />;
  } else if (!t || !subId) {
    body = null;
  } else {
    const avg = t.avg;
    const tile = 'flex flex-col gap-0.5 rounded-xl bg-surface2/70 p-3';
    const glu = (v: number) => fmtValue(v, t.units, lang);
    const gluUnit = t.units === 'mmol' ? 'mmol/L' : 'mg/dL';
    const loopApp = t.loop?.app ?? 'AAPS';
    body = (
      <>
        <section className={card} aria-labelledby="th-insulin-h" data-testid="therapy">
          <h2 id="th-insulin-h" className="m-0 text-[1.05rem] font-bold">{S.insulinH}</h2>
          {!t.readTherapy ? (
            <p className="m-0 flex items-start gap-2 text-[0.875rem] text-muted" data-testid="therapy-off"><Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />{T.off}</p>
          ) : avg ? (
            <>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className={tile}><span className="text-[0.75rem] text-muted">{T.tdd}</span><span className="text-[1.35rem] font-extrabold" data-testid="therapy-tdd">{avg.tdd !== null ? `${nf.format(avg.tdd)} ${U}` : '—'}</span></div>
                <div className={tile}><span className="text-[0.75rem] text-muted">{T.basal}</span><span className="text-[1.35rem] font-extrabold">{avg.basal !== null ? `${nf.format(avg.basal)} ${U}` : '—'}</span>{avg.basal !== null && avg.tdd ? <span className="text-[0.7rem] text-muted">{fill(T.basalShare, { p: `${Math.round((avg.basal / avg.tdd) * 100)}%` })}</span> : null}</div>
                <div className={tile}><span className="text-[0.75rem] text-muted">{T.bolus}</span><span className="text-[1.35rem] font-extrabold" data-testid="therapy-bolus">{nf.format(avg.bolus)} {U}</span></div>
                <div className={tile}><span className="text-[0.75rem] text-muted">{T.carbs}</span><span className="text-[1.35rem] font-extrabold">{avg.carbs} g</span></div>
              </div>
              <p className="m-0 -mt-2 text-[0.75rem] text-muted">{fill(T.perDay, { n: DAYS })}{avg.basal === null ? ` · ${T.basalNone}` : ''}</p>
              <InsulinDays t={t} lang={lang} />
            </>
          ) : null}
        </section>

        {t.loop ? (
          <div className="flex flex-wrap gap-x-8 gap-y-2 rounded-xl bg-[#14201E] px-4 py-3 text-[#F6F4EF] dark:border dark:border-white/10" data-testid="therapy-loop">
            <span className="w-full text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#A9B3B1]">{fill(T.loopNow, { app: t.loop.app })}</span>
            <span className="flex flex-col"><span className="text-[0.75rem] text-[#A9B3B1]">{T.iob}</span><b>{t.loop.iob !== null ? `${nf.format(t.loop.iob)} ${U}` : '—'}</b></span>
            <span className="flex flex-col"><span className="text-[0.75rem] text-[#A9B3B1]">{T.cob}</span><b>{t.loop.cob !== null ? `${t.loop.cob} g` : '—'}</b></span>
            <span className="flex flex-col"><span className="text-[0.75rem] text-[#A9B3B1]">{T.temp}</span><b>{t.loop.basalRate !== null && t.loop.basalMinutesLeft ? `${nf.format(t.loop.basalRate)} ${T.perHour} · ${t.loop.basalMinutesLeft} min` : T.tempOff}</b></span>
          </div>
        ) : null}

        <section className={card} aria-labelledby="th-profile-h" data-testid="therapy-profile">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <h2 id="th-profile-h" className="m-0 text-[1.05rem] font-bold">{S.profileH}{t.profile ? <span className="font-medium text-muted"> · {t.profile.name}</span> : null}</h2>
              <SyncState t={t} lang={lang} />
            </div>
            {!editing && t.readTherapy && t.profile ? (
              <Button onClick={startEdit} data-testid="profile-edit"><Pencil aria-hidden="true" className="h-4 w-4" />{S.edit}</Button>
            ) : null}
          </div>
          {editing ? (
            <ProfileEditor
              t={t}
              subscriptionId={subId}
              confirmLoop={!t.profileEditable}
              onCancel={() => setEditing(false)}
              onDone={(next) => {
                th.setData(next);
                setEditing(false);
              }}
            />
          ) : (
            <>
              {!t.profileEditable ? (
                <p className="m-0 flex items-start gap-2 rounded-lg bg-surface2 px-3 py-2 text-[0.85rem]" data-testid="profile-loop"><ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-muted" />{fill(S.loopOwns, { app: loopApp })}</p>
              ) : null}
              {t.profile ? (
                <>
                  <div className="flex flex-col gap-2">
                    <h3 className="m-0 text-[0.9rem] font-bold">{T.basalH}</h3>
                    <BasalChart blocks={t.profile.basal} label={T.basalAlt} unit={T.perHour} lang={lang} />
                  </div>
                  <div className="grid gap-5 sm:grid-cols-3">
                    <BlockList title={`${T.ratioH} (${T.ratioUnit})`} blocks={t.profile.carbRatio.map((b) => ({ min: b.min, text: nf.format(b.value) }))} />
                    <BlockList title={`${T.sensH} (${fill(T.sensUnit, { u: gluUnit })})`} blocks={t.profile.sens.map((b) => ({ min: b.min, text: glu(b.value) }))} />
                    <BlockList
                      title={`${T.targetH} (${gluUnit})`}
                      blocks={t.profile.targetLow.map((b) => {
                        const hi = [...t.profile!.targetHigh].reverse().find((h) => h.min <= b.min) ?? t.profile!.targetHigh[0];
                        return { min: b.min, text: hi ? `${glu(b.value)}–${glu(hi.value)}` : glu(b.value) };
                      })}
                    />
                  </div>
                  {t.profile.dia ? <p className="m-0 text-[0.85rem] text-muted">{fill(T.dia, { h: nf.format(t.profile.dia) })}</p> : null}
                </>
              ) : (
                <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-border p-5" data-testid="therapy-none">
                  <p className="m-0 text-[0.9rem]">{S.emptyEditable}</p>
                  <Button onClick={startEdit} data-testid="profile-fill"><Plus aria-hidden="true" className="h-4 w-4" />{S.fill}</Button>
                </div>
              )}
            </>
          )}
        </section>
        {confirm ? (
          <Dialog open onOpenChange={setConfirm}>
            <DialogContent title={S.confirmTitle} data-testid="profile-loop-confirm">
              <p className="m-0">{fill(S.confirmP1, { app: loopApp })}</p>
              <p className="m-0 text-muted">{S.confirmP2}</p>
              <label className="flex items-start gap-2.5 rounded-xl border-2 border-border p-3">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-1 h-4 w-4 accent-(--primary)" data-testid="profile-loop-ack" />
                <span className="font-semibold">{S.confirmCheck}</span>
              </label>
              <div className="flex flex-wrap justify-end gap-3">
                <DialogClose asChild><Button variant="secondary">{S.cancel}</Button></DialogClose>
                <Button
                  disabled={!ack}
                  data-testid="profile-loop-yes"
                  onClick={() => {
                    setConfirm(false);
                    setEditing(true);
                  }}
                >
                  {S.confirmYes}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        ) : null}
      </>
    );
  }

  return (
    <AccountShell current="therapy" me={me.data}>
      <div className="flex flex-col gap-5">
        {heading}
        {body}
      </div>
    </AccountShell>
  );
}
