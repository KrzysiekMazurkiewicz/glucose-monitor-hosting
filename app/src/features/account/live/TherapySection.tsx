import { Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useApi } from '@/api/context';
import type { ProfileBlockDto, TherapyDto } from '@/api/types';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { useAsync } from '@/lib/async';
import { formatDateTime } from '@/lib/format';
import { fmtValue } from './model';
import { nsText } from './nsText';
import { fill } from './text';

/*
 * Therapy read from Nightscout and the loop (GET /v1/me/therapy): average daily dose (TDD = boluses + basal from the
 * profile and the loop's temp basals), the basal profile over the day, carb ratios, sensitivity, targets, DIA and
 * the loop right now. Read-only.
 */

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

function BasalChart({ blocks, label, unit, lang }: { blocks: ProfileBlockDto[]; label: string; unit: string; lang: string }) {
  const max = Math.max(0.1, ...blocks.map((b) => b.value)) * 1.15;
  const y = (v: number) => 100 - (v / max) * 100;
  const x = (min: number) => (min / 1440) * 600;
  let d = '';
  blocks.forEach((b, i) => {
    const end = blocks[i + 1]?.min ?? 1440;
    d += `${i ? 'L' : 'M'}${x(b.min).toFixed(1)},${y(b.value).toFixed(1)} L${x(end).toFixed(1)},${y(b.value).toFixed(1)} `;
  });
  const area = `${d} L600,100 L0,100 Z`;
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 });
  return (
    <div className="flex flex-col gap-1.5">
      <svg viewBox="0 0 600 100" preserveAspectRatio="none" role="img" aria-label={label} className="block h-[110px] w-full">
        <path d={area} className="fill-[#DCEBE6] dark:fill-[#1D3B33]" />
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
      <h4 className="m-0 text-[0.8rem] font-bold">{title}</h4>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[0.8rem]">
        {blocks.map((b) => <li key={b.min} className="flex justify-between gap-3 border-b border-border pb-1 last:border-b-0"><span className="text-muted tabular-nums">{hhmm(b.min)}</span><b>{b.text}</b></li>)}
      </ul>
    </div>
  );
}

export function TherapySection({ subscriptionId, days }: { subscriptionId: string; days: number }) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const T = nsText(lang).therapy;
  const api = useApi();
  const th = useAsync<TherapyDto>((signal) => api.getTherapy({ subscriptionId, days: Math.min(days, 30) }, { signal }), [api, subscriptionId, days]);
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const card = 'flex flex-col gap-4 rounded-[18px] border border-border bg-surface p-5 sm:p-6';

  if (th.status === 'error' && !th.data) return <ProblemAlert problem={th.error} onRetry={th.reload} />;
  if (!th.data) return <Skeleton className="h-40 w-full" />;
  const t = th.data;
  const glu = (v: number) => fmtValue(v, t.units, lang);
  const gluUnit = t.units === 'mmol' ? 'mmol/L' : 'mg/dL';
  const header = (
    <div className="flex flex-wrap items-baseline justify-between gap-3">
      <h2 id="rep-therapy-ns-h" className="m-0 text-[1.05rem] font-bold">{T.title}</h2>
      {t.profile ? <span className="text-[0.75rem] text-muted">{fill(T.profile, { name: t.profile.name })}{t.profileAt ? ` · ${fill(T.updated, { time: formatDateTime(t.profileAt, lang) })}` : ''}</span> : null}
    </div>
  );
  if (!t.readTherapy) {
    return (
      <section className={card} aria-labelledby="rep-therapy-ns-h" data-testid="therapy-off">
        {header}
        <p className="m-0 flex items-start gap-2 text-[0.875rem] text-muted"><Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />{T.off} <Link to="/dashboard/people" className="no-print font-semibold">{T.settings}</Link></p>
      </section>
    );
  }
  const avg = t.avg;
  const tdd = avg?.tdd ?? null;
  const tile = 'flex flex-col gap-0.5 rounded-xl bg-surface2/70 p-3';
  return (
    <section className={card} aria-labelledby="rep-therapy-ns-h" data-testid="therapy">
      {header}
      {avg ? (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className={tile}><span className="text-[0.75rem] text-muted">{T.tdd}</span><span className="text-[1.35rem] font-extrabold" data-testid="therapy-tdd">{tdd !== null ? `${nf.format(tdd)} ${T.perHour.split('/')[0]}` : '—'}</span></div>
          <div className={tile}><span className="text-[0.75rem] text-muted">{T.basal}</span><span className="text-[1.35rem] font-extrabold">{avg.basal !== null ? `${nf.format(avg.basal)} ${T.perHour.split('/')[0]}` : '—'}</span>{avg.basal !== null && tdd ? <span className="text-[0.7rem] text-muted">{fill(T.basalShare, { p: `${Math.round((avg.basal / tdd) * 100)}%` })}</span> : null}</div>
          <div className={tile}><span className="text-[0.75rem] text-muted">{T.bolus}</span><span className="text-[1.35rem] font-extrabold">{nf.format(avg.bolus)} {T.perHour.split('/')[0]}</span></div>
          <div className={tile}><span className="text-[0.75rem] text-muted">{T.carbs}</span><span className="text-[1.35rem] font-extrabold">{avg.carbs} g</span></div>
        </div>
      ) : null}
      {avg ? <p className="m-0 -mt-2 text-[0.75rem] text-muted">{fill(T.perDay, { n: Math.min(days, 30) })}{avg.basal === null ? ` · ${T.basalNone}` : ''}</p> : null}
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
          {t.profile.dia ? <p className="m-0 text-[0.8rem] text-muted">{fill(T.dia, { h: nf.format(t.profile.dia) })}</p> : null}
        </>
      ) : <p className="m-0 text-[0.875rem] text-muted" data-testid="therapy-none">{T.none}</p>}
      {t.loop ? (
        <div className="flex flex-wrap gap-x-8 gap-y-2 rounded-xl bg-[#14201E] px-4 py-3 text-[#F6F4EF] dark:border dark:border-white/10" data-testid="therapy-loop">
          <span className="w-full text-[0.69rem] font-bold uppercase tracking-[0.08em] text-[#A9B3B1]">{fill(T.loopNow, { app: t.loop.app })}</span>
          <span className="flex flex-col"><span className="text-[0.75rem] text-[#A9B3B1]">{T.iob}</span><b>{t.loop.iob !== null ? `${nf.format(t.loop.iob)} ${T.perHour.split('/')[0]}` : '—'}</b></span>
          <span className="flex flex-col"><span className="text-[0.75rem] text-[#A9B3B1]">{T.cob}</span><b>{t.loop.cob !== null ? `${t.loop.cob} g` : '—'}</b></span>
          <span className="flex flex-col"><span className="text-[0.75rem] text-[#A9B3B1]">{T.temp}</span><b>{t.loop.basalRate !== null && t.loop.basalMinutesLeft ? `${nf.format(t.loop.basalRate)} ${T.perHour} · ${t.loop.basalMinutesLeft} min` : T.tempOff}</b></span>
        </div>
      ) : null}
      <p className="m-0 text-[0.75rem] text-muted">{T.readOnly}</p>
    </section>
  );
}
