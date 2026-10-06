import { useState } from 'react';
import type { GlucoseItemDto, GlucoseTreatmentDto } from '@/api/types';
import { cn } from '@/lib/utils';
import { KIND_COLOR } from './EntryDialog';
import { chartModel, fmtValue, STALE_MS, therapySpans, yOf } from './model';
import { fill, type LiveText } from './text';

/*
 * The "Dziś" chart: glucose coloured by range (low / in range / high), the target band, the loop forecast, a clear
 * "no data" stretch when readings stop, and an events lane under it – insulin as bars sized by the dose, meals as
 * dots with the grams, activity as a bar over its duration – so many small loop doses never hide the glucose line.
 * Therapy from Nightscout sits on the glucose part: a temporary target as a band, a profile switch as a dashed line with
 * its %, the loop being off as a strip along the top. Hovering (or tapping) shows the value and the events at that moment.
 */

const H = 200; // glucose viewBox height (yOf scale)
const LANE = 64; // events lane height in px
const BASAL_H = 46; // basal strip height in px
const BASAL_COLOR = '#9DB3E3';
const MIN = 60_000;
export const THERAPY_COLOR = { target: '#8E6BD1', profile: 'var(--muted)', loopOff: '#E39A2E' };

const TEXT = {
  pl: { gap: 'brak danych · {m} min', insulin: 'Insulina', meal: 'Posiłek', activity: 'Ruch', today: 'Dziś do teraz', insulinSum: 'insulina {u} j', doses: { one: '{n} dawka', few: '{n} dawki', many: '{n} dawek', other: '{n} dawki' }, carbsSum: 'węglowodany {g} g', activitySum: 'ruch {m} min', none: 'Brak wpisów dziś', lane: 'Insulina, posiłki i ruch', basal: 'Baza', basalRate: 'baza {r} j/h', basalPlan: 'plan z profilu', basalAlt: 'Baza: baza {r} j/h' },
  en: { gap: 'no data · {m} min', insulin: 'Insulin', meal: 'Meal', activity: 'Activity', today: 'Today so far', insulinSum: 'insulin {u} U', doses: { one: '{n} dose', other: '{n} doses' }, carbsSum: 'carbs {g} g', activitySum: 'activity {m} min', none: 'No entries today', lane: 'Insulin, meals and activity', basal: 'Basal', basalRate: 'basal {r} U/h', basalPlan: 'profile plan', basalAlt: 'Basal: basal {r} U/h' },
  de: { gap: 'keine Daten · {m} Min.', insulin: 'Insulin', meal: 'Mahlzeit', activity: 'Bewegung', today: 'Heute bisher', insulinSum: 'Insulin {u} IE', doses: { one: '{n} Gabe', other: '{n} Gaben' }, carbsSum: 'KH {g} g', activitySum: 'Bewegung {m} Min.', none: 'Heute keine Einträge', lane: 'Insulin, Mahlzeiten und Bewegung', basal: 'Basal', basalRate: 'Basal {r} IE/h', basalPlan: 'Profilplan', basalAlt: 'Basal: Basal {r} IE/h' },
};
export const todayChartText = (lang: string) => TEXT[lang.slice(0, 2) as keyof typeof TEXT] ?? TEXT.en;

/** "{n} doses" with the language's plural form */
export function dosesLabel(lang: string, n: number): string {
  const forms = todayChartText(lang).doses as Record<string, string>;
  const cat = new Intl.PluralRules(lang).select(n);
  return fill(forms[cat] ?? forms.other!, { n });
}

/** what was given today (local midnight → now): insulin total and number of doses, carbs, activity minutes */
export function todayTotals(g: GlucoseItemDto, now: number, timeZone?: string) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = day.format(now);
  const list = g.treatments.filter((t) => t.at <= now && day.format(t.at) === today);
  const ins = list.filter((t) => t.kind === 'insulin' && t.insulin);
  return {
    insulin: ins.reduce((a, t) => a + (t.insulin ?? 0), 0),
    doses: ins.length,
    carbs: list.reduce((a, t) => a + (t.kind === 'meal' ? t.carbs ?? 0 : 0), 0),
    activity: list.reduce((a, t) => a + (t.kind === 'activity' ? t.minutes ?? 0 : 0), 0),
  };
}

/** temporary targets, loop-off stretches and profile switches inside the chart window */
export function chartTherapy(g: GlucoseItemDto, now: number, hours: number) {
  const from = now - hours * 3_600_000;
  const t = therapySpans(g.events, g.loop?.at ?? null, now);
  return { targets: t.targets.filter((x) => x.to > from), loopOff: t.loopOff.filter((x) => x.to > from), profiles: t.profiles.filter((x) => x.at >= from) };
}

function tickStep(hours: number): number {
  return hours <= 3 ? 30 : hours <= 6 ? 60 : hours <= 12 ? 120 : 240;
}

export function TodayChart({ g, now, hours, lang, L, alt }: { g: GlucoseItemDto; now: number; hours: number; lang: string; L: LiveText; alt: string }) {
  const C = todayChartText(lang);
  const m = chartModel(g, now, hours, L);
  const W = m.W;
  const span = hours * 3_600_000;
  const from = now - span;
  const xOf = (at: number) => Math.max(0, Math.min(W, ((at - from) / span) * W));
  const pct = (x: number) => `${(x / 600) * 100}%`;
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 });
  const clock = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' });
  const unit = g.units === 'mmol' ? 'mmol/L' : 'mg/dL';
  const [hover, setHover] = useState<number | null>(null);
  const therapy = chartTherapy(g, now, hours);
  const T = L.today.therapy;
  const range = (low: number, high: number) => fill(T.range, { low: fmtValue(low, g.units, lang), high: fmtValue(high, g.units, lang), u: unit });
  const profileLabel = (p: { name: string; percent: number }) => (p.percent === 100 ? p.name : fill(T.profilePct, { name: p.name, p: p.percent }));

  // events in the window
  const ev = g.treatments.filter((t) => t.at >= from && t.at <= now && t.kind !== 'note');
  const doses = ev.filter((t) => t.kind === 'insulin' && t.insulin);
  const maxDose = Math.max(1, ...doses.map((t) => t.insulin ?? 0));
  const barW = Math.max(3, Math.min(10, (600 / (hours * 12)) * 0.7)); // ~70% of a 5-min slot, in viewBox units

  // readings stopped: hatched stretch from the last reading to now
  const last = g.readings[g.readings.length - 1];
  const gapMin = last ? Math.round((now - last[0]) / MIN) : 0;
  const gap = last && now - last[0] > STALE_MS / 2 && last[0] > from ? { x: xOf(last[0]), m: gapMin } : null;

  // hour ticks on round clock times
  const step = tickStep(hours) * MIN;
  const ticks: number[] = [];
  const tzOffset = new Date(now).getTimezoneOffset() * MIN;
  for (let t = Math.ceil((from - tzOffset) / step) * step + tzOffset; t <= now; t += step) ticks.push(t);

  // range-coloured line: a vertical gradient in viewBox units (yOf(250) / yOf(180) / yOf(70))
  const yHigh = yOf(180);
  const yLow = yOf(70);

  // basal: the loop's temp basal when one runs, otherwise the profile plan (minute of the day in the profile's zone)
  const basal = g.basal && (g.basal.schedule.length || g.basal.temps.length) ? g.basal : null;
  const localMin = basal ? new Intl.DateTimeFormat('en-GB', { timeZone: basal.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null;
  const planAt = (t: number): number | null => {
    if (!basal?.schedule.length || !localMin) return null;
    const [h, mm] = localMin.format(t).split(':').map(Number);
    const m = h! * 60 + mm!;
    return [...basal.schedule].reverse().find((b) => b.min <= m)?.value ?? basal.schedule[0]!.value;
  };
  const rateAt = (t: number): number | null => {
    const temp = basal ? [...basal.temps].reverse().find((x) => x.at <= t && t < x.at + x.minutes * MIN) : undefined;
    return temp ? temp.rate : planAt(t);
  };
  const STEP = 5 * MIN;
  const samples: { t: number; rate: number | null; plan: number | null }[] = [];
  if (basal) for (let t = from; t <= now; t += STEP) samples.push({ t, rate: rateAt(t), plan: planAt(t) });
  const maxRate = Math.max(0.2, ...samples.map((x) => Math.max(x.rate ?? 0, x.plan ?? 0)));
  const by = (r: number) => BASAL_H - 4 - (r / maxRate) * (BASAL_H - 16);
  const stepPath = (key: 'rate' | 'plan', close: boolean) => {
    let d = '';
    let open = false;
    let lastX = 0;
    samples.forEach((s, i) => {
      const v = s[key];
      const x0 = xOf(s.t);
      const x1 = xOf(samples[i + 1]?.t ?? now);
      if (v === null) {
        if (open && close) d += `L${lastX.toFixed(1)},${BASAL_H} Z `;
        open = false;
        return;
      }
      if (!open) d += close ? `M${x0.toFixed(1)},${BASAL_H} L${x0.toFixed(1)},${by(v).toFixed(1)} ` : `M${x0.toFixed(1)},${by(v).toFixed(1)} `;
      else d += `L${x0.toFixed(1)},${by(v).toFixed(1)} `;
      d += `L${x1.toFixed(1)},${by(v).toFixed(1)} `;
      open = true;
      lastX = x1;
    });
    if (open && close) d += `L${lastX.toFixed(1)},${BASAL_H} Z`;
    return d;
  };
  const basalNow = basal ? rateAt(now) : null;
  const laneTop = 220 + (basal ? BASAL_H : 0);

  // hover: the nearest reading and the events around it
  const inWin = g.readings.filter(([at]) => at >= from && at <= now);
  const hoverAt = hover !== null ? from + (hover / W) * span : null;
  let near: [number, number] | null = null;
  if (hoverAt !== null) {
    let best = Infinity;
    for (const [at, v] of inWin) {
      const d = Math.abs(at - hoverAt);
      if (d < best && d < 12 * MIN) {
        best = d;
        near = [at, v];
      }
    }
  }
  const window = Math.max(5, hours * 2.5) * MIN;
  const nearEv: GlucoseTreatmentDto[] = hoverAt !== null ? ev.filter((t) => Math.abs(t.at - hoverAt) <= window) : [];
  const evLabel = (t: GlucoseTreatmentDto) =>
    t.kind === 'meal' ? fill(L.today.mark.meal, { g: t.carbs ?? 0 }) : t.kind === 'insulin' ? fill(L.today.mark.insulin, { u: num.format(t.insulin ?? 0) }) : t.minutes ? fill(L.today.mark.activity, { m: t.minutes }) : L.today.mark.activityPlain;
  const nearIns = nearEv.filter((t) => t.kind === 'insulin').reduce((a, t) => a + (t.insulin ?? 0), 0);
  const nearOther = nearEv.filter((t) => t.kind !== 'insulin');
  const hoverTarget = hoverAt !== null ? therapy.targets.find((t) => t.from <= hoverAt && hoverAt < t.to) : undefined;
  const hoverOff = hoverAt !== null && therapy.loopOff.some((t) => t.from <= hoverAt && hoverAt < t.to);

  function onMove(e: React.PointerEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    if (!r.width) return;
    const x = ((e.clientX - r.left) / r.width) * 600;
    setHover(x <= W ? Math.max(0, x) : null);
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="relative" style={{ height: laneTop + LANE }} onPointerMove={onMove} onPointerLeave={() => setHover(null)} onPointerDown={onMove}>
        {/* glucose */}
        <div className="absolute inset-x-0 top-0 h-[220px]" role="img" aria-label={alt}>
          <svg viewBox={`0 0 600 ${H}`} preserveAspectRatio="none" className="absolute inset-0 block h-full w-full overflow-visible">
            <defs>
              <linearGradient id="gh-line" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={H}>
                <stop offset={yHigh / H} stopColor="#D08A1E" />
                <stop offset={yHigh / H} stopColor="var(--chart-line)" />
                <stop offset={yLow / H} stopColor="var(--chart-line)" />
                <stop offset={yLow / H} stopColor="#D23B3B" />
              </linearGradient>
              <linearGradient id="gh-today-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="var(--chart-line)" stopOpacity=".12" />
                <stop offset="1" stopColor="var(--chart-line)" stopOpacity="0" />
              </linearGradient>
              <pattern id="gh-gap" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line x1="0" y1="0" x2="0" y2="8" stroke="var(--border)" strokeWidth="3" />
              </pattern>
            </defs>
            <rect x="0" y={yHigh} width="600" height={yLow - yHigh} rx="6" fill="var(--chart-band)" />
            {[250, 180, 70].map((v) => <line key={v} x1="0" y1={yOf(v)} x2="600" y2={yOf(v)} stroke="var(--border)" strokeDasharray="3 6" vectorEffect="non-scaling-stroke" />)}
            {ticks.map((t) => <line key={t} x1={xOf(t)} y1="0" x2={xOf(t)} y2={H} stroke="var(--border)" strokeOpacity=".55" vectorEffect="non-scaling-stroke" />)}
            {gap ? <rect x={gap.x} y="0" width={Math.max(0, W - gap.x)} height={H} fill="url(#gh-gap)" opacity=".7" /> : null}
            {therapy.targets.map((t) => <rect key={`tt${t.from}`} data-testid="today-target" x={xOf(t.from)} y={yOf(t.high)} width={Math.max(2, xOf(t.to) - xOf(t.from))} height={Math.max(2, yOf(t.low) - yOf(t.high))} fill={THERAPY_COLOR.target} fillOpacity=".3" stroke={THERAPY_COLOR.target} strokeOpacity=".8" vectorEffect="non-scaling-stroke" />)}
            {therapy.loopOff.map((t) => <rect key={`lo${t.from}`} data-testid="today-loop-off" x={xOf(t.from)} y="0" width={Math.max(2, xOf(t.to) - xOf(t.from))} height="5" fill={THERAPY_COLOR.loopOff} />)}
            {therapy.profiles.map((p) => <line key={`ps${p.at}`} x1={xOf(p.at)} y1="0" x2={xOf(p.at)} y2={H} stroke={THERAPY_COLOR.profile} strokeWidth="1.5" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />)}
            {m.area ? <path d={m.area} fill="url(#gh-today-area)" /> : null}
            <path data-testid="today-line" d={m.line} fill="none" stroke="url(#gh-line)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            {m.forecast ? <path data-testid="today-forecast" d={m.forecast} fill="none" stroke="var(--chart-line)" strokeWidth="2.5" strokeDasharray="2 6" strokeLinecap="round" vectorEffect="non-scaling-stroke" /> : null}
            {hover !== null ? <line x1={hover} y1="0" x2={hover} y2={H} stroke="var(--foreground)" strokeOpacity=".35" vectorEffect="non-scaling-stroke" /> : null}
          </svg>
          {[250, 180, 70].map((v) => (
            <span key={v} aria-hidden="true" className="absolute left-1 -translate-y-1/2 rounded bg-surface/80 px-1 text-[0.68rem] font-semibold text-muted" style={{ top: `${(yOf(v) / H) * 100}%` }}>{fmtValue(v, g.units, lang)}</span>
          ))}
          {gap ? (
            <span aria-hidden="true" className="absolute top-2 -translate-x-1/2 whitespace-nowrap rounded-full bg-surface px-2 py-0.5 text-[0.7rem] font-semibold text-muted shadow-[0_0_0_1px_var(--border)]" style={{ left: pct(gap.x + (W - gap.x) / 2) }} data-testid="today-gap">
              {fill(C.gap, { m: gap.m })}
            </span>
          ) : null}
          {therapy.profiles.map((p) => (
            <span key={`pc${p.at}`} data-testid="today-profile" title={`${T.switch}: ${profileLabel(p)}`} className="absolute bottom-1 max-w-[9em] -translate-x-1/2 truncate whitespace-nowrap rounded-full bg-surface px-1.5 py-px text-[0.65rem] font-bold text-muted shadow-[0_0_0_1px_var(--border)]" style={{ left: pct(xOf(p.at)) }}>
              {p.percent === 100 ? p.name : `${p.percent}%`}
            </span>
          ))}
          {m.last ? (
            <span className="absolute ml-[-7px] mt-[-7px] h-3.5 w-3.5 rounded-full bg-(--chart-line) shadow-[0_0_0_3px_var(--surface),0_2px_6px_rgba(14,107,94,0.35)]" style={{ left: pct(m.last.x), top: `${(m.last.y / H) * 100}%` }} />
          ) : null}
          {near ? (
            <span className="pointer-events-none absolute ml-[-6px] mt-[-6px] h-3 w-3 rounded-full border-2 border-surface bg-foreground" style={{ left: pct(xOf(near[0])), top: `${(yOf(near[1]) / H) * 100}%` }} />
          ) : null}
        </div>

        {/* basal */}
        {basal ? (
          <div
            className="absolute inset-x-0 border-t border-border"
            style={{ top: 220, height: BASAL_H }}
            role="img"
            aria-label={basalNow !== null ? fill(C.basalAlt, { r: num.format(basalNow) }) : C.basal}
            data-testid="today-basal"
          >
            <svg viewBox={`0 0 600 ${BASAL_H}`} preserveAspectRatio="none" className="absolute inset-0 block h-full w-full" aria-hidden="true">
              {ticks.map((t) => <line key={t} x1={xOf(t)} y1="0" x2={xOf(t)} y2={BASAL_H} stroke="var(--border)" strokeOpacity=".55" vectorEffect="non-scaling-stroke" />)}
              <path d={stepPath('rate', true)} fill={BASAL_COLOR} fillOpacity=".55" />
              <path d={stepPath('rate', false)} fill="none" stroke={KIND_COLOR.insulin.bg} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
              {basal.temps.length && basal.schedule.length ? <path d={stepPath('plan', false)} fill="none" stroke="var(--muted)" strokeWidth="1.2" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" /> : null}
              {hover !== null ? <line x1={hover} y1="0" x2={hover} y2={BASAL_H} stroke="var(--foreground)" strokeOpacity=".35" vectorEffect="non-scaling-stroke" /> : null}
            </svg>
            <span aria-hidden="true" className="absolute left-1 top-0.5 rounded bg-surface/80 px-1 text-[0.68rem] font-semibold text-muted">{C.basal}</span>
            {basalNow !== null ? <span aria-hidden="true" className="absolute right-1 top-0.5 rounded bg-surface/80 px-1 text-[0.68rem] font-bold">{fill(C.basalRate, { r: num.format(basalNow) })}</span> : null}
          </div>
        ) : null}

        {/* events lane */}
        <div className="absolute inset-x-0 bottom-0 border-t border-border" style={{ height: LANE }} aria-label={C.lane} role="group">
          <svg viewBox={`0 0 600 ${LANE}`} preserveAspectRatio="none" className="absolute inset-0 block h-full w-full" aria-hidden="true">
            {ticks.map((t) => <line key={t} x1={xOf(t)} y1="0" x2={xOf(t)} y2={LANE} stroke="var(--border)" strokeOpacity=".55" vectorEffect="non-scaling-stroke" />)}
            {ev.filter((t) => t.kind === 'activity').map((t, i) => {
              const x0 = xOf(t.at);
              const x1 = xOf(t.at + (t.minutes ?? 30) * MIN);
              return <rect key={`a${i}`} x={x0} y={LANE - 14} width={Math.max(4, x1 - x0)} height="8" rx="4" fill={KIND_COLOR.activity.bg} />;
            })}
            {doses.map((t, i) => {
              const h = Math.max(3, ((t.insulin ?? 0) / maxDose) * (LANE - 26));
              return <rect key={`i${i}`} x={xOf(t.at) - barW / 2} y={LANE - 4 - h} width={barW} height={h} rx="1.5" fill={KIND_COLOR.insulin.bg} />;
            })}
          </svg>
          {doses.map((t, i) => <span key={`im${i}`} data-testid="today-marker" data-kind="insulin" title={evLabel(t)} className="absolute bottom-0 h-full w-0" style={{ left: pct(xOf(t.at)) }} />)}
          {ev.filter((t) => t.kind === 'meal').map((t, i) => (
            <span
              key={`m${i}`}
              data-testid="today-marker"
              data-kind="meal"
              title={evLabel(t)}
              className="absolute top-1 flex -translate-x-1/2 flex-col items-center"
              style={{ left: pct(xOf(t.at)) }}
            >
              <span className="h-3.5 w-3.5 rounded-full shadow-[0_0_0_2px_var(--surface)]" style={{ background: KIND_COLOR.meal.bg }} />
              {t.carbs ? <span className="mt-0.5 rounded bg-surface px-1 text-[0.65rem] font-bold leading-tight">{t.carbs} g</span> : null}
            </span>
          ))}
          {ev.filter((t) => t.kind === 'activity').map((t, i) => <span key={`am${i}`} data-testid="today-marker" data-kind="activity" title={evLabel(t)} className="absolute bottom-[6px] h-2" style={{ left: pct(xOf(t.at)), width: pct(Math.max(4, xOf(t.at + (t.minutes ?? 30) * MIN) - xOf(t.at))) }} />)}
        </div>

        {/* tooltip */}
        {hover !== null && (near || nearEv.length || basal || hoverTarget || hoverOff) ? (
          <div
            className={cn('pointer-events-none absolute top-2 z-10 flex min-w-[150px] flex-col gap-0.5 rounded-xl border border-border bg-surface px-3 py-2 text-[0.78rem] shadow-[0_8px_24px_-12px_rgba(20,32,30,0.35)]', hover > 380 ? '-translate-x-[calc(100%+12px)]' : 'translate-x-3')}
            style={{ left: pct(hover) }}
            data-testid="today-tooltip"
          >
            <span className="font-semibold text-muted">{clock.format(near ? near[0] : hoverAt!)}</span>
            {near ? <span className="text-[1.05rem] font-extrabold">{fmtValue(near[1], g.units, lang)} <span className="text-[0.72rem] font-semibold text-muted">{unit}</span></span> : null}
            {basal && hoverAt !== null && rateAt(hoverAt) !== null ? <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2 w-2 rounded-xs" style={{ background: BASAL_COLOR }} />{fill(C.basalRate, { r: num.format(rateAt(hoverAt)!) })}</span> : null}
            {nearIns ? <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2 w-2 rounded-xs" style={{ background: KIND_COLOR.insulin.bg }} />{C.insulin} {fill(L.today.iob, { n: num.format(nearIns) })}</span> : null}
            {nearOther.map((t, i) => <span key={i} className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: KIND_COLOR[t.kind === 'meal' ? 'meal' : 'activity'].bg }} />{evLabel(t)}</span>)}
            {hoverTarget ? <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2 w-2 rounded-xs" style={{ background: THERAPY_COLOR.target }} />{T.target} {range(hoverTarget.low, hoverTarget.high)}</span> : null}
            {hoverOff ? <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2 w-2 rounded-xs" style={{ background: THERAPY_COLOR.loopOff }} />{T.loopOff}</span> : null}
          </div>
        ) : null}
      </div>
      <div aria-hidden="true" data-testid="today-ticks" className="relative h-4 text-[0.7rem] text-muted">
        {ticks.map((t) => <span key={t} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: pct(xOf(t)) }}>{clock.format(t)}</span>)}
      </div>
    </div>
  );
}

