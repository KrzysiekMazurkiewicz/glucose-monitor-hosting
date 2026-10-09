import { ArrowDown, Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ProblemDetails, ShiftCellDto, ShiftsDto, ShiftsInput, ShiftSlot } from '@/api/types';
import { useLive } from '@/components/Live';
import { MedicalNotice } from '@/components/MedicalNotice';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useEntitlements } from '@/features/entitlements/useEntitlements';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { Switch } from './AlertsPage';
import { rowsOf } from './billingModel';
import { useAccountMe } from './hooks';
import { personName } from './model';
import { shiftsText, type ShiftsText } from './shiftsText';
import { fill } from './text';

/*
 * Opieka › Dyżury – GET/PUT /v1/me/shifts, PUT /v1/me/shifts/override. The weekly schedule of the account's
 * alarm recipients (day / night), a swap for one shift, the escalation (on call first, everyone after N minutes
 * without “On it”) and the night report. The backend routes the alarms; this page only edits the schedule.
 * The person on call takes an alarm over only on an URGENT channel (push, SMS, Telegram): a recipient with only an e-mail can be on the
 * schedule but does not take the alarm over, so the texts (shiftsText.ts) say so and the alarm then goes to everyone at once.
 */

const card = 'flex min-w-0 flex-col rounded-xl border border-border bg-surface';
const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);
const ESCALATE = [5, 10, 15, 20, 30];
const weekdayOf = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
/** today's date (YYYY-MM-DD) in the account's time zone */
function localDay(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function ShiftsPage() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const S = shiftsText(lang);
  const api = useApi();
  const me = useAccountMe();
  const ent = useEntitlements(me.data);
  const data = useAsync<ShiftsDto>((signal) => api.getShifts({ signal }), [api]);
  const [override, setOverride] = useState<ShiftsDto | null>(null);
  const d = override ?? data.data;
  // the schedule is made of recipients of any channel (Telegram, SMS, push, e-mail – P15): Telegram is not required; only push, SMS and Telegram take an alarm over (e-mail is not urgent)
  const ready = !!d && d.recipients.length > 0;
  // people whose plan has no On-call screen: the backend leaves their alarms out of the schedule (to everyone at once – owner's decision 9.10.2026)
  const outside = rowsOf(me.data).flatMap((r) => (r.instance && !ent.personAllows(r.sub.id, 'shifts') ? [personName(r.instance.subdomain)] : []));

  return (
    <AccountShell current="shifts" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="shifts">
        <div className="flex flex-col gap-1">
          <span className="text-[0.8rem] text-muted">{S.kicker}</span>
          <PageHeading title={S.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
          <p className="m-0 max-w-[720px] text-[0.9rem] leading-relaxed text-muted">{S.lead}</p>
        </div>
        <MedicalNotice />
        {data.status === 'error' && !d ? <ProblemAlert problem={data.error} onRetry={data.reload} /> : null}
        {!d && data.status === 'loading' ? <Skeleton className="h-96 w-full rounded-xl" /> : null}
        {d && !ready ? (
          <section className={cn(card, 'items-start gap-2 p-6')} data-testid="shifts-need-telegram">
            <h2 className="m-0 text-[1.05rem] font-bold">{S.needTelegramH}</h2>
            <p className="m-0 text-muted">{S.needTelegramP}</p>
            <Link to="/dashboard/alerts" className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'mt-2 no-underline')}>{S.goAlerts}</Link>
          </section>
        ) : null}
        {d && ready && outside.length ? <p className="m-0 rounded-xl border border-warn bg-warn-bg px-4 py-3 text-[0.9rem]" role="note" data-testid="shifts-no-plan">{fill(S.noPlan, { names: outside.join(', ') })}</p> : null}
        {d && ready ? <Board d={d} S={S} lang={lang} onSaved={setOverride} /> : null}
      </div>
    </AccountShell>
  );
}

function useSave(onSaved: (x: ShiftsDto) => void) {
  const { toast } = useLive();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  async function run(fn: () => Promise<ShiftsDto>, msg: string) {
    setBusy(true);
    setProblem(null);
    try {
      onSaved(await fn());
      toast(msg);
      return true;
    } catch (e) {
      setProblem(toProblem(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, problem, run };
}

function Board({ d, S, lang, onSaved }: { d: ShiftsDto; S: ShiftsText; lang: string; onSaved: (x: ShiftsDto) => void }) {
  const api = useApi();
  const { busy, problem, run } = useSave(onSaved);
  const put = (b: ShiftsInput) => void run(() => api.updateShifts(b), S.saved);
  return (
    <>
      <NowBanner d={d} S={S} lang={lang} onSaved={onSaved} />
      <section className={cn(card, 'gap-2 p-5 sm:flex-row sm:items-center sm:justify-between')} data-testid="shifts-enabled">
        <div className="min-w-0">
          <b className="block">{S.enabledLabel}</b>
          <span className="text-[0.85rem] text-muted">{d.enabled ? S.enabledOn : S.enabledOff}</span>
        </div>
        <Switch on={d.enabled} label={S.enabledLabel} disabled={busy} onChange={(v) => put({ enabled: v })} testId="shifts-switch" />
      </section>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      <Week key={JSON.stringify(d.week)} d={d} S={S} onSaved={onSaved} />
      <div className="grid gap-5 lg:grid-cols-2">
        <section className={cn(card, 'gap-4 p-5 sm:p-6')} aria-labelledby="shifts-esc-h" data-testid="shifts-escalation">
          <h2 id="shifts-esc-h" className="m-0 text-[1.1rem] font-bold">{S.escH}</h2>
          <ol className="m-0 grid list-none gap-2 p-0">
            <li className="flex items-start gap-3">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary font-bold text-primary-foreground">1</span>
              <span><b>{S.esc1}</b><span className="block text-[0.85rem] text-muted">{S.esc1Hint}</span></span>
            </li>
            <li className="flex items-center gap-2 pl-10 text-[0.85rem] text-muted">
              <ArrowDown aria-hidden="true" className="h-4 w-4" />
              <label className="flex items-center gap-2">{S.escAfter}
                <Select value={String(d.escalateMin)} disabled={busy} onChange={(e) => put({ escalateMin: Number(e.target.value) })} className="h-8 w-auto text-[0.85rem]" data-testid="shifts-escalate">
                  {[...new Set([...ESCALATE, d.escalateMin])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{fill(S.escMin, { n })}</option>)}
                </Select>
              </label>
            </li>
            <li className="flex items-start gap-3">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary font-bold text-primary-foreground">2</span>
              <span><b>{S.esc2}</b><span className="block text-[0.85rem] text-muted">{S.esc2Hint}</span></span>
            </li>
          </ol>
          <div className="flex items-start gap-3 border-t border-border pt-3">
            <Switch on={d.urgentAll} label={S.urgentAll} disabled={busy} onChange={(v) => put({ urgentAll: v })} testId="shifts-urgent" />
            <span className="min-w-0 text-[0.9rem]"><b className="block">{S.urgentAll}</b><span className="text-[0.8rem] text-muted">{S.urgentAllHint}</span></span>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3 text-[0.85rem]">
            <b className="w-full text-[0.85rem]">{S.hoursH}</b>
            <label className="flex items-center gap-2"><Sun aria-hidden="true" className="h-4 w-4 text-muted" />{S.dayFrom}
              <Select value={d.dayStart} disabled={busy} onChange={(e) => put({ dayStart: e.target.value })} className="h-8 w-auto text-[0.85rem]" data-testid="shifts-day-start">
                {[...new Set([...HOURS, d.dayStart])].sort().filter((h) => h < d.nightStart).map((h) => <option key={h} value={h}>{h}</option>)}
              </Select>
            </label>
            <label className="flex items-center gap-2"><Moon aria-hidden="true" className="h-4 w-4 text-muted" />{S.nightFrom}
              <Select value={d.nightStart} disabled={busy} onChange={(e) => put({ nightStart: e.target.value })} className="h-8 w-auto text-[0.85rem]" data-testid="shifts-night-start">
                {[...new Set([...HOURS, d.nightStart])].sort().filter((h) => h > d.dayStart).map((h) => <option key={h} value={h}>{h}</option>)}
              </Select>
            </label>
            <span className="text-[0.8rem] text-muted">{fill(S.tz, { tz: d.timeZone })}</span>
          </div>
        </section>
        <Report d={d} S={S} lang={lang} busy={busy} onToggle={(v) => put({ nightReport: v })} />
      </div>
      <p className="m-0 text-[0.8rem] text-muted">{S.note}</p>
    </>
  );
}

/* ------------------------------------------------------------------ who is on call now + swap */

function NowBanner({ d, S, lang, onSaved }: { d: ShiftsDto; S: ShiftsText; lang: string; onSaved: (x: ShiftsDto) => void }) {
  const api = useApi();
  const { busy, problem, run } = useSave(onSaved);
  const [open, setOpen] = useState(false);
  const [slot, setSlot] = useState<'now' | 'next'>('now');
  const [who, setWho] = useState(d.recipients[0]?.id ?? '');
  const name = (id: string | null) => d.recipients.find((r) => r.id === id)?.name ?? null;
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', timeZone: d.timeZone });
  const when = (c: ShiftCellDto) => `${c.slot === 'day' ? S.slotDay : S.slotNight}, ${S.dayNames[weekdayOf(c.day)]}`;
  const target = slot === 'now' ? d.now : d.next;
  const nowName = name(d.now.recipientId);
  const nextName = name(d.next.recipientId);
  return (
    <section className="flex flex-col gap-3 rounded-xl bg-primary-soft p-4 sm:p-5" data-testid="shifts-now" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-[1.05rem] font-bold">
          {nowName ? fill(S.nowOn, { name: nowName, time: time.format(Date.parse(d.now.until)) }) : fill(S.nowAll, { time: time.format(Date.parse(d.now.until)) })}
          {d.now.overridden ? <span className="ml-2 rounded-full bg-surface px-2 py-0.5 align-middle text-[0.7rem] font-bold uppercase text-primary">{S.swapped}</span> : null}
          {' '}<span className="font-semibold">{nextName ? fill(S.thenOn, { name: nextName }) : S.thenAll}</span>
        </p>
        <Button variant="secondary" size="sm" onClick={() => setOpen((x) => !x)} aria-expanded={open} data-testid="shifts-swap">{S.swap}</Button>
      </div>
      {open ? (
        <form className="flex flex-wrap items-end gap-3 border-t border-border/60 pt-3" onSubmit={(e) => { e.preventDefault(); void run(() => api.setShiftOverride({ day: target.day, slot: target.slot, recipientId: who }), S.swapDone).then((ok) => ok && setOpen(false)); }} aria-label={S.swapH} data-testid="shifts-swap-form">
          <label className="grid gap-1 text-[0.8rem] font-semibold">{S.swapSlot}
            <Select value={slot} onChange={(e) => setSlot(e.target.value as 'now' | 'next')} className="h-9 w-auto">
              <option value="now">{fill(S.slotNow, { when: when(d.now) })}</option>
              <option value="next">{fill(S.slotNext, { when: when(d.next) })}</option>
            </Select>
          </label>
          <label className="grid gap-1 text-[0.8rem] font-semibold">{S.swapWho}
            <Select value={who} onChange={(e) => setWho(e.target.value)} className="h-9 w-auto" data-testid="shifts-swap-who">
              {d.recipients.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </label>
          <Button type="submit" size="sm" disabled={busy || !who} data-testid="shifts-swap-save">{S.swapSave}</Button>
          {target.overridden ? (
            <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void run(() => api.setShiftOverride({ day: target.day, slot: target.slot, recipientId: null }), S.swapUndone).then((ok) => ok && setOpen(false))} data-testid="shifts-swap-undo">{S.swapUndo}</Button>
          ) : null}
        </form>
      ) : null}
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </section>
  );
}

/* ------------------------------------------------------------------ the weekly grid */

function Week({ d, S, onSaved }: { d: ShiftsDto; S: ShiftsText; onSaved: (x: ShiftsDto) => void }) {
  const api = useApi();
  const { busy, problem, run } = useSave(onSaved);
  const [week, setWeek] = useState(d.week);
  const dirty = JSON.stringify(week) !== JSON.stringify(d.week);
  const today = weekdayOf(localDay(d.timeZone));
  const setCell = (i: number, slot: ShiftSlot, v: string) => setWeek((w) => w.map((x, j) => (j === i ? { ...x, [slot]: v || null } : x)));
  const rows: [ShiftSlot, string][] = [['day', fill(S.dayRow, { from: d.dayStart, to: d.nightStart })], ['night', fill(S.nightRow, { from: d.nightStart, to: d.dayStart })]];
  return (
    <section className={cn(card, 'gap-3 p-5 sm:p-6')} aria-labelledby="shifts-week-h" data-testid="shifts-week">
      <h2 id="shifts-week-h" className="m-0 text-[1.1rem] font-bold">{S.weekH}</h2>
      {/* a horizontally scrollable table must be reachable by keyboard (WCAG 2.1.1, axe scrollable-region-focusable) */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={S.weekH}>
        <table className="w-full min-w-[720px] border-collapse text-[0.85rem]">
          <thead>
            <tr>
              <th className="p-2" />
              {S.days.map((day, i) => (
                <th key={day} scope="col" className={cn('p-2 font-semibold text-muted', i === today && 'text-primary')}>
                  {day}{i === today ? <span className="block text-[0.7rem] font-bold uppercase">{S.today}</span> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([slot, label]) => (
              <tr key={slot}>
                <th scope="row" className="whitespace-nowrap p-2 text-left font-semibold text-muted">{label}</th>
                {week.map((w, i) => (
                  <td key={i} className={cn('p-1', i === today && 'rounded-lg bg-primary-soft/60')}>
                    <Select
                      aria-label={fill(S.cellLabel, { slot: slot === 'day' ? S.slotDay : S.slotNight, day: S.dayNames[i]! })}
                      value={w[slot] ?? ''}
                      onChange={(e) => setCell(i, slot, e.target.value)}
                      className={cn('h-9 w-full min-w-0 px-2 text-[0.85rem] font-semibold', !w[slot] && 'text-muted')}
                      data-testid={`shifts-cell-${slot}-${i}`}
                    >
                      <option value="">{S.everyone}</option>
                      {d.recipients.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </Select>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="m-0 text-[0.8rem] text-muted">{S.weekHint}</p>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      <Button className="self-start" disabled={!dirty || busy} onClick={() => void run(() => api.updateShifts({ week }), S.weekSaved)} data-testid="shifts-save-week">{busy ? S.savingWeek : S.saveWeek}</Button>
    </section>
  );
}

/* ------------------------------------------------------------------ night report */

function Report({ d, S, lang, busy, onToggle }: { d: ShiftsDto; S: ShiftsText; lang: string; busy: boolean; onToggle: (v: boolean) => void }) {
  const when = new Intl.DateTimeFormat(lang, { weekday: 'long', hour: '2-digit', minute: '2-digit', timeZone: d.timeZone });
  return (
    <section className={cn(card, 'gap-3 p-5 sm:p-6')} aria-labelledby="shifts-report-h" data-testid="shifts-report">
      <div className="flex items-center justify-between gap-3">
        <h2 id="shifts-report-h" className="m-0 text-[1.1rem] font-bold">{S.reportH}</h2>
        <Switch on={d.nightReport} label={S.reportLabel} disabled={busy} onChange={onToggle} testId="shifts-report-switch" />
      </div>
      <p className="m-0 text-[0.85rem] text-muted">{d.nightReport ? S.reportOn : S.reportOff}</p>
      {d.nightReport ? (
        d.lastReport ? (
          <div className="rounded-xl bg-surface2 p-4" data-testid="shifts-last-report">
            <span className="block text-[0.75rem] font-semibold uppercase tracking-[0.04em] text-muted">{fill(S.reportLast, { when: when.format(Date.parse(d.lastReport.at)) })}</span>
            {d.lastReport.items.map((x) => (
              <div key={x.person} className="mt-2">
                <b className="block">{x.person}</b>
                {x.lines.map((l) => <p key={l} className="m-0 text-[0.9rem]">{l}</p>)}
              </div>
            ))}
          </div>
        ) : <p className="m-0 text-[0.85rem]">{S.reportNone}</p>
      ) : null}
    </section>
  );
}
