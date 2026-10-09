import { CheckCircle2, Clock3, Download, Printer, Trash2, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { InsightDto, ProblemDetails, ReportDto, VisitQuestionDto, VisitQuestionsDto } from '@/api/types';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { UpgradePrompt } from '@/features/entitlements/UpgradePrompt';
import { useAsync } from '@/lib/async';
import { formatDate } from '@/lib/format';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { useAccountMe } from './hooks';
import { journalText, type JournalText } from './journalText';
import { fmtValue, yOf } from './model';
import { PersonPicker, useEntriesPerson } from './PersonPicker';
import { therapyText } from './therapyText';
import { fill, liveText } from './text';

/*
 * Raporty (reports) – the "Moje konto v4" reports on real data (GET /v1/me/reports): sensor activity, time in range
 * and hypos against the previous period, GMI with the lab HbA1c, the AGP profile, daily profiles, rule-based
 * insights, therapy totals from the journal, CSV / print export and the visit preparation with questions.
 * A person whose plan lacks Reports gets the upgrade prompt and keeps the visit questions under it (GET /v1/me/visit-questions, without the
 * report), read-only: any of them can be deleted (owner's decision 9.10.2026).
 */

const PERIODS = [14, 30, 90] as const;
type Period = (typeof PERIODS)[number];
const BAND_COLORS = ['#9B1C1C', '#E05A5A', '#16A36E', '#F2B45A', '#B4532A'];

function Seg<T extends string | number>({ label, items, value, onChange, format }: { label: string; items: readonly T[]; value: T; onChange: (v: T) => void; format: (v: T) => string }) {
  return (
    <div role="group" aria-label={label} className="no-print flex gap-0.5 rounded-[10px] bg-surface2 p-[3px]">
      {items.map((v) => (
        <button key={String(v)} type="button" aria-pressed={v === value} onClick={() => onChange(v)} className={cn('whitespace-nowrap rounded-lg px-3 py-1.5 text-[0.8rem] font-semibold', v === value ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted hover:text-foreground')}>
          {format(v)}
        </button>
      ))}
    </div>
  );
}

export function ReportsPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const T = journalText(lang);
  const r = T.reports;
  const api = useApi();
  const me = useAccountMe();
  const person = useEntriesPerson(me.data, 'reports');
  const subId = person.picked?.sub.id;
  // the report only for a person whose plan has it (known once the plans are): without it the server says 403
  const full = !!subId && !person.pending && !person.readOnly;
  const [days, setDays] = useState<Period>(14);
  const report = useAsync<ReportDto | null>((signal) => (full ? api.getReport({ subscriptionId: subId, days }, { signal }) : Promise.resolve(null)), [api, subId, days, full]);
  // a report kept from the previous person while the new one loads is no report: not shown, not printed under this person's name (AUD-168)
  const rep = report.data && report.data.subscriptionId === subId ? report.data : null;

  if (person.readOnly) return <UpgradePrompt navKey="reports"><KeptQuestions person={person} T={T} /></UpgradePrompt>;

  const heading = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex flex-col gap-1">
        <span className="text-[0.8rem] text-muted">{tl(t, 'an_g_monitoring')}{person.name ? ` · ${person.name}` : ''}</span>
        <PageHeading title={r.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
      </div>
      <div className="no-print flex flex-wrap items-center gap-2.5">
        <PersonPicker label={T.person} {...person} />
        <Seg label={r.period} items={PERIODS} value={days} onChange={setDays} format={(v) => fill(r.days, { n: v })} />
      </div>
    </div>
  );

  let body: React.ReactNode;
  if ((me.status === 'loading' && !me.data) || (subId && person.pending) || (report.status === 'loading' && !rep)) {
    body = <div aria-busy="true" className="grid gap-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-64 w-full" /></div>;
  } else if (me.status === 'error' && !me.data) {
    body = <ProblemAlert problem={me.error} onRetry={me.reload} />;
  } else if (report.status === 'error' && !rep) {
    body = <ProblemAlert problem={report.error} onRetry={report.reload} />;
  } else if (!rep || rep.stats.readings === 0) {
    body = <p className="m-0 rounded-xl border border-dashed border-border bg-surface p-6 text-muted" data-testid="reports-empty">{r.noData}</p>;
  } else {
    body = <Report rep={rep} lang={lang} T={T} name={person.name} onQuestions={(questions) => report.setData({ ...rep, questions })} />;
  }

  return (
    <AccountShell current="reports" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="reports">
        {heading}
        {body}
      </div>
    </AccountShell>
  );
}

function Report({ rep, lang, T, name, onQuestions }: { rep: ReportDto; lang: string; T: JournalText; name: string; onQuestions: (q: VisitQuestionDto[]) => void }) {
  const r = T.reports;
  const s = rep.stats;
  const p = rep.previous;
  const pct = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 });
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const glu = (v: number) => `${fmtValue(v, rep.units, lang)} ${rep.units === 'mmol' ? 'mmol/L' : 'mg/dL'}`;
  const tir = s.bands[2] ?? 0;
  const dTir = p ? Math.round(tir - (p.bands[2] ?? 0)) : null;
  const dHypo = p ? s.hypos.count - p.hypos.count : null;
  const signed = (d: number) => (d > 0 ? `+${d}` : d < 0 ? `−${Math.abs(d)}` : '0');
  const tile = 'flex flex-col gap-1 rounded-2xl border border-border bg-surface p-4';
  return (
    <>
      <p className="print-only m-0 text-[0.85rem] text-muted">{fill(r.printedAt, { date: formatDate(rep.to, lang), name, n: rep.days })}</p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3" data-testid="reports-tiles">
        <div className={tile}>
          <span className="text-[0.75rem] text-muted">{r.sensor}</span>
          <span className="text-[1.65rem] font-extrabold tracking-[-0.03em]">{pct.format(s.activePct / 100)}</span>
          <span className={cn('text-[0.75rem] font-semibold', s.activePct >= 70 ? 'text-g-ok' : 'text-g-high')}>{s.activePct >= 70 ? r.sensorOk : r.sensorLow}</span>
        </div>
        <div className={tile}>
          <span className="text-[0.75rem] text-muted">{r.tir}</span>
          <span className="text-[1.65rem] font-extrabold tracking-[-0.03em]" data-testid="reports-tir">{pct.format(tir / 100)}</span>
          <span className={cn('text-[0.75rem] font-semibold', dTir === null ? 'text-muted' : dTir >= 0 ? 'text-g-ok' : 'text-g-high')}>{dTir === null ? r.noPrev : fill(r.vsPrev, { d: signed(dTir), n: rep.days })}</span>
        </div>
        <div className={tile}>
          <span className="text-[0.75rem] text-muted">{r.gmi}</span>
          <span className="text-[1.65rem] font-extrabold tracking-[-0.03em]">{s.gmi != null ? `${num.format(s.gmi)}%` : '—'} / {rep.hba1c ? `${num.format(rep.hba1c.value)}%` : '—'}</span>
          {rep.hba1c ? <span className="text-[0.75rem] text-muted">{fill(r.hba1cAt, { date: formatDate(rep.hba1c.at, lang) })}</span> : <Link to="/dashboard/journal" className="no-print text-[0.75rem] font-semibold">{r.addHba1c}</Link>}
        </div>
        <div className={tile}>
          <span className="text-[0.75rem] text-muted">{r.hypos}</span>
          <span className="text-[1.65rem] font-extrabold tracking-[-0.03em]" data-testid="reports-hypos">{s.hypos.count}</span>
          <span className={cn('text-[0.75rem] font-semibold', dHypo === null ? 'text-muted' : dHypo <= 0 ? 'text-g-ok' : 'text-g-high')}>
            {dHypo !== null ? fill(r.hyposVs, { d: signed(dHypo) }) : s.hypos.night ? fill(r.hyposNight, { n: s.hypos.night }) : r.hyposHint}
          </span>
        </div>
      </div>

      <section className="flex flex-col gap-4 rounded-xl border border-border bg-surface px-5 py-5 sm:px-6" aria-labelledby="rep-bands-h">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 id="rep-bands-h" className="m-0 text-[1rem] font-bold">{r.bandsH}</h2>
          {rep.dataSince ? <span className="text-[0.75rem] text-muted">{fill(r.since, { date: formatDate(rep.dataSince, lang) })}</span> : null}
        </div>
        <div aria-hidden="true" className="flex h-3.5 gap-0.5 overflow-hidden rounded-[7px]">
          {s.bands.map((v, i) => <div key={i} style={{ width: `${Math.max(v, 0.6)}%`, background: BAND_COLORS[i] }} />)}
        </div>
        <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-3 p-0">
          {s.bands.map((v, i) => (
            <li key={i} className="flex flex-col gap-0.5">
              <span className="flex items-center gap-1.5 text-[0.75rem] text-muted"><span aria-hidden="true" className="h-2 w-2 rounded-[2px]" style={{ background: BAND_COLORS[i] }} />{bandLabels(rep.units, lang)[i]}</span>
              <span className="text-[1.2rem] font-extrabold">{pct.format(v / 100)}</span>
            </li>
          ))}
        </ul>
        <dl className="m-0 grid grid-cols-3 gap-3 border-t border-border pt-3">
          <div><dt className="text-[0.75rem] text-muted">{r.mean}</dt><dd className="m-0 text-[1rem] font-bold">{s.mean != null ? glu(s.mean) : '—'}</dd></div>
          <div><dt className="text-[0.75rem] text-muted">{r.sd}</dt><dd className="m-0 text-[1rem] font-bold">{s.sd != null ? glu(s.sd) : '—'}</dd></div>
          <div><dt className="text-[0.75rem] text-muted">{r.cv}</dt><dd className={cn('m-0 text-[1rem] font-bold', s.cv != null && s.cv > 36 && 'text-g-high')}>{s.cv != null ? `${num.format(s.cv)}%` : '—'}</dd></div>
        </dl>
      </section>

      <Agp rep={rep} lang={lang} T={T} />
      <Daily rep={rep} lang={lang} T={T} />

      <div className="flex flex-wrap gap-4">
        <Insights rep={rep} T={T} glu={glu} />
        <section className="flex flex-[1_1_260px] flex-col gap-3 rounded-xl border border-border bg-surface p-[22px]" aria-labelledby="rep-therapy-h" data-testid="reports-therapy">
          <h2 id="rep-therapy-h" className="m-0 text-[0.95rem] font-bold">{r.therapyH}</h2>
          <dl className="m-0 grid grid-cols-2 gap-3">
            <div><dt className="text-[0.75rem] text-muted">{r.insulin}</dt><dd className="m-0 text-[1.35rem] font-extrabold">{num.format(rep.therapy.insulinPerDay)} {T.journal.units.replace('{u} ', '')}</dd></div>
            <div><dt className="text-[0.75rem] text-muted">{r.carbs}</dt><dd className="m-0 text-[1.35rem] font-extrabold">{num.format(rep.therapy.carbsPerDay)} g</dd></div>
            <div><dt className="text-[0.75rem] text-muted">{r.activity}</dt><dd className="m-0 text-[1.35rem] font-extrabold">{fill(T.journal.minutes, { m: rep.therapy.activityMinutesPerDay })}</dd></div>
            <div><dt className="text-[0.75rem] text-muted">{r.mealRise}</dt><dd className="m-0 text-[1.35rem] font-extrabold">{rep.therapy.avgMealRise != null ? `+${glu(rep.therapy.avgMealRise)}` : '—'}</dd></div>
          </dl>
          <p className="m-0 text-[0.75rem] text-muted">{rep.therapy.tddPerDay != null && rep.therapy.basalPerDay != null ? fill(r.therapyNoteBasal, { tdd: num.format(rep.therapy.tddPerDay), basal: num.format(rep.therapy.basalPerDay) }) : r.therapyNote}</p>
          <p className="no-print m-0 text-[0.8rem]" data-testid="reports-therapy-link">
            {therapyText(lang).reportsLink}{' '}
            <Link to={`/dashboard/therapy?i=${rep.subscriptionId}`} className="font-semibold">{therapyText(lang).reportsLinkCta}</Link>
          </p>
        </section>
      </div>

      <Export rep={rep} T={T} />
      <Visit rep={rep} T={T} glu={glu} onQuestions={onQuestions} />
    </>
  );
}

function bandLabels(units: 'mg/dl' | 'mmol', lang: string): string[] {
  const v = (x: number) => fmtValue(x, units, lang);
  const pl = lang.startsWith('pl');
  const de = lang.startsWith('de');
  const w = pl ? ['Bardzo nisko', 'Nisko', 'W zakresie', 'Wysoko', 'Bardzo wysoko'] : de ? ['Sehr niedrig', 'Niedrig', 'Im Zielbereich', 'Hoch', 'Sehr hoch'] : ['Very low', 'Low', 'In range', 'High', 'Very high'];
  return [`${w[0]} <${v(54)}`, `${w[1]} ${v(54)}–${v(69)}`, `${w[2]} ${v(70)}–${v(180)}`, `${w[3]} ${v(181)}–${v(250)}`, `${w[4]} >${v(250)}`];
}

const sx = (slot: number) => ((slot + 0.5) / 48) * 600;

/** AGP: 5–95% and 25–75% bands with the median; a slot without data breaks the bands */
function Agp({ rep, lang, T }: { rep: ReportDto; lang: string; T: JournalText }) {
  const r = T.reports;
  const segs: number[][] = [];
  let cur: number[] = [];
  rep.agp.forEach((s, i) => {
    if (s) cur.push(i);
    else if (cur.length) {
      segs.push(cur);
      cur = [];
    }
  });
  if (cur.length) segs.push(cur);
  const band = (lo: number, hi: number) =>
    segs.map((seg) => {
      const top = seg.map((i, k) => `${k ? 'L' : 'M'}${sx(i).toFixed(1)},${yOf(rep.agp[i]![hi]!).toFixed(1)}`).join(' ');
      const bottom = [...seg].reverse().map((i) => `L${sx(i).toFixed(1)},${yOf(rep.agp[i]![lo]!).toFixed(1)}`).join(' ');
      return `${top} ${bottom} Z`;
    }).join(' ');
  const median = segs.map((seg) => seg.map((i, k) => `${k ? 'L' : 'M'}${sx(i).toFixed(1)},${yOf(rep.agp[i]![2]!).toFixed(1)}`).join(' ')).join(' ');
  const v = (x: number) => fmtValue(x, rep.units, lang);
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 sm:p-6" aria-labelledby="rep-agp-h" data-testid="reports-agp">
      <div className="flex flex-wrap justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="rep-agp-h" className="m-0 text-[1.05rem] font-bold">{r.agpH}</h2>
          <span className="text-[0.8rem] text-muted">{fill(r.agpP, { n: rep.days })}</span>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-[0.75rem] text-muted">
          <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-[3px] w-3.5 bg-(--chart-line)" />{r.median}</span>
          <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-3.5 rounded-xs bg-[#9CCBB8] dark:bg-[#2F6F5C]" />{r.iqr}</span>
          <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-3.5 rounded-xs bg-[#DCEBE6] dark:bg-[#1D3B33]" />{r.p95}</span>
        </div>
      </div>
      <div className="flex gap-2.5">
        <div aria-hidden="true" className="relative h-[220px] w-8 shrink-0 text-[0.7rem] text-muted">
          {[250, 180, 70].map((x) => <span key={x} className="absolute right-0 -translate-y-1/2" style={{ top: `${(yOf(x) / 200) * 100}%` }}>{v(x)}</span>)}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <svg viewBox="0 0 600 200" preserveAspectRatio="none" role="img" aria-label={r.agpAlt} className="block h-[220px] w-full">
            <rect x="0" y={yOf(180)} width="600" height={yOf(70) - yOf(180)} className="fill-[#F3F8F5] dark:fill-[#15241F]" />
            <path d={band(0, 4)} className="fill-[#DCEBE6] dark:fill-[#1D3B33]" />
            <path d={band(1, 3)} className="fill-[#9CCBB8] dark:fill-[#2F6F5C]" />
            <path d={median} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            <line x1="0" y1={yOf(180)} x2="600" y2={yOf(180)} stroke="#BFDCCF" strokeDasharray="4 5" vectorEffect="non-scaling-stroke" />
            <line x1="0" y1={yOf(70)} x2="600" y2={yOf(70)} stroke="#F1C3C3" strokeDasharray="4 5" vectorEffect="non-scaling-stroke" />
          </svg>
          <div aria-hidden="true" className="flex justify-between text-[0.7rem] text-muted"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>
        </div>
      </div>
    </section>
  );
}

const y40 = (v: number) => 40 - ((Math.max(40, Math.min(300, v)) - 40) / 260) * 40;

function Daily({ rep, lang, T }: { rep: ReportDto; lang: string; T: JournalText }) {
  const r = T.reports;
  const label = new Intl.DateTimeFormat(lang, { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
  return (
    <section className="flex flex-col gap-3.5 rounded-xl border border-border bg-surface p-5 sm:p-6" aria-labelledby="rep-daily-h" data-testid="reports-daily">
      <div className="flex flex-col gap-1">
        <h2 id="rep-daily-h" className="m-0 text-[1.05rem] font-bold">{r.dailyH}</h2>
        <span className="text-[0.8rem] text-muted">{fill(r.dailyP, { n: rep.daily.length })}</span>
      </div>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2.5 p-0">
        {rep.daily.map((d) => {
          const pts = d.hourly.map((v, h) => (v === null ? null : [(h + 0.5) * (100 / 24), y40(v)] as const));
          let path = '';
          let pen = false;
          for (const pt of pts) {
            if (!pt) {
              pen = false;
              continue;
            }
            path += `${pen ? 'L' : 'M'}${pt[0].toFixed(1)},${pt[1].toFixed(1)} `;
            pen = true;
          }
          return (
            <li key={d.date} className="flex flex-col gap-1 rounded-[10px] bg-surface2/70 p-2" data-testid="reports-day">
              <span className="flex justify-between gap-1 text-[0.7rem] font-semibold text-muted">
                <span>{label.format(new Date(`${d.date}T12:00:00Z`))}</span>
                <span className={cn(d.tir === null ? '' : d.tir >= 70 ? 'text-g-ok' : 'text-g-high')}>{d.tir === null ? r.noReadings : `${d.tir}%`}</span>
              </span>
              <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true" className="block h-10 w-full">
                <rect x="0" y={y40(180)} width="100" height={y40(70) - y40(180)} className="fill-[#DDEEE6] dark:fill-[#1D3B33]" />
                {path ? <path d={path} fill="none" stroke="var(--chart-line)" strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" /> : null}
              </svg>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function insightText(i: InsightDto, T: JournalText, glu: (v: number) => string): string {
  const r = T.reports;
  const p = { ...i.params };
  if (i.code === 'low_time' || i.code === 'high_time') p.value = glu(Number(p.value));
  if (i.code === 'meal_rise') {
    p.part = r.partsLower[p.part as keyof typeof r.partsLower] ?? String(p.part);
    p.rise = glu(Number(p.rise));
  }
  return fill(r.insight[i.code], p as Record<string, string | number>);
}

function Insights({ rep, T, glu }: { rep: ReportDto; T: JournalText; glu: (v: number) => string }) {
  const r = T.reports;
  return (
    <section className="flex flex-[2_1_380px] flex-col gap-3 rounded-xl border border-border bg-surface p-[22px]" aria-labelledby="rep-ins-h" data-testid="reports-insights">
      <div className="flex flex-col gap-1">
        <h2 id="rep-ins-h" className="m-0 text-[0.95rem] font-bold">{r.insightsH}</h2>
        <span className="text-[0.75rem] text-muted">{r.insightsP}</span>
      </div>
      {rep.insights.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {rep.insights.map((i) => (
            <li key={i.code} className={cn('flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-[0.875rem]', i.tone === 'good' ? 'bg-g-ok-bg' : i.tone === 'warn' ? 'bg-g-high-bg' : 'bg-surface2')} data-insight={i.code}>
              {i.tone === 'good' ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-g-ok" /> : <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-g-high" />}
              <span>{insightText(i, T, glu)}</span>
            </li>
          ))}
        </ul>
      ) : <p className="m-0 text-[0.85rem] text-muted">{r.insightsNone}</p>}
    </section>
  );
}

function Export({ rep, T }: { rep: ReportDto; T: JournalText }) {
  const r = T.reports;
  const api = useApi();
  const { toast } = useLive();
  const { i18n } = useTranslation();
  const L = liveText(i18n.language);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  async function csv() {
    setProblem(null);
    try {
      const text = await api.exportReportCsv({ subscriptionId: rep.subscriptionId, days: rep.days });
      const url = URL.createObjectURL(new Blob([text.startsWith('\ufeff') ? text : `\ufeff${text}`], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `glucarehub-${rep.subdomain ?? 'raport'}-${rep.days}d.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(r.csvDone);
    } catch (e) {
      setProblem(toProblem(e));
    }
  }
  const soon = 'flex h-10 cursor-not-allowed items-center gap-1.5 rounded-[11px] border border-border bg-surface px-3.5 text-[0.85rem] font-semibold text-g-soon';
  return (
    <section className="no-print flex flex-col gap-3 rounded-xl border border-border bg-surface p-[22px]" aria-labelledby="rep-exp-h" data-testid="reports-export">
      <h2 id="rep-exp-h" className="m-0 text-[0.95rem] font-bold">{r.exportH}</h2>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => window.print()} className="flex h-10 items-center gap-1.5 rounded-[11px] bg-primary px-4 text-[0.875rem] font-bold text-primary-foreground hover:bg-primary-hover" data-testid="reports-print">
          <Printer aria-hidden="true" className="h-4 w-4" />{r.print}
        </button>
        <button type="button" onClick={() => void csv()} className="flex h-10 items-center gap-1.5 rounded-[11px] border border-border bg-surface px-3.5 text-[0.875rem] font-semibold hover:bg-surface2" data-testid="reports-csv">
          <Download aria-hidden="true" className="h-4 w-4" />{r.csv}
        </button>
        {[r.email, r.link, r.tidepool].map((x) => (
          <button key={x} type="button" disabled title={L.soonHint} className={soon}><Clock3 aria-hidden="true" className="h-3.5 w-3.5" />{x} ({L.soon})</button>
        ))}
      </div>
    </section>
  );
}

function Visit({ rep, T, glu, onQuestions }: { rep: ReportDto; T: JournalText; glu: (v: number) => string; onQuestions: (q: VisitQuestionDto[]) => void }) {
  const r = T.reports;
  const api = useApi();
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const changed = rep.insights.filter((i) => ['tir_change', 'hypo_change', 'hypo_night', 'breakfast_high', 'meal_rise'].includes(i.code));
  async function run(fn: () => Promise<VisitQuestionDto[]>) {
    setBusy(true);
    setProblem(null);
    try {
      onQuestions(await fn());
    } catch (e) {
      setProblem(toProblem(e));
    }
    setBusy(false);
  }
  const add = () =>
    run(async () => {
      const q = await api.addVisitQuestion(text, rep.subscriptionId);
      setText('');
      setAdding(false);
      return [...rep.questions, q];
    });
  return (
    <section className="flex flex-wrap gap-7 rounded-xl bg-[#14201E] p-6 text-[#F6F4EF] dark:border dark:border-white/10" aria-labelledby="rep-visit-h" data-testid="reports-visit">
      <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-2.5">
        <span className="text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#A9B3B1]">{r.visitKicker}</span>
        <h2 id="rep-visit-h" className="m-0 text-[1.05rem] font-bold">{fill(r.changedH, { n: rep.days })}</h2>
        {changed.length ? (
          <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-[0.875rem] leading-relaxed text-[#D5DCDA]">
            {changed.map((i) => <li key={i.code}>{insightText(i, T, glu)}</li>)}
          </ul>
        ) : <p className="m-0 text-[0.875rem] text-[#C9D1CF]">{r.changedNone}</p>}
      </div>
      <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-2.5">
        <span className="text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#A9B3B1]">{r.questionsH}</span>
        {problem ? <div className="text-foreground"><ProblemAlert problem={problem} className="mb-0!" /></div> : null}
        {rep.questions.length ? (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="visit-questions">
            {rep.questions.map((q) => (
              <li key={q.id} className="flex items-start gap-2.5 rounded-[10px] bg-white/6 px-3 py-2.5 text-[0.875rem] leading-normal">
                <input
                  type="checkbox"
                  checked={q.done}
                  disabled={busy}
                  aria-label={`${r.questionDone}: ${q.text}`}
                  onChange={(e) => void run(async () => { const u = await api.setVisitQuestionDone(q.id, e.target.checked); return rep.questions.map((x) => (x.id === q.id ? u : x)); })}
                  className="mt-1 h-4 w-4 shrink-0 accent-[#7FDCB5]"
                />
                <span className={cn('flex-1', q.done && 'text-[#A9B3B1] line-through')}>{q.text}</span>
                <button type="button" disabled={busy} aria-label={`${r.questionDelete}: ${q.text}`} onClick={() => void run(async () => { await api.deleteVisitQuestion(q.id); return rep.questions.filter((x) => x.id !== q.id); })} className="no-print grid h-6 w-6 shrink-0 place-items-center rounded text-[#A9B3B1] hover:bg-white/10 hover:text-white">
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="m-0 text-[0.875rem] text-[#C9D1CF]">{r.questionsNone}</p>}
        {adding ? (
          <form className="no-print flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void add(); }}>
            <label className="sr-only" htmlFor="visit-q">{r.questionsH}</label>
            <input id="visit-q" value={text} maxLength={200} ref={(el) => el?.focus()} placeholder={r.questionPh} onChange={(e) => setText(e.target.value)} className="h-10 min-w-0 flex-1 rounded-[10px] border border-white/20 bg-white/6 px-3 text-[0.875rem] text-white placeholder:text-[#A9B3B1]" data-testid="visit-q-input" />
            <button type="submit" disabled={busy || !text.trim()} className="h-10 rounded-[10px] bg-[#7FDCB5] px-4 text-[0.875rem] font-bold text-[#14201E] disabled:opacity-60" data-testid="visit-q-add">{r.questionAdd}</button>
          </form>
        ) : (
          <button type="button" onClick={() => setAdding(true)} className="no-print self-start text-[0.8rem] font-semibold text-[#7FDCB5] hover:underline" data-testid="visit-q-new">{r.addQuestion}</button>
        )}
      </div>
    </section>
  );
}

/**
 * The visit questions of a person whose plan lacks Reports, under the upgrade prompt (owner's decision 9.10.2026): read-only from
 * GET /v1/me/visit-questions (not the report), any of them can be deleted; adding and ticking need the plan. The picker reaches the other people.
 */
function KeptQuestions({ person, T }: { person: ReturnType<typeof useEntriesPerson>; T: JournalText }) {
  const r = T.reports;
  const { t } = useTranslation();
  const api = useApi();
  const subId = person.picked?.sub.id;
  const list = useAsync<VisitQuestionsDto | null>((signal) => (subId ? api.listVisitQuestions(subId, { signal }) : Promise.resolve(null)), [api, subId]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  // questions kept from the previous person while the new one loads are no answer (AUD-168)
  const items = list.data && list.data.subscriptionId === subId ? list.data.items : [];
  const failed = list.status === 'error' && !list.data;
  async function remove(q: VisitQuestionDto) {
    setBusy(true);
    setProblem(null);
    try {
      await api.deleteVisitQuestion(q.id);
      list.reload();
    } catch (e) {
      setProblem(toProblem(e));
    }
    setBusy(false);
  }
  if (person.rows.length < 2 && !items.length && !failed && !problem) return null;
  return (
    <section className="mt-6 flex max-w-xl flex-col gap-3" aria-label={r.questionsH} data-testid="visit-questions-kept">
      <PersonPicker label={T.person} {...person} />
      {items.length ? (
        <>
          <h2 className="m-0 text-[1.05rem] font-bold">{r.questionsH}</h2>
          <p className="m-0 text-[0.9rem] text-muted">{t('gate_ro_questions')}</p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="visit-questions">
            {items.map((q) => (
              <li key={q.id} className="flex items-start gap-2.5 rounded-[10px] border border-border bg-surface px-3 py-2.5 text-[0.875rem] leading-normal">
                <span className={cn('flex-1', q.done && 'text-muted line-through')}>{q.text}</span>
                <button type="button" disabled={busy} aria-label={`${r.questionDelete}: ${q.text}`} onClick={() => void remove(q)} className="grid h-6 w-6 shrink-0 place-items-center rounded text-muted hover:bg-surface2 hover:text-foreground">
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {failed ? <ProblemAlert problem={list.error} onRetry={list.reload} className="mb-0!" /> : null}
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </section>
  );
}
