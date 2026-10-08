import { ChevronDown, Utensils } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '@/api/context';
import type { MealCardDto, MealCardsDto } from '@/api/types';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useAsync } from '@/lib/async';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useAccountMe } from './hooks';
import { mealsText, type MealsText } from './mealsText';
import { fmtDelta } from './model';
import { PersonPicker, usePerson } from './PersonPicker';
import { fill } from './text';

/*
 * Monitoring › Karty posiłków – GET /v1/me/meal-cards. Meals entered in the Journal under the same name are one card:
 * how glucose reacted on average (rise, peak time, back to the level before the meal) with a mini curve, and two cards
 * side by side with their average curves overlaid. Measurements only – no advice, no ratings.
 */

const PERIODS = [14, 30, 90] as const;
const COLORS = ['var(--primary)', '#C77A12'] as const;
const card = 'flex min-w-0 flex-col rounded-xl border border-border bg-surface';

const plural = (forms: Record<string, string>, n: number, lang: string) => fill(forms[new Intl.PluralRules(lang).select(n)] ?? forms.other!, { n });
function dur(min: number | null, M: MealsText): string {
  if (min === null) return M.backNever;
  if (min === 0) return M.backNow; // no real rise (≤ 20 mg/dL): nothing to come back from
  if (min < 90) return fill(M.min, { n: min });
  const h = Math.round((min / 60) * 2) / 2;
  return fill(M.hours, { n: String(h).replace('.', ',') });
}

/** average change curves (mg/dL vs the meal) in a 240-minute box; 0 line dashed */
function Curves({ cards, steps, label, height = 140, units, lang }: { cards: MealCardDto[]; steps: number[]; label: string; height?: number; units: 'mg/dl' | 'mmol'; lang: string }) {
  const vals = cards.flatMap((c) => c.curve.filter((v): v is number => v !== null));
  const max = Math.max(40, ...vals) * 1.1;
  const min = Math.min(0, ...vals) * 1.1;
  const W = 600;
  const x = (m: number) => (m / 240) * W;
  const y = (v: number) => height - ((v - min) / (max - min)) * height;
  const path = (c: MealCardDto) => {
    let d = '';
    c.curve.forEach((v, i) => { if (v !== null) d += `${d ? 'L' : 'M'}${x(steps[i]!).toFixed(1)},${y(v).toFixed(1)} `; });
    return d;
  };
  return (
    <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" role="img" aria-label={label} className="block w-full" style={{ height }}>
      <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="var(--border)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
      {[60, 120, 180].map((m) => <line key={m} x1={x(m)} x2={x(m)} y1="0" y2={height} stroke="var(--border)" strokeWidth="1" opacity="0.6" vectorEffect="non-scaling-stroke" />)}
      {cards.map((c, i) => <path key={c.key} d={path(c)} fill="none" stroke={COLORS[i % 2]} strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
      <title>{label} ({fmtDelta(max, units, lang)})</title>
    </svg>
  );
}

export function MealsPage() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const M = mealsText(lang);
  const api = useApi();
  const me = useAccountMe();
  const { rows, picked, pick } = usePerson(me.data);
  const [days, setDays] = useState<(typeof PERIODS)[number]>(90);
  const sub = picked?.sub.id;
  const data = useAsync<MealCardsDto | null>((signal) => (me.data ? api.listMealCards({ subscriptionId: sub, days }, { signal }) : Promise.resolve(null)), [api, sub, days, !!me.data]);
  const [chosen, setChosen] = useState<{ sub: string | undefined; keys: string[] } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // cards kept from the previous person while the new one loads are not this person's cards (AUD-168); without a picked person the server chooses
  const d = data.data && (!sub || data.data.subscriptionId === sub) ? data.data : null;
  const cards = d?.cards ?? [];
  // default comparison: the two meals eaten most often (with responses)
  const withData = cards.filter((c) => c.analysed > 0);
  const keys = chosen && chosen.sub === sub ? chosen.keys : withData.slice(0, 2).map((c) => c.key);
  const compared = keys.map((k) => cards.find((c) => c.key === k)).filter((c): c is MealCardDto => !!c);
  const units = d?.units ?? 'mg/dl';
  const toggle = (k: string) => {
    const cur = keys.includes(k) ? keys.filter((x) => x !== k) : [...keys, k].slice(-2);
    setChosen({ sub, keys: cur });
  };
  const riseText = (v: number | null) => (v === null ? '—' : `${fmtDelta(v, units, lang)} ${units === 'mmol' ? 'mmol/L' : 'mg/dL'}`);

  return (
    <AccountShell current="meals" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="meals">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-[0.8rem] text-muted">{M.kicker}</span>
            <PageHeading title={M.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
            <p className="m-0 text-[0.95rem] text-muted">{M.lead}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PersonPicker label={M.person} rows={rows} picked={picked} pick={pick} />
            <div role="group" aria-label={M.period} className="flex gap-0.5 rounded-[10px] bg-surface2 p-[3px]">
              {PERIODS.map((p) => (
                <button key={p} type="button" aria-pressed={days === p} onClick={() => setDays(p)} className={cn('rounded-lg px-3 py-1.5 text-[0.8rem] font-semibold', days === p ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted hover:text-foreground')}>{M.days[p]}</button>
              ))}
            </div>
          </div>
        </div>

        {data.status === 'error' && !d ? <ProblemAlert problem={data.error} onRetry={data.reload} /> : null}
        {!d && data.status !== 'error' ? <><Skeleton className="h-56 w-full rounded-xl" /><Skeleton className="h-32 w-full rounded-xl" /></> : null}

        {d && !cards.length ? (
          <section className={cn(card, 'items-start gap-3 p-6')} data-testid="meals-empty">
            <Utensils aria-hidden="true" className="h-6 w-6 text-primary" />
            <h2 className="m-0 text-[1.1rem] font-bold">{M.emptyH}</h2>
            <p className="m-0 max-w-[640px] text-[0.9rem] leading-relaxed text-muted">{M.emptyP}</p>
            <Link to={`/dashboard/journal${sub ? `?i=${sub}` : ''}`} className="flex h-11 items-center rounded-xl bg-primary px-5 text-[0.875rem] font-bold text-primary-foreground no-underline hover:bg-primary-hover hover:text-primary-foreground">{M.emptyCta}</Link>
          </section>
        ) : null}

        {d && cards.length ? (
          <>
            <section className={cn(card, 'gap-4 p-6')} aria-labelledby="meals-cmp-h" data-testid="meals-compare">
              {compared.length === 2 ? (
                <>
                  <h2 id="meals-cmp-h" className="m-0 text-[1.1rem] font-extrabold">{fill(M.compareH, { a: compared[0]!.title, b: compared[1]!.title })}</h2>
                  <div className="flex flex-wrap gap-4 text-[0.8rem]">
                    {compared.map((c, i) => <span key={c.key} className="inline-flex items-center gap-2 font-semibold"><span aria-hidden="true" className="h-[3px] w-5 rounded" style={{ background: COLORS[i] }} />{c.title}</span>)}
                  </div>
                  <div className="flex flex-col gap-1">
                    <Curves cards={compared} steps={d.curveSteps} label={fill(M.compareAlt, { a: compared[0]!.title, b: compared[1]!.title })} units={units} lang={lang} />
                    <div aria-hidden="true" className="flex justify-between text-[0.7rem] text-muted">{M.axis.map((a) => <span key={a}>{a}</span>)}</div>
                  </div>
                  <dl className="m-0 flex flex-col">
                    {([
                      [M.rows.rise, (c: MealCardDto) => riseText(c.avgRise)],
                      [M.rows.peak, (c: MealCardDto) => (c.avgPeakAfterMin === null ? '—' : fill(M.after, { t: dur(c.avgPeakAfterMin, M) }))],
                      [M.rows.back, (c: MealCardDto) => (c.analysed ? dur(c.avgBackAfterMin, M) : '—')],
                      [M.rows.carbs, (c: MealCardDto) => (c.avgCarbs === null ? '—' : `${c.avgCarbs} g`)],
                      [M.rows.count, (c: MealCardDto) => plural(M.times, c.count, lang)],
                    ] as const).map(([label, fn]) => (
                      <div key={label} className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-3 last:border-b-0">
                        <dt className="text-[0.95rem] text-muted">{label}</dt>
                        <dd className="m-0 text-[1rem] font-bold tabular-nums">{fn(compared[0]!)} <span className="text-muted">·</span> {fn(compared[1]!)}</dd>
                      </div>
                    ))}
                  </dl>
                </>
              ) : (
                <>
                  <h2 id="meals-cmp-h" className="m-0 text-[1.05rem] font-bold">{M.compare}</h2>
                  <p className="m-0 text-[0.9rem] text-muted">{M.compareHint}</p>
                </>
              )}
            </section>

            <ul className="m-0 grid list-none items-start gap-4 p-0 md:grid-cols-2" data-testid="meals-cards">
              {cards.map((c) => {
                const on = keys.includes(c.key);
                const idx = compared.findIndex((x) => x.key === c.key);
                const expanded = open === c.key;
                return (
                  <li key={c.key} className={cn(card, 'gap-3 p-5', on && 'ring-2 ring-primary/40')} data-testid="meal-card">
                    <div className="flex items-start gap-4">
                      <div className="grid h-[84px] w-[110px] shrink-0 place-items-center overflow-hidden rounded-xl bg-surface2 px-1.5">
                        {c.analysed ? <Curves cards={[c]} steps={d.curveSteps} label={c.title} height={70} units={units} lang={lang} /> : <Utensils aria-hidden="true" className="h-6 w-6 text-muted" />}
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <h3 className="m-0 truncate text-[1.1rem] font-extrabold">{c.title}</h3>
                        <span className="text-[0.85rem] text-muted">{M.parts[c.part]} · {plural(M.times, c.count, lang)}</span>
                        {c.analysed ? (
                          <span className="text-[0.95rem]" data-testid="meal-line">
                            <b className="text-[#8A4F06] dark:text-[#F2B45A]">{riseText(c.avgRise)}</b>
                            <span className="text-muted"> · {fill(M.line, { peak: dur(c.avgPeakAfterMin, M), back: dur(c.avgBackAfterMin, M) })}</span>
                          </span>
                        ) : <span className="text-[0.85rem] text-muted">{M.lineNoData}</span>}
                        {c.notBack ? <span className="text-[0.75rem] text-muted">{fill(M.notBack, { n: c.notBack, m: c.analysed })}</span> : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className={cn('inline-flex cursor-pointer items-center gap-2 text-[0.8rem] font-semibold', !c.analysed && 'cursor-not-allowed opacity-50')}>
                        <input type="checkbox" checked={on} disabled={!c.analysed} onChange={() => toggle(c.key)} className="h-4 w-4 accent-(--primary)" />
                        {on ? M.compared : M.compare}
                        {idx >= 0 ? <span aria-hidden="true" className="h-[3px] w-4 rounded" style={{ background: COLORS[idx] }} /> : null}
                      </label>
                      <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : c.key)} className="inline-flex items-center gap-1 text-[0.8rem] font-semibold text-muted hover:text-foreground">
                        {expanded ? M.historyHide : M.history}<ChevronDown aria-hidden="true" className={cn('h-4 w-4 transition-transform', expanded && 'rotate-180')} />
                      </button>
                    </div>
                    {expanded ? (
                      <ul className="m-0 max-h-72 list-none overflow-y-auto border-t border-border p-0 pt-2 text-[0.85rem]" data-testid="meal-history">
                        {c.items.map((it) => (
                          <li key={it.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                            <span className="text-muted">{formatDate(it.at, lang)} {new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', timeZone: d.timeZone }).format(new Date(it.at))}</span>
                            <span className="font-semibold tabular-nums">
                              {!it.complete ? <span className="font-normal text-muted">{M.pending}</span> : it.rise === null ? <span className="font-normal text-muted">{M.noReadings}</span> : `${riseText(it.rise)} · ${fill(M.after, { t: dur(it.peakAfterMin, M) })}`}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {d.untitled ? <p className="m-0 text-[0.85rem] text-muted" data-testid="meals-untitled">{fill(M.untitled, { n: d.untitled })} <Link to={`/dashboard/journal${sub ? `?i=${sub}` : ''}`} className="font-semibold">{M.emptyCta}</Link></p> : null}
            <p className="m-0 max-w-[820px] text-[0.75rem] leading-relaxed text-muted">{M.method}</p>
          </>
        ) : null}
      </div>
    </AccountShell>
  );
}
