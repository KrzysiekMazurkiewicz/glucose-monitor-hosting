import { Check, QrCode } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { PreviewText } from './text';

/* Shared bits of the preview screens: static example data, every control disabled. */

function Box({ title, action, className, children }: { title?: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={cn('min-w-0 rounded-[18px] border border-border bg-surface p-5 sm:p-6', className)}>
      {title || action ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {title ? <h2 className="m-0 text-[1.1rem]">{title}</h2> : <span />}
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

function Off({ children, variant = 'secondary' }: { children: ReactNode; variant?: 'primary' | 'secondary' | 'outlineDanger' }) {
  return <Button size="sm" variant={variant} disabled>{children}</Button>;
}

function Toggle({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={cn('inline-flex h-7 w-12 shrink-0 items-center rounded-full p-1 opacity-70', on ? 'justify-end bg-primary' : 'justify-start bg-border')}>
      <span className="h-5 w-5 rounded-full bg-surface shadow" />
    </span>
  );
}

function Chips({ items, active = 0 }: { items: string[]; active?: number }) {
  return (
    <div className="inline-flex max-w-full flex-wrap gap-1 rounded-xl border border-border bg-surface2 p-1" aria-hidden="true">
      {items.map((x, i) => (
        <span key={x} className={cn('rounded-[9px] px-3 py-1.5 text-[0.9rem] font-semibold', i === active ? 'bg-surface shadow-card' : 'text-muted')}>{x}</span>
      ))}
    </div>
  );
}

function Kv({ rows }: { rows: string[][] }) {
  return (
    <dl className="m-0 grid gap-3">
      {rows.map(([k, v, note]) => (
        <div key={k} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b border-border pb-3 last:border-0 last:pb-0">
          <dt className="text-muted">{k}</dt>
          <dd className="m-0 min-w-0 text-right font-semibold [overflow-wrap:anywhere]">{v}{note ? <span className="block text-[0.85rem] font-normal text-muted">{note}</span> : null}</dd>
        </div>
      ))}
    </dl>
  );
}

function QrBox({ label }: { label: string }) {
  return (
    <div className="grid h-28 w-28 shrink-0 place-items-center rounded-xl border-2 border-dashed border-border text-muted" role="img" aria-label={label}>
      <QrCode aria-hidden="true" className="h-12 w-12" />
    </div>
  );
}

const CURVE = 'M0,128 C40,118 80,104 120,100 C160,96 190,104 220,116 C250,128 280,150 320,160 C360,170 390,164 420,150 C450,136 470,124 500,120 C530,114 560,108 600,104';

function Chart({ height = 180, marks }: { height?: number; marks?: string[] }) {
  return (
    <div className="relative" aria-hidden="true">
      <svg viewBox="0 0 600 200" preserveAspectRatio="none" className="block w-full" style={{ height }}>
        <rect x="0" y="92" width="600" height="85" rx="8" fill="var(--chart-band)" opacity=".7" />
        <path d={CURVE} fill="none" stroke="var(--chart-line)" strokeWidth="3" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {marks ? (
        <div className="mt-2 flex flex-wrap gap-3 text-[0.8rem] text-muted">
          {marks.map((m, i) => (
            <span key={m} className="inline-flex items-center gap-1.5">
              <span className={cn('grid h-5 w-5 place-items-center rounded-full text-[0.65rem] font-extrabold text-white', ['bg-[#C27A12]', 'bg-[#3D5FA3]', 'bg-[#2E8A5C]'][i])}>{m.charAt(0)}</span>
              {m}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function PersonTabs({ t }: { t: PreviewText }) {
  const vals: [number | string, string, string][] = [[142, '↗', 'text-ok'], [196, '→', 'text-warn'], [168, '·', 'text-muted']];
  return (
    <div className="grid gap-3 sm:grid-cols-3" aria-hidden="true">
      {t.people.map((p, i) => (
        <div key={p} className={cn('flex items-center justify-between gap-3 rounded-[16px] bg-surface px-4 py-3', i === 0 ? 'border-2 border-foreground' : 'border border-border')}>
          <div className="min-w-0"><b className="block">{p}</b><span className="text-[0.85rem] text-muted">{t.ago[i]}</span></div>
          <span className={cn('text-[1.5rem] font-extrabold', vals[i]![2])}>{vals[i]![0]} {vals[i]![1]}</span>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ screens */

function Today({ t }: { t: PreviewText }) {
  const s = t.today;
  const bandTone = ['bg-bad', 'bg-[#E05A5A]', 'bg-ok', 'bg-warn', 'bg-accent'];
  return (
    <div className="grid gap-5">
      <PersonTabs t={t} />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Box>
          <div className="mb-3 flex flex-wrap items-end gap-4">
            <span className="text-[4.5rem] font-extrabold leading-[0.85] tracking-[-0.06em] text-ok">142</span>
            <div className="grid gap-1">
              <Badge tone="ok" className="justify-self-start">{t.inRange}</Badge>
              <b className="text-[1.15rem]">↗ +3 mg/dL / 5 min</b>
              <span className="text-[0.9rem] text-muted">mg/dL · {t.rising} · {t.ago[0]}</span>
            </div>
          </div>
          <Chart height={200} marks={s.marks} />
          <div className="mt-4 flex flex-wrap gap-2">{s.actions.map((a) => <Off key={a}>{a}</Off>)}</div>
          <p className="mb-0 mt-2 text-[0.85rem] text-muted">{s.actionsNote}</p>
        </Box>
        <div className="grid content-start gap-5">
          <Box title={s.loopH} action={<span className="text-[0.85rem] text-muted">{s.loopAgo}</span>}><Kv rows={s.loop} /></Box>
          <Box title={s.gearH}><Kv rows={s.gear} /></Box>
        </div>
      </div>
      <Box title={s.tirH}>
        <p className="-mt-2 mb-4 text-[0.9rem] text-muted">{s.tirP}</p>
        <div className="mb-4 flex h-3 gap-0.5 overflow-hidden rounded-md" aria-hidden="true">
          {[0.5, 2.5, 78, 15, 4].map((w, i) => <div key={i} className={bandTone[i]} style={{ width: `${w}%` }} />)}
        </div>
        <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-5">
          {s.bands.map(([label, pct, goal]) => (
            <li key={label} className="rounded-xl bg-surface2 p-3">
              <span className="block text-[0.8rem] text-muted">{label}</span>
              <b className="text-[1.25rem]">{pct}</b>
              <span className="block text-[0.75rem] text-muted">{s.goal} {goal}</span>
            </li>
          ))}
        </ul>
      </Box>
    </div>
  );
}

function Journal({ t }: { t: PreviewText }) {
  const s = t.journal;
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3"><Chips items={s.filters} /><Off variant="primary">{s.add}</Off></div>
      <p className="m-0 text-[0.9rem] text-muted">{s.note}</p>
      {s.days.map(([day, entries]) => (
        <Box key={day} title={day}>
          <ul className="m-0 grid list-none gap-0 p-0">
            {entries.map(([time, title, detail, tag]) => (
              <li key={time + title} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-3 last:border-0">
                <span className="w-12 font-mono text-[0.85rem] text-muted">{time}</span>
                <span className="min-w-0 flex-1"><b>{title}</b> <span className="text-[0.9rem] text-muted">· {detail}</span>{tag ? <span className="ml-2 rounded-full bg-surface2 px-2 py-0.5 text-[0.75rem] text-muted">#{tag}</span> : null}</span>
                <Off>{s.edit}</Off>
              </li>
            ))}
          </ul>
        </Box>
      ))}
    </div>
  );
}

function Reports({ t }: { t: PreviewText }) {
  const s = t.reports;
  return (
    <div className="grid gap-5">
      <Chips items={s.periods} />
      <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2 xl:grid-cols-4">
        {s.tiles.map(([k, v, note]) => (
          <li key={k} className="rounded-[18px] border border-border bg-surface p-4"><span className="text-[0.85rem] text-muted">{k}</span><b className="block text-[1.6rem]">{v}</b><span className="text-[0.8rem] text-muted">{note}</span></li>
        ))}
      </ul>
      <Box title={s.agpH}>
        <p className="-mt-2 mb-3 text-[0.9rem] text-muted">{s.agpP}</p>
        <svg viewBox="0 0 600 200" preserveAspectRatio="none" className="block h-[220px] w-full" aria-hidden="true">
          <path d="M0,150 C120,120 200,110 300,100 C400,60 480,80 600,140 L600,40 C480,10 400,0 300,40 C200,60 120,70 0,100 Z" fill="var(--chart-line)" opacity=".12" />
          <path d="M0,135 C120,110 200,100 300,90 C400,55 480,70 600,125 L600,70 C480,30 400,25 300,60 C200,75 120,85 0,115 Z" fill="var(--chart-line)" opacity=".25" />
          <path d="M0,125 C120,98 200,88 300,76 C400,42 480,52 600,98" fill="none" stroke="var(--chart-line)" strokeWidth="3" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className="mt-2 flex flex-wrap gap-4 text-[0.85rem] text-muted">{s.legend.map((l) => <span key={l}>{l}</span>)}</div>
      </Box>
      <Box title={s.dailyH}>
        <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4 lg:grid-cols-7">
          {s.days.map((d, i) => (
            <li key={d} className="rounded-xl bg-surface2 p-2">
              <span className="text-[0.8rem] font-semibold text-muted">{d}</span>
              <svg viewBox="0 0 100 40" className="block h-10 w-full" aria-hidden="true"><path d={`M0,${20 + (i % 3) * 4} C25,${10 + i} 50,${30 - i} 75,${18 + (i % 2) * 6} L100,${22 - i}`} fill="none" stroke="var(--chart-line)" strokeWidth="2" /></svg>
            </li>
          ))}
        </ul>
      </Box>
      <div className="grid gap-5 lg:grid-cols-2">
        <Box title={s.exportH}><div className="flex flex-wrap gap-2">{s.exports.map((e, i) => <Off key={e} variant={i === 0 ? 'primary' : 'secondary'}>{e}</Off>)}</div></Box>
        <Box title={s.visitH}>
          <p className="mt-0 text-[0.95rem]">{s.visitChange}</p>
          <b className="text-[0.9rem]">{s.questionsH}</b>
          <ul className="mb-3 mt-1 pl-5 text-[0.95rem]">{s.questions.map((q) => <li key={q}>{q}</li>)}</ul>
          <Off>{s.addQuestion}</Off>
        </Box>
      </div>
    </div>
  );
}

function Meals({ t }: { t: PreviewText }) {
  const s = t.meals;
  return (
    <div className="grid gap-5">
      <p className="m-0 text-muted">{s.intro}</p>
      <Box title={s.compareH}><Kv rows={s.compareRows.map(([k, a, b]) => [k ?? '', `${a} · ${b}`])} /></Box>
      <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2">
        {s.list.map(([name, meta, rise, peak, back]) => (
          <li key={name} className="flex gap-4 rounded-[18px] border border-border bg-surface p-4">
            <div className="grid h-20 w-20 shrink-0 place-items-center rounded-xl bg-surface2 text-center text-[0.7rem] text-muted">{s.photo}</div>
            <div className="min-w-0"><b>{name}</b><span className="block text-[0.85rem] text-muted">{meta}</span><span className="mt-1 block"><b className="text-warn">{rise} mg/dL</b> · {peak} · {s.back}: {back}</span></div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Alerts({ t }: { t: PreviewText }) {
  const s = t.alerts;
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3"><span className="text-muted">{s.forWhom}</span><Chips items={t.people} /></div>
      <p className="m-0 rounded-xl border border-warn bg-warn-bg p-4 text-[0.95rem]">{s.disclaimer}</p>
      {s.groups.map(([g, rules]) => (
        <Box key={g} title={g}>
          <ul className="m-0 grid list-none p-0">
            {rules.map(([name, desc, who, badge]) => (
              <li key={name} className="flex items-center justify-between gap-4 border-b border-border py-3 last:border-0">
                <div className="min-w-0">
                  <b>{name}</b>{badge ? <Badge tone="ok" className="ml-2">{s.free}</Badge> : null}
                  <span className="block text-[0.9rem] text-muted">{desc}</span>
                  <span className="block text-[0.8rem] text-muted">{who}</span>
                </div>
                <Toggle on />
              </li>
            ))}
          </ul>
        </Box>
      ))}
      <p className="m-0 text-[0.95rem] text-muted">{s.quiet}</p>
      <div className="grid gap-5 lg:grid-cols-2">
        <Box title={s.tgH}>
          <div className="rounded-2xl bg-info-bg p-4">
            <b className="block text-[1.1rem]">{s.tgMsg}</b>
            <span className="block text-[0.85rem] text-muted">{s.tgSub}</span>
            <span className="mt-1 block text-[0.85rem]">{s.tgNote}</span>
            <div className="mt-3 grid grid-cols-2 gap-2">{s.tgButtons.map((b) => <span key={b} className="rounded-lg bg-surface py-2 text-center text-[0.85rem] font-bold text-info">{b}</span>)}</div>
          </div>
          <div className="mt-3"><Off>{s.test}</Off></div>
        </Box>
        <Box title={s.channelsH}><Kv rows={s.channels} /></Box>
      </div>
      <Box title={s.historyH}>
        <ul className="m-0 grid list-none p-0">
          {s.history.map(([when, what, to, res]) => (
            <li key={when} className="flex flex-wrap justify-between gap-2 border-b border-border py-2.5 text-[0.9rem] last:border-0">
              <span><span className="font-mono text-muted">{when}</span> · <b>{what}</b></span>
              <span className="text-muted">{to} · {res}</span>
            </li>
          ))}
        </ul>
      </Box>
    </div>
  );
}

function Shifts({ t }: { t: PreviewText }) {
  const s = t.shifts;
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] bg-primary-soft p-4"><b>{s.now}</b><Off>{s.swap}</Off></div>
      <Box title={s.weekH}>
        {/* a horizontally scrollable table must be reachable by keyboard (WCAG 2.1.1, axe scrollable-region-focusable) */}
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={s.weekH}>
          <table className="w-full min-w-[520px] border-collapse text-[0.9rem]">
            <thead><tr><th className="p-2" />{s.days.map((d) => <th key={d} scope="col" className="p-2 text-muted">{d}</th>)}</tr></thead>
            <tbody>
              {s.rows.map(([label, who]) => (
                <tr key={label}><th scope="row" className="whitespace-nowrap p-2 text-left text-muted">{label}</th>{who.map((w, i) => <td key={i} className="p-1"><span className="block rounded-lg bg-surface2 px-2 py-1.5 text-center font-semibold">{w}</span></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </Box>
      <div className="grid gap-5 lg:grid-cols-2">
        <Box title={s.escH}>
          <ol className="m-0 grid list-none gap-2 p-0">
            {s.esc.map(([who, how], i) => (
              <li key={who}>
                {i > 0 ? <span className="mb-2 block pl-10 text-[0.8rem] text-muted">↓ {s.after}</span> : null}
                <div className="flex items-center gap-3"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary font-bold text-primary-foreground">{i + 1}</span><span><b>{who}</b><span className="block text-[0.85rem] text-muted">{how}</span></span></div>
              </li>
            ))}
          </ol>
        </Box>
        <Box title={s.nightH}><p className="mt-0">{s.night}</p><p className="mb-0 text-[0.9rem] text-muted">{s.nightTo}</p></Box>
      </div>
    </div>
  );
}

function Share({ t }: { t: PreviewText }) {
  const s = t.share;
  return (
    <div className="grid gap-5">
      <Box title={s.newH}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {s.fields.map(([k, v]) => (
            <label key={k} className="grid gap-1 text-[0.85rem] font-semibold text-muted">{k}<input disabled value={v} readOnly className="min-h-[44px] rounded-[10px] border border-input-border bg-surface2 px-3 text-base font-normal text-foreground" /></label>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3"><Off variant="primary">{s.create}</Off><span className="text-[0.85rem] text-muted">{s.pin} · {s.createNote}</span></div>
      </Box>
      <Box>
        <ul className="m-0 grid list-none p-0">
          {s.links.map(([name, meta, token, pin]) => (
            <li key={name} className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-3 last:border-0">
              <div className="min-w-0"><b>{name}</b> <span className="text-[0.8rem] text-muted">· {pin}</span><span className="block text-[0.85rem] text-muted">{meta}</span><code className="block truncate text-[0.8rem]">{token}</code></div>
              <div className="flex flex-wrap gap-2">{s.linkActions.map((a, i) => <Off key={a} variant={i === 2 ? 'outlineDanger' : 'secondary'}>{a}</Off>)}</div>
            </li>
          ))}
        </ul>
      </Box>
      <Box title={s.rolesH} action={<Off>{s.invite}</Off>}>
        {/* a horizontally scrollable table must be reachable by keyboard (WCAG 2.1.1, axe scrollable-region-focusable) */}
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={s.rolesH}>
          <table className="w-full min-w-[460px] border-collapse text-[0.9rem]">
            <thead><tr><th className="p-2" />{s.roleCols.map((c) => <th key={c} scope="col" className="p-2 text-muted">{c}</th>)}</tr></thead>
            <tbody>
              {s.roles.map(([name, perms]) => (
                <tr key={name} className="border-t border-border"><th scope="row" className="p-2 text-left">{name}</th>{perms.map((p, i) => <td key={i} className="p-2 text-center">{p ? <Check aria-label="✓" className="mx-auto h-4 w-4 text-ok" /> : <span className="text-muted">–</span>}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </Box>
    </div>
  );
}

function School({ t }: { t: PreviewText }) {
  const s = t.school;
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
      <Box action={<Off variant="primary">{s.print}</Off>}>
        <div className="flex flex-wrap items-start gap-4">
          <QrBox label={s.qr} />
          <div className="min-w-0 flex-1"><b className="text-[1.25rem]">{s.name}</b><span className="block text-muted">{s.meta}</span><span className="mt-2 block text-[0.9rem]">{s.qr}</span></div>
        </div>
        <div className="mt-4"><Kv rows={s.rows} /></div>
        <p className="mb-0 mt-3 text-[0.8rem] text-muted">{s.footnote}</p>
      </Box>
      <Box title={s.teacherH}>
        <div className="rounded-2xl bg-ok-bg p-4 text-center">
          <span className="text-[0.85rem] text-muted">{t.people[0]} · {t.ago[0]}</span>
          <b className="block text-[2.5rem] text-ok">142 ↗</b>
          <span className="font-semibold">{s.teacherOk}</span>
        </div>
        <p className="mb-0 mt-3 text-[0.85rem] text-muted">{s.teacherNote}</p>
      </Box>
    </div>
  );
}

function Ice({ t }: { t: PreviewText }) {
  const s = t.ice;
  return (
    <div className="grid gap-5">
      <p className="m-0 text-muted">{s.intro}</p>
      <div className="max-w-[560px] overflow-hidden rounded-[18px] border-2 border-[#A3182A] bg-surface">
        <div className="flex flex-wrap justify-between gap-2 bg-[#A3182A] px-5 py-3 font-bold text-white"><span>{s.head}</span><span>{s.now}</span></div>
        <div className="p-5">
          <b className="text-[1.25rem]">{s.name}</b><span className="mb-4 block text-muted">{s.meta}</span>
          <Kv rows={s.rows} />
          <div className="mt-4 flex items-center gap-4"><QrBox label="QR" /><code className="break-all text-[0.8rem] text-muted">glucohost.eu/ice/Qp7Zr2Kx9mWc4Tn8</code></div>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">{s.actions.map((a) => <Off key={a}>{a}</Off>)}</div>
      <p className="m-0 text-[0.85rem] text-muted">{s.note}</p>
    </div>
  );
}

function Meds({ t }: { t: PreviewText }) {
  const s = t.meds;
  return (
    <div className="grid gap-5">
      <div><Off variant="primary">{s.add}</Off></div>
      <Box title={s.medsH}>
        <ul className="m-0 grid list-none p-0">
          {s.meds.map(([name, when, rem, done]) => (
            <li key={when} className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-3 last:border-0">
              <span className="flex items-center gap-3">
                <span className={cn('grid h-7 w-7 place-items-center rounded-full', done === '1' ? 'bg-ok text-white' : 'border-2 border-border')}>{done === '1' ? <Check aria-hidden="true" className="h-4 w-4" /> : null}</span>
                <span><b>{name}</b><span className="block text-[0.85rem] text-muted">{when}</span></span>
              </span>
              <span className="flex items-center gap-3 text-[0.85rem] text-muted">{rem}{done === '1' ? null : <Off>{s.mark}</Off>}</span>
            </li>
          ))}
        </ul>
      </Box>
      <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-3">
        {s.tiles.map(([k, v, note]) => <li key={k} className="rounded-[18px] border border-border bg-surface p-4"><span className="text-[0.85rem] text-muted">{k}</span><b className="block text-[1.6rem]">{v}</b><span className="text-[0.8rem] text-muted">{note}</span></li>)}
      </ul>
    </div>
  );
}

function Modes({ t }: { t: PreviewText }) {
  return (
    <Box>
      <ul className="m-0 grid list-none p-0">
        {t.modes.list.map(([name, desc, on]) => (
          <li key={name} className="flex items-center justify-between gap-4 border-b border-border py-4 last:border-0">
            <span className="min-w-0"><b>{name}</b><span className="block text-[0.9rem] text-muted">{desc}</span></span>
            <Toggle on={on === '1'} />
          </li>
        ))}
      </ul>
    </Box>
  );
}

function Sources({ t }: { t: PreviewText }) {
  const s = t.sources;
  return (
    <div className="grid gap-5">
      <section className="rounded-[18px] border border-bad bg-bad-bg p-5">
        <h2 className="m-0 text-[1.05rem] text-bad">{s.errH}</h2>
        <p className="mb-2 mt-1">{s.errP}</p>
        <ol className="m-0 pl-5">{s.steps.map((x) => <li key={x}>{x}</li>)}</ol>
        <div className="mt-3"><Off variant="primary">{s.retry}</Off></div>
      </section>
      <Box>
        <ul className="m-0 grid list-none p-0">
          {s.list.map(([src, status, ok], i) => (
            <li key={i} className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-3 last:border-0">
              <span><b>{t.people[i]}</b> <span className="text-muted">· {src}</span></span>
              <span className="flex items-center gap-3"><Badge tone={ok === 'ok' ? 'ok' : 'bad'}>{status}</Badge><Off>{s.change}</Off></span>
            </li>
          ))}
        </ul>
      </Box>
      <Box title={s.qrH}>
        <div className="flex flex-wrap items-start gap-5">
          <QrBox label={s.qrH} />
          <div className="min-w-0 flex-1"><p className="mt-0">{s.qrP}</p><Kv rows={s.qrRows} /><p className="mb-0 mt-3 text-[0.85rem] text-muted">{s.qrHint}</p></div>
        </div>
      </Box>
    </div>
  );
}

function Gear({ t }: { t: PreviewText }) {
  const s = t.gear;
  return (
    <div className="grid gap-5">
      <Chips items={t.people} />
      <Box title={t.today.gearH}><Kv rows={t.today.gear} /></Box>
      <Box title={s.suppliesH} action={<Off>{s.addDelivery}</Off>}><Kv rows={s.supplies} /></Box>
      <p className="m-0 rounded-xl bg-surface2 p-4 text-[0.95rem]">{s.rx} <b>{s.rxNext}</b></p>
    </div>
  );
}

function Integrations({ t }: { t: PreviewText }) {
  return (
    <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2">
      {t.integrations.list.map(([name, desc, cta]) => (
        <li key={name} className="flex flex-col gap-2 rounded-[18px] border border-border bg-surface p-5">
          <b>{name}</b><span className="text-[0.9rem] text-muted">{desc}</span><span className="mt-auto pt-1"><Off>{cta}</Off></span>
        </li>
      ))}
    </ul>
  );
}

export const PREVIEW_SCREENS = {
  today: Today,
  journal: Journal,
  reports: Reports,
  meals: Meals,
  alerts: Alerts,
  shifts: Shifts,
  share: Share,
  school: School,
  ice: Ice,
  meds: Meds,
  modes: Modes,
  sources: Sources,
  gear: Gear,
  integrations: Integrations,
} as const;

export type PreviewScreen = keyof typeof PREVIEW_SCREENS;

export function isPreviewScreen(x: string | undefined): x is PreviewScreen {
  return !!x && Object.prototype.hasOwnProperty.call(PREVIEW_SCREENS, x);
}
