import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { PageHeading } from '@/components/PageHeading';
import { cn } from '@/lib/utils';
import type { PreviewText } from './text';

/*
 * "Dziś" (Today) – 1:1 the screen of the "Moje konto v4" mock-up: person cards, the current value with its change,
 * a chart with markers (and the AAPS forecast for a loop), loop / devices / GMI / CV, time in five ranges, plus the
 * phone and night views. Example data only (the feature is not wired to Nightscout yet) – the chart maths are the
 * mock-up's own, so both draw the same curves.
 */

type Status = 'ok' | 'high' | 'low' | 'stale';
type View = 0 | 1 | 2; // desktop | phone | night

interface PersonData {
  value: number;
  arrow: string;
  base: number;
  amp: number;
  ph: number;
  isLoop: boolean;
  stale?: boolean;
  /** % of time: very low, low, in range, high, very high */
  bands: number[];
  /** per device: fill %, warning */
  gear: [number, boolean][];
  /** chart markers: position 0–1, kind (0 meal, 1 insulin, 2 activity) */
  marks: [number, 0 | 1 | 2][];
}

const PEOPLE: PersonData[] = [
  { value: 142, arrow: '↗', base: 140, amp: 42, ph: 0, isLoop: true, bands: [0.5, 2.5, 78, 15, 4], gear: [[90, true], [66, false], [40, false], [18, true]], marks: [[0.22, 0], [0.24, 1], [0.55, 2], [0.8, 0]] },
  { value: 196, arrow: '→', base: 172, amp: 34, ph: 3, isLoop: false, bands: [0, 3, 64, 25, 8], gear: [[29, false], [76, false]], marks: [[0.3, 0], [0.62, 1], [0.64, 0]] },
  { value: 168, arrow: '·', base: 150, amp: 28, ph: 5, isLoop: false, stale: true, bands: [0, 2, 73, 20, 5], gear: [[79, false], [54, false]], marks: [[0.35, 0], [0.6, 2]] },
];
const RANGES = [3, 6, 12, 24] as const;
const BAND_COLORS = ['#9B1C1C', '#E05A5A', '#16A36E', '#F2B45A', '#B4532A'];
const BAND_OK: ((v: number) => boolean)[] = [(v) => v < 1, (v) => v < 4, (v) => v > 70, (v) => v < 25, (v) => v < 5];
// marker circles in the mock-up colours; a dark letter where white would fall under 4.5:1
const MARK = [
  { bg: '#E39A2E', fg: '#14201E' },
  { bg: '#4F72B8', fg: '#FFFFFF' },
  { bg: '#3FA372', fg: '#14201E' },
];
const TONE: Record<Status, { fg: string; soft: string; hex: string }> = {
  ok: { fg: 'text-g-ok', soft: 'bg-g-ok-bg', hex: '#0B7A52' },
  high: { fg: 'text-g-high', soft: 'bg-g-high-bg', hex: '#9A5B10' },
  low: { fg: 'text-g-low', soft: 'bg-g-low-bg', hex: '#B42A2A' },
  stale: { fg: 'text-g-stale', soft: 'bg-g-stale-bg', hex: '#5F6D70' },
};

/** mg/dL → y in a 600×200 viewBox (40–300 mg/dL) */
const y = (v: number) => 200 - ((Math.max(40, Math.min(300, v)) - 40) / 260) * 200;

function statusOf(p: PersonData): Status {
  if (p.stale) return 'stale';
  if (p.value < 70) return 'low';
  if (p.value > 180) return 'high';
  return 'ok';
}

/** 72 example readings over `hours`, ending exactly at the current value */
function series(p: PersonData, hours: number): number[] {
  const n = 72;
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const t = (i / (n - 1)) * hours;
    out.push(p.base + p.amp * Math.sin((t + p.ph) / 2.2) + 14 * Math.sin((t + p.ph) * 1.7));
  }
  const d = p.value - out[n - 1]!;
  return out.map((v, i) => v + d * (i / (n - 1)) ** 2);
}

/** Catmull-Rom through every 3rd reading, as cubic Béziers */
function smooth(vals: number[], W: number, step = 3): string {
  const s = vals.filter((_, i) => i % step === 0 || i === vals.length - 1);
  const P = s.map((v, i) => [(i / (s.length - 1)) * W, y(v)] as const);
  const f = (n: number) => n.toFixed(1);
  let d = `M${f(P[0]![0])},${f(P[0]![1])}`;
  for (let i = 0; i < P.length - 1; i += 1) {
    const p0 = P[i - 1] ?? P[i]!;
    const p1 = P[i]!;
    const p2 = P[i + 1]!;
    const p3 = P[i + 2] ?? p2;
    d += ` C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])},${f(p2[1])}`;
  }
  return d;
}

function Seg<T extends string | number>({ label, items, value, onChange, format }: { label: string; items: readonly T[]; value: T; onChange: (v: T) => void; format?: (v: T) => string }) {
  return (
    <div role="group" aria-label={label} className="flex gap-0.5 rounded-[10px] bg-surface2 p-[3px]">
      {items.map((v) => (
        <button
          key={String(v)}
          type="button"
          aria-pressed={v === value}
          onClick={() => onChange(v)}
          className={cn('whitespace-nowrap rounded-lg px-3 py-1.5 text-[0.8rem] font-semibold', v === value ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted hover:text-foreground')}
        >
          {format ? format(v) : String(v)}
        </button>
      ))}
    </div>
  );
}

export function TodayScreen({ t, notice }: { t: PreviewText; notice?: ReactNode }) {
  const s = t.today;
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const [person, setPerson] = useState(0);
  const [range, setRange] = useState<(typeof RANGES)[number]>(6);
  const [view, setView] = useState<View>(0);

  const p = PEOPLE[person]!;
  const pt = s.people[person]!;
  const st = statusOf(p);
  const tone = TONE[st];
  const W = p.isLoop ? 520 : 600;
  const vals = series(p, range);
  const line = smooth(vals, W);
  const area = `${line} L${W},200 L0,200 Z`;
  const forecast = `M${W},${y(p.value).toFixed(1)} C${W + 30},${y(p.value + 6).toFixed(1)} ${W + 55},${y(p.value + 12).toFixed(1)} 600,${y(p.value + 14).toFixed(1)}`;
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const pct = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 });
  const ticks = [range, (range * 2) / 3, range / 3].map((h) => `−${num.format(h)} h`).concat(s.now, ...(p.isLoop ? [s.plus30] : []));
  const date = new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  const dateLabel = date.charAt(0).toUpperCase() + date.slice(1);
  const letter = (k: number) => s.legend[k]!.charAt(0);

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex flex-col gap-1">
        <span className="text-[0.8rem] text-muted">{dateLabel}</span>
        <PageHeading title={s.title} className="!m-0 text-[2rem] font-extrabold tracking-[-0.035em]" />
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="text-[0.75rem] text-muted">{s.viewsLabel}</span>
        <Seg label={s.viewsLabel} items={[0, 1, 2] as View[]} value={view} onChange={setView} format={(v) => s.views[v]!} />
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-5" data-testid="today">
      {header}
      {notice}
      {view === 0 ? (
        <>
          {/* person cards */}
          <div role="group" aria-label={s.peopleLabel} className="flex flex-wrap gap-3">
            {PEOPLE.map((q, i) => {
              const qt = s.people[i]!;
              const qtone = TONE[statusOf(q)];
              return (
                <button
                  key={qt.name}
                  type="button"
                  aria-pressed={i === person}
                  onClick={() => setPerson(i)}
                  data-testid={`today-person-${i}`}
                  className={cn('flex min-w-0 flex-[1_1_220px] items-center gap-3 rounded-2xl border-2 bg-surface px-4 py-3.5 text-left text-foreground', i === person ? 'border-foreground' : 'border-border')}
                >
                  <span aria-hidden="true" className={cn('grid h-[38px] w-[38px] shrink-0 place-items-center rounded-full font-bold', qtone.soft, qtone.fg)}>{qt.name.charAt(0)}</span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-[0.95rem] font-bold">{qt.name}</span>
                    <span className="text-[0.75rem] text-muted">{qt.ago}</span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-0.5">
                    <span className={cn('whitespace-nowrap text-[1.5rem] font-extrabold tracking-[-0.03em]', qtone.fg)}>{q.value} {q.arrow}</span>
                    <span className="whitespace-nowrap text-[0.7rem] text-muted">{qt.deltaShort}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-5">
            {/* current value + chart */}
            <section className="flex min-w-0 flex-[2_1_500px] flex-col gap-[18px] rounded-[18px] border border-border bg-surface p-5 sm:p-6" aria-label={pt.name}>
              {p.stale ? (
                <Link to="/dashboard/sources" data-testid="today-stale" className="flex flex-wrap justify-between gap-3 rounded-xl bg-g-low-bg px-3.5 py-3 text-[0.8rem] font-semibold text-g-low no-underline hover:text-g-low">
                  <span>{s.stale}</span>
                  <span className="whitespace-nowrap">{s.fix}</span>
                </Link>
              ) : null}
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex flex-wrap items-end gap-3.5">
                  <span data-testid="today-value" className={cn('text-[3.75rem] font-extrabold leading-[0.85] tracking-[-0.06em] sm:text-[4.75rem]', tone.fg)}>{p.value}</span>
                  <div className="flex flex-col gap-[5px] pb-0.5">
                    <span className={cn('self-start whitespace-nowrap rounded-full px-[9px] py-[3px] text-[0.75rem] font-bold', tone.fg, tone.soft)}>{s.status[st]}</span>
                    <span className="text-[1.125rem] font-bold sm:whitespace-nowrap">{p.arrow} {pt.delta}</span>
                    <span className="text-[0.8rem] text-muted sm:whitespace-nowrap">mg/dL · {pt.trend} · {pt.ago}</span>
                  </div>
                </div>
                <Seg label={s.rangeLabel} items={RANGES} value={range} onChange={setRange} format={(v) => `${v} h`} />
              </div>

              <div className="flex gap-2.5">
                <div aria-hidden="true" className="relative h-[200px] w-7 shrink-0 text-[0.75rem] text-muted">
                  <span className="absolute right-0 top-[15px] -translate-y-1/2">250</span>
                  <span className="absolute right-0 top-[92px] -translate-y-1/2">180</span>
                  <span className="absolute right-0 top-[177px] -translate-y-1/2">70</span>
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="relative h-[200px]" role="img" aria-label={s.chartAlt.replace('{h}', String(range))}>
                    <svg viewBox="0 0 600 200" preserveAspectRatio="none" className="absolute inset-0 block h-full w-full overflow-visible">
                      <defs>
                        <linearGradient id="gh-today-area" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0" stopColor="var(--chart-line)" stopOpacity=".22" />
                          <stop offset="1" stopColor="var(--chart-line)" stopOpacity="0" />
                        </linearGradient>
                      </defs>
                      <line x1="0" y1="15" x2="600" y2="15" stroke="var(--border)" strokeDasharray="3 6" vectorEffect="non-scaling-stroke" />
                      <line x1="0" y1="190" x2="600" y2="190" stroke="var(--border)" strokeDasharray="3 6" vectorEffect="non-scaling-stroke" />
                      <rect x="0" y="92" width="600" height="85" rx="8" fill="var(--chart-band)" />
                      <path d={area} fill="url(#gh-today-area)" />
                      <path data-testid="today-line" d={line} fill="none" stroke="var(--chart-line)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                      {p.isLoop ? <path d={forecast} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" strokeDasharray="2 6" strokeLinecap="round" vectorEffect="non-scaling-stroke" /> : null}
                    </svg>
                    {p.marks.map(([f, kind], i) => {
                      const v = vals[Math.round(f * (vals.length - 1))]!;
                      return (
                        <span
                          key={i}
                          title={pt.marks[i]}
                          className="absolute grid h-[22px] w-[22px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full text-[0.7rem] font-extrabold shadow-[0_0_0_2px_var(--surface)]"
                          style={{ left: `${f * (W / 600) * 100}%`, top: `calc(${y(v) / 2}% - 20px)`, background: MARK[kind]!.bg, color: MARK[kind]!.fg }}
                        >
                          {letter(kind)}
                        </span>
                      );
                    })}
                    <span
                      className="absolute -ml-[7px] -mt-[7px] h-3.5 w-3.5 rounded-full bg-[var(--chart-line)] shadow-[0_0_0_3px_var(--surface),0_2px_6px_rgba(14,107,94,0.35)]"
                      style={{ left: `${(W / 600) * 100}%`, top: `${y(p.value) / 2}%` }}
                    />
                  </div>
                  <div aria-hidden="true" data-testid="today-ticks" className="flex justify-between text-[0.7rem] text-muted">
                    {ticks.map((x) => <span key={x}>{x}</span>)}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-4 text-[0.75rem] text-muted">
                {s.legend.map((l, i) => (
                  <span key={l} className="flex items-center gap-1.5"><span aria-hidden="true" className="h-3.5 w-3.5 rounded-full" style={{ background: MARK[i]!.bg }} />{l}</span>
                ))}
                {p.isLoop ? <span className="flex items-center gap-1.5"><span aria-hidden="true" className="w-4 border-t-2 border-dotted border-[var(--chart-line)]" />{s.forecast}</span> : null}
              </div>

              <div className="flex flex-col gap-2 border-t border-border pt-3.5">
                <div className="flex flex-wrap gap-2">
                  {s.actions.map((a) => (
                    <button key={a} type="button" disabled className="h-9 whitespace-nowrap rounded-[10px] border border-border bg-surface px-3.5 text-[0.8rem] font-semibold disabled:cursor-not-allowed disabled:opacity-60">{a}</button>
                  ))}
                </div>
                <span className="text-[0.75rem] text-g-high [text-wrap:pretty]">{s.actionsNote}</span>
              </div>
            </section>

            {/* loop, devices, GMI / CV */}
            <section className="flex min-w-0 flex-[1_1_280px] flex-col gap-3" aria-label={s.gearH}>
              {pt.loop ? (
                <div className="flex flex-col gap-3.5 rounded-2xl bg-[#14201E] p-[18px] text-[#F6F4EF] dark:border dark:border-white/10" data-testid="today-loop">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#8FA09C]">{s.loopH} · {pt.loop.app}</span>
                    <span className="flex items-center gap-1.5 text-[0.75rem] text-[#7FDCB5]"><span aria-hidden="true" className="h-[7px] w-[7px] rounded-full bg-[#3FB68B]" />{pt.loop.ago}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="flex flex-col gap-0.5"><span className="text-[0.75rem] text-[#8FA09C]">{s.loop[0]}</span><span className="text-[1.25rem] font-bold">{pt.loop.iob}</span></div>
                    <div className="flex flex-col gap-0.5"><span className="text-[0.75rem] text-[#8FA09C]">{s.loop[1]}</span><span className="text-[1.25rem] font-bold">{pt.loop.cob}</span></div>
                  </div>
                  <div className="flex flex-col gap-0.5"><span className="text-[0.75rem] text-[#8FA09C]">{s.loop[2]}</span><span className="text-[0.95rem] font-semibold">{pt.loop.basal}</span></div>
                </div>
              ) : null}
              {pt.lastIns ? (
                <div className="flex flex-col gap-1 rounded-2xl border border-border bg-surface p-4">
                  <span className="text-[0.75rem] text-muted">{s.lastIns}</span>
                  <span className="text-[0.95rem] font-bold">{pt.lastIns}</span>
                </div>
              ) : null}
              <div className="flex flex-col gap-3.5 rounded-2xl border border-border bg-surface p-[18px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[0.69rem] font-bold uppercase tracking-[0.08em] text-muted">{s.gearH}</span>
                  <Link to="/dashboard/gear" className="text-[0.75rem] font-semibold">{s.details}</Link>
                </div>
                {pt.gear.map(([label, value, note], i) => {
                  const [fill, warn] = p.gear[i] ?? [0, false];
                  return (
                    <div key={label} className="flex flex-col gap-[5px]">
                      <div className="flex justify-between gap-2.5 text-[0.8rem]"><span className="text-muted">{label}</span><span className="whitespace-nowrap font-bold">{value}</span></div>
                      <div aria-hidden="true" className="h-[5px] overflow-hidden rounded-[3px] bg-surface2"><div className="h-full" style={{ width: `${fill}%`, background: warn ? '#E39A2E' : 'var(--primary)' }} /></div>
                      {note ? <span className={cn('text-[0.75rem] font-semibold', warn ? 'text-g-high' : 'text-muted')}>{note}</span> : null}
                    </div>
                  );
                })}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1 rounded-2xl border border-border bg-surface px-4 py-3.5"><span className="text-[0.75rem] text-muted">{s.gmi}</span><span className="text-[1.375rem] font-extrabold tracking-[-0.03em]">{pt.gmi}</span></div>
                <div className="flex flex-col gap-1 rounded-2xl border border-border bg-surface px-4 py-3.5"><span className="text-[0.75rem] text-muted">{s.cv}</span><span className="text-[1.375rem] font-extrabold tracking-[-0.03em]">{pt.cv}</span></div>
              </div>
            </section>
          </div>

          {/* time in ranges */}
          <section className="flex flex-col gap-4 rounded-[18px] border border-border bg-surface px-5 py-[22px] sm:px-6" aria-labelledby="today-tir-h">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h2 id="today-tir-h" className="m-0 text-[0.95rem] font-bold">{s.tirH}</h2>
              <span className="text-[0.75rem] text-muted">{s.tirP}</span>
            </div>
            <div aria-hidden="true" className="flex h-3.5 gap-0.5 overflow-hidden rounded-[7px]">
              {p.bands.map((v, i) => <div key={i} style={{ width: `${Math.max(v, 0.6)}%`, background: BAND_COLORS[i] }} />)}
            </div>
            <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-3 p-0">
              {p.bands.map((v, i) => {
                const ok = BAND_OK[i]!(v);
                return (
                  <li key={i} className="flex flex-col gap-[3px]">
                    <span className="flex items-center gap-1.5 text-[0.75rem] text-muted"><span aria-hidden="true" className="h-2 w-2 rounded-[2px]" style={{ background: BAND_COLORS[i] }} />{s.bands[i]}</span>
                    <span className="text-[1.375rem] font-extrabold tracking-[-0.03em]">{pct.format(v / 100)}</span>
                    <span className={cn('text-[0.75rem] font-semibold', ok ? 'text-g-ok' : 'text-g-high')}>{s.goal} {s.targets[i]} · {ok ? s.ok : s.off}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        </>
      ) : (
        <PhoneView t={t} night={view === 2} person={person} setPerson={setPerson} line={line} forecast={p.isLoop ? forecast : null} />
      )}
    </div>
  );
}

/** Phone (and night) view of the same screen, as in the mock-up – a fixed-size device illustration. */
function PhoneView({ t, night, person, setPerson, line, forecast }: { t: PreviewText; night: boolean; person: number; setPerson: (i: number) => void; line: string; forecast: string | null }) {
  const s = t.today;
  const p = PEOPLE[person]!;
  const pt = s.people[person]!;
  const st = statusOf(p);
  // night colours are the mock-up's, lifted where needed so that every text keeps ≥ 4.5:1 on black
  const ph = night
    ? { bg: '#000000', fg: '#E5574C', muted: '#D0463B', chipMuted: '#E0675E', num: '#FF453A', line: '#C7372D', band: 'rgba(255,69,58,.10)', card: '#120403', border: '#2A0B09', time: '3:12', batt: '64%', title: s.phone.nightTitle, desc: s.phone.nightDesc }
    : { bg: '#F6F4EF', fg: '#14201E', muted: '#5F6D70', chipMuted: '#5F6D70', num: TONE[st].hex, line: '#0E6B5E', band: '#DDEEE6', card: '#FFFFFF', border: '#E7E3DA', time: '14:32', batt: '82%', title: s.phone.dayTitle, desc: s.phone.dayDesc };
  const last = pt.gear[pt.gear.length - 1]!;
  const chips = pt.loop
    ? [{ k: `${pt.loop.app} · ${pt.loop.ago}`, v: `${pt.loop.iob} · ${pt.loop.cob}` }, { k: pt.gear[0]![0]!, v: pt.gear[0]![2]! }]
    : [{ k: pt.gear[0]![0]!, v: pt.gear[0]![1]! }, { k: s.phone.phoneWord, v: last[1]! }];
  return (
    <div className="flex flex-wrap items-center justify-center gap-10 py-2">
      <div
        data-testid={night ? 'today-phone-night' : 'today-phone-day'}
        className="flex h-[740px] w-[360px] max-w-full flex-col overflow-hidden rounded-[46px] border-[10px] border-[#0B0F0E] shadow-[0_30px_60px_-30px_rgba(20,32,30,0.45)]"
        style={{ background: ph.bg }}
      >
        <div className="flex justify-between px-[26px] pt-3.5 text-[0.8rem] font-bold" style={{ color: ph.fg }}>
          <span>{ph.time}</span>
          <span aria-hidden="true" className="-mt-1 h-[22px] w-[70px] rounded-xl bg-[#0B0F0E]" />
          <span>{ph.batt}</span>
        </div>
        <div role="group" aria-label={s.peopleLabel} className="flex gap-1.5 px-[18px] pt-[18px]">
          {s.people.map((q, i) => {
            const on = i === person;
            return (
              <button
                key={q.name}
                type="button"
                aria-pressed={on}
                onClick={() => setPerson(i)}
                className="h-[34px] min-w-0 flex-1 truncate rounded-full border px-1 text-[0.8rem] font-bold"
                style={{
                  background: on ? (night ? '#2A0B09' : '#14201E') : 'transparent',
                  color: on ? (night ? '#FF453A' : '#FFFFFF') : night ? '#D0463B' : '#4A5654',
                  borderColor: night ? '#2A0B09' : on ? '#14201E' : '#E1DCD1',
                }}
              >
                {q.name}
              </button>
            );
          })}
        </div>
        <div className="flex flex-col gap-0.5 px-6 pt-[26px]">
          <span className="text-[0.875rem] font-semibold" style={{ color: ph.muted }}>{pt.name} · {pt.ago}</span>
          <div className="flex items-end gap-2.5">
            <span className="text-[6.5rem] font-extrabold leading-[0.9] tracking-[-0.06em] min-[400px]:text-[7.5rem]" style={{ color: ph.num }}>{p.value}</span>
            <span className="pb-3 text-[2.5rem] font-bold" style={{ color: ph.num }}>{p.arrow}</span>
          </div>
          <span className="text-[1.125rem] font-bold" style={{ color: ph.fg }}>{pt.delta}</span>
          <span className="text-[0.8rem]" style={{ color: ph.muted }}>mg/dL · {s.status[st]}</span>
        </div>
        <div className="px-[18px] pt-[22px]" aria-hidden="true">
          <svg viewBox="0 0 600 200" preserveAspectRatio="none" className="block h-[130px] w-full overflow-visible">
            <rect x="0" y="92" width="600" height="85" rx="10" fill={ph.band} />
            <path d={line} fill="none" stroke={ph.line} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            {forecast ? <path d={forecast} fill="none" stroke={ph.line} strokeWidth="2.5" strokeDasharray="2 6" vectorEffect="non-scaling-stroke" /> : null}
          </svg>
        </div>
        <div className="flex flex-col gap-2 p-[18px]">
          {chips.map((c) => (
            <div key={c.k} className="flex justify-between gap-2.5 rounded-[14px] border px-3.5 py-3 text-[0.8rem]" style={{ background: ph.card, borderColor: ph.border, color: ph.fg }}>
              <span style={{ color: ph.chipMuted }}>{c.k}</span>
              <span className="text-right font-bold">{c.v}</span>
            </div>
          ))}
        </div>
        <div className="flex-1" />
        <div className="flex gap-2 px-[18px] pb-[22px]">
          {s.phone.actions.map((a) => (
            <button key={a} type="button" disabled className="h-12 flex-1 rounded-[14px] border text-[0.875rem] font-bold disabled:cursor-not-allowed" style={{ background: ph.card, borderColor: ph.border, color: ph.fg }}>{a}</button>
          ))}
        </div>
      </div>
      <div className="flex flex-[0_1_300px] flex-col gap-3">
        <h2 className="m-0 text-[1.125rem] font-bold tracking-[-0.02em]">{ph.title}</h2>
        <p className="m-0 text-[0.875rem] leading-relaxed text-muted [text-wrap:pretty]">{ph.desc}</p>
        <p className="m-0 text-[0.75rem] text-muted">{s.phone.note}</p>
      </div>
    </div>
  );
}
