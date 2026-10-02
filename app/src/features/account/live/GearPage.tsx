import { BatteryLow, PackagePlus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { GearDto, GearListDto, ProblemDetails, SupplyDto, SupplyItem } from '@/api/types';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { gearText, SENSOR_PRESETS, type GearText } from './gearText';
import { useAccountMe, useNow } from './hooks';
import { PersonPicker, usePerson } from './PersonPicker';
import { fill } from './text';

/*
 * Konfiguracja › Sprzęt i zapasy – GET /v1/me/gear, PUT /v1/me/gear/item, POST /v1/me/gear/delivery,
 * PUT /v1/me/gear/reminder. How many days the sensor / infusion set / reservoir have left (from Nightscout) and the
 * batteries, then the supplies at home with how long they last, the e-mail reminder before they run out and the
 * recent changes (deliveries, changes Nightscout recorded, corrections).
 */

const DAY = 86_400_000;
const ITEMS: SupplyItem[] = ['sensor', 'site', 'reservoir'];
const REMINDER_DAYS = [3, 5, 7, 10, 14, 21, 30] as const;
const card = 'flex min-w-0 flex-col rounded-[18px] border border-border bg-surface';

const plural = (forms: Record<string, string>, n: number, lang: string) => fill(forms[new Intl.PluralRules(lang).select(n)] ?? forms.other!, { n });
const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

interface Row { key: string; label: string; sub?: string | null; value: string; note: string | null; fill: number | null; warn: boolean }

/** the devices card: sensor / site with "day n of m" and when it ends, insulin left, batteries */
function deviceRows(g: GearDto, now: number, lang: string, G: GearText): Row[] {
  const d = g.device;
  if (!d) return [];
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' });
  const weekday = new Intl.DateTimeFormat(lang, { weekday: 'long' });
  const life = (i: SupplyItem) => g.items.find((x) => x.item === i)!;
  const rows: Row[] = [];
  const dayN = (at: number) => Math.floor((now - at) / DAY) + 1;
  const today = startOfDay(now);
  const relDay = (t: number) => Math.round((startOfDay(t) - today) / DAY);
  if (d.sensorStartedAt) {
    const s = life('sensor');
    const due = d.sensorStartedAt + s.lifeDays * DAY;
    const rel = relDay(due);
    const note = due <= now ? fill(G.overdue, { date: date.format(due) }) : rel === 0 ? fill(G.endsToday, { time: time.format(due) }) : rel === 1 ? fill(G.endsTomorrow, { time: time.format(due) }) : fill(G.endsOn, { date: date.format(due) });
    rows.push({ key: 'sensor', label: G.rows.sensor, sub: s.model, value: fill(G.dayOf, { n: Math.min(dayN(d.sensorStartedAt), 999), m: s.lifeDays }), note, fill: Math.min(100, ((now - d.sensorStartedAt) / (s.lifeDays * DAY)) * 100), warn: due - now < DAY });
  }
  if (d.siteChangedAt) {
    const s = life('site');
    const due = d.siteChangedAt + s.lifeDays * DAY;
    const rel = relDay(due);
    const note = due <= now ? G.swapOverdue : rel === 0 ? G.swapToday : rel === 1 ? G.swapTomorrow : fill(G.swapOn, { day: weekday.format(due), date: date.format(due) });
    rows.push({ key: 'site', label: G.rows.site, value: fill(G.dayOf, { n: Math.min(dayN(d.siteChangedAt), 999), m: s.lifeDays }), note, fill: Math.min(100, ((now - d.siteChangedAt) / (s.lifeDays * DAY)) * 100), warn: due <= now });
  }
  if (d.pumpReservoir !== null) {
    const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(d.pumpReservoir);
    rows.push({ key: 'reservoir', label: G.rows.reservoir, value: fill(G.units, { n: num }), note: d.insulinChangedAt ? fill(G.changedOn, { date: date.format(d.insulinChangedAt) }) : null, fill: Math.min(100, (d.pumpReservoir / 200) * 100), warn: d.pumpReservoir < 20 });
  }
  if (d.pumpBattery !== null) rows.push({ key: 'pump', label: G.rows.pump, value: `${d.pumpBattery}%`, note: d.pumpBattery < 20 ? G.lowBattery : null, fill: d.pumpBattery, warn: d.pumpBattery < 20 });
  if (d.uploaderBattery !== null) rows.push({ key: 'phone', label: G.rows.phone, value: `${d.uploaderBattery}%`, note: d.uploaderBattery < 20 ? G.charge : null, fill: d.uploaderBattery, warn: d.uploaderBattery < 20 });
  return rows;
}

export function GearPage() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const G = gearText(lang);
  const api = useApi();
  const me = useAccountMe();
  const now = useNow(60_000);
  const { rows, picked, pick } = usePerson(me.data);
  const list = useAsync<GearListDto>((signal) => api.listGear({ signal }), [api]);
  const [override, setOverride] = useState<GearDto | null>(null);
  const [edit, setEdit] = useState<SupplyItem | null>(null);
  const [delivery, setDelivery] = useState(false);
  const items = list.data?.items ?? [];
  const fromList = items.find((x) => x.subscriptionId === picked?.sub.id) ?? items[0] ?? null;
  // the answer of a save is the fresh state of that person – shown at once, the list catches up on reload
  const g = override && override.subscriptionId === fromList?.subscriptionId ? override : fromList;
  const saved = (x: GearDto) => { setOverride(x); list.reload(); };

  return (
    <AccountShell current="gear" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="gear">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-[0.8rem] text-muted">{G.kicker}</span>
            <PageHeading title={G.title} className="!m-0 text-[2rem] font-extrabold tracking-[-0.035em]" />
            <p className="m-0 max-w-[720px] text-[0.9rem] leading-relaxed text-muted">{G.lead}</p>
          </div>
          <PersonPicker label={G.person} rows={rows} picked={picked} pick={pick} />
        </div>
        {list.status === 'error' && !list.data ? <ProblemAlert problem={list.error} onRetry={list.reload} /> : null}
        {!list.data && list.status === 'loading' ? <><Skeleton className="h-56 w-full rounded-[18px]" /><Skeleton className="h-48 w-full rounded-[18px]" /></> : null}
        {list.data && !g ? (
          <section className={cn(card, 'gap-2 p-6')} data-testid="gear-empty"><h2 className="m-0 text-[1.05rem] font-bold">{G.emptyH}</h2><p className="m-0 text-muted">{G.emptyP}</p></section>
        ) : null}
        {g ? (
          <>
            <Devices g={g} now={now} lang={lang} G={G} />
            <Supplies g={g} now={now} lang={lang} G={G} onEdit={setEdit} onDelivery={() => setDelivery(true)} />
            <Reminder g={g} now={now} lang={lang} G={G} onSaved={saved} />
            {g.log.length ? <History g={g} lang={lang} G={G} /> : null}
            <p className="m-0 max-w-[820px] text-[0.75rem] leading-relaxed text-muted">{G.method}</p>
          </>
        ) : null}
      </div>
      {g && edit ? <ItemDialog g={g} item={edit} lang={lang} G={G} onClose={() => setEdit(null)} onSaved={(x) => { setEdit(null); saved(x); }} /> : null}
      {g && delivery ? <DeliveryDialog g={g} G={G} onClose={() => setDelivery(false)} onSaved={(x) => { setDelivery(false); saved(x); }} /> : null}
    </AccountShell>
  );
}

/* ------------------------------------------------------------------ devices */

function Devices({ g, now, lang, G }: { g: GearDto; now: number; lang: string; G: GearText }) {
  const rows = deviceRows(g, now, lang, G);
  const time = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="gear-dev-h" data-testid="gear-devices">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="gear-dev-h" className="m-0 text-[1.1rem] font-bold">{G.deviceH}</h2>
        {g.fetchedAt ? <span className="text-[0.75rem] text-muted">{fill(G.updated, { time: time.format(Date.parse(g.fetchedAt)) })}</span> : null}
      </div>
      {!g.running ? <p className="m-0 mb-3 rounded-xl bg-surface2 px-3.5 py-2.5 text-[0.8rem] text-muted">{G.notRunning}</p> : null}
      {rows.length ? (
        <dl className="m-0 grid gap-0">
          {rows.map((r) => (
            <div key={r.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-border py-3.5 first:pt-0 last:border-0 last:pb-0" data-testid={`gear-dev-${r.key}`}>
              <dt className="flex min-w-0 flex-[1_1_200px] flex-col gap-1.5">
                <span className="text-muted">{r.label}{r.sub ? <span className="font-semibold text-foreground"> · {r.sub}</span> : null}</span>
                {r.fill !== null ? (
                  <span aria-hidden="true" className="block h-1.5 w-full max-w-[260px] overflow-hidden rounded-full bg-surface2">
                    <span className={cn('block h-full rounded-full', r.warn ? 'bg-[#E39A2E]' : 'bg-primary')} style={{ width: `${Math.max(3, r.fill)}%` }} />
                  </span>
                ) : null}
              </dt>
              <dd className="m-0 ml-auto text-right">
                <span className="block text-[1.05rem] font-bold">{r.value}</span>
                {r.note ? <span className={cn('flex items-center justify-end gap-1 text-[0.85rem]', r.warn ? 'font-semibold text-[#8A4F06] dark:text-[#F2B45A]' : 'text-muted')}>{r.warn && (r.key === 'phone' || r.key === 'pump') ? <BatteryLow aria-hidden="true" className="h-4 w-4" /> : null}{r.note}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : <p className="m-0 text-[0.9rem] text-muted" data-testid="gear-dev-none">{G.deviceNone}</p>}
    </section>
  );
}

/* ------------------------------------------------------------------ supplies at home */

function supplyNote(s: SupplyDto, lang: string, G: GearText): string {
  if (s.count === null || s.runsOutAt === null) return G.notCountedHint;
  if (s.daysLeft === 0) return G.lastsOut;
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });
  return fill(G.lasts, { days: plural(G.days, s.daysLeft ?? 0, lang), date: date.format(s.runsOutAt) });
}

function Supplies({ g, lang, G, onEdit, onDelivery }: { g: GearDto; now: number; lang: string; G: GearText; onEdit: (i: SupplyItem) => void; onDelivery: () => void }) {
  return (
    <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="gear-sup-h" data-testid="gear-supplies">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="gear-sup-h" className="m-0 text-[1.1rem] font-bold">{G.suppliesH}</h2>
        <Button variant="secondary" size="sm" onClick={onDelivery} data-testid="gear-add-delivery"><PackagePlus aria-hidden="true" className="h-4 w-4" />{G.addDelivery}</Button>
      </div>
      <ul className="m-0 grid list-none gap-0 p-0">
        {g.items.map((s) => {
          const counted = s.count !== null;
          const low = counted && s.daysLeft !== null && s.daysLeft <= g.reminder.daysBefore;
          return (
            <li key={s.item} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-3.5 first:pt-0 last:border-0 last:pb-0" data-testid={`gear-supply-${s.item}`}>
              <span className="flex min-w-0 flex-[1_1_200px] flex-col gap-0.5">
                <span className="text-muted">{G.items[s.item]}{s.model ? <span className="font-semibold text-foreground"> · {s.model}</span> : null}</span>
                <span className="text-[0.75rem] text-muted">{fill(G.life, { days: plural(G.days, s.lifeDays, lang) })}</span>
              </span>
              <span className="ml-auto flex flex-col items-end text-right">
                <span className="flex items-center gap-2">
                  {low ? <span className="rounded-full bg-[#FBF0DE] px-2 py-0.5 text-[0.7rem] font-bold text-[#8A4F06] dark:bg-[#3A2E14] dark:text-[#F2B45A]">{G.low}</span> : null}
                  <span className="text-[1.05rem] font-bold">{counted ? fill(G.pcs, { n: s.count! }) : G.notCounted}</span>
                </span>
                <span className="text-[0.85rem] text-muted" data-testid="gear-supply-note">{supplyNote(s, lang, G)}</span>
              </span>
              <button type="button" onClick={() => onEdit(s.item)} className="h-9 rounded-[10px] border border-border bg-surface px-3.5 text-[0.8rem] font-semibold hover:bg-surface2" data-testid="gear-supply-edit">
                {counted ? G.edit : G.setCount}<span className="sr-only">: {G.items[s.item]}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ reminder */

function Reminder({ g, now, lang, G, onSaved }: { g: GearDto; now: number; lang: string; G: GearText; onSaved: (x: GearDto) => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const r = g.reminder;
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });

  async function save(enabled: boolean, daysBefore: number) {
    setBusy(true);
    setProblem(null);
    try {
      onSaved(await api.setSupplyReminder({ enabled, daysBefore }, g.subscriptionId));
      toast(G.reminderSaved);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  const text = !r.enabled ? G.reminderOff : !r.nextAt || !r.nextItem ? G.reminderNone : null;
  return (
    <section className="flex flex-col gap-3 rounded-[18px] bg-surface2 p-4 sm:p-5" aria-label={G.reminderLabel} data-testid="gear-reminder">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={r.enabled}
          aria-label={G.reminderLabel}
          disabled={busy}
          onClick={() => void save(!r.enabled, r.daysBefore)}
          className={cn('inline-flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition-colors disabled:opacity-60', r.enabled ? 'justify-end bg-primary' : 'justify-start bg-border')}
          data-testid="gear-reminder-toggle"
        >
          <span className="h-5 w-5 rounded-full bg-surface shadow" />
        </button>
        <p className="m-0 min-w-0 flex-[1_1_260px] text-[0.95rem]" data-testid="gear-reminder-text">
          {text ?? (
            <>
              {fill(G.reminderText, { days: plural(G.days, r.daysBefore, lang), item: G.itemGen[r.nextItem!] })}{' '}
              <b>{Date.parse(r.nextAt!) <= now ? G.reminderSoon : fill(G.reminderNext, { date: date.format(Date.parse(r.nextAt!)) })}</b>
            </>
          )}
        </p>
        <label className="flex items-center gap-2 text-[0.8rem] font-semibold">
          {G.reminderDays}
          <Select value={String(r.daysBefore)} disabled={busy || !r.enabled} onChange={(e) => void save(r.enabled, Number(e.target.value))} className="h-9 w-auto" data-testid="gear-reminder-days">
            {[...new Set([...REMINDER_DAYS, r.daysBefore])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{plural(G.days, n, lang)}</option>)}
          </Select>
        </label>
      </div>
      {problem ? <ProblemAlert problem={problem} className="!mb-0" /> : null}
    </section>
  );
}

/* ------------------------------------------------------------------ recent changes */

function History({ g, lang, G }: { g: GearDto; lang: string; G: GearText }) {
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });
  return (
    <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="gear-log-h" data-testid="gear-history">
      <h2 id="gear-log-h" className="m-0 mb-3 text-[1.1rem] font-bold">{G.historyH}</h2>
      <ul className="m-0 grid list-none gap-0 p-0">
        {g.log.map((l, i) => (
          <li key={`${l.at}-${l.item}-${i}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-border py-2.5 text-[0.9rem] last:border-0 last:pb-0">
            <span className="w-[4.5rem] shrink-0 text-muted">{date.format(Date.parse(l.at))}</span>
            <span className="min-w-0 flex-[1_1_200px]"><b>{G.items[l.item]}</b> <span className={cn('font-bold', l.delta < 0 ? 'text-muted' : 'text-g-ok')}>{l.delta > 0 ? `+${l.delta}` : l.delta}</span> · {G.reasons[l.reason]}</span>
            <span className="text-[0.8rem] text-muted">{fill(G.countAfter, { n: l.countAfter })}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ dialogs */

function ItemDialog({ g, item, lang, G, onClose, onSaved }: { g: GearDto; item: SupplyItem; lang: string; G: GearText; onClose: () => void; onSaved: (x: GearDto) => void }) {
  const api = useApi();
  const { toast } = useLive();
  const s = g.items.find((x) => x.item === item)!;
  const [count, setCount] = useState(s.count === null ? '' : String(s.count));
  const [life, setLife] = useState(String(s.lifeDays));
  const [model, setModel] = useState(s.model ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const preset = useMemo(() => SENSOR_PRESETS.find(([name]) => name === model)?.[0] ?? '', [model]);
  const countN = count.trim() === '' ? null : Number(count);
  const lifeN = Number(life);
  const countBad = countN !== null && (!Number.isInteger(countN) || countN < 0 || countN > 999);
  const lifeBad = !Number.isInteger(lifeN) || lifeN < 1 || lifeN > 365;

  async function save() {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.setSupplyItem({ item, count: countN, lifeDays: lifeN, model: model.trim() || null }, g.subscriptionId);
      toast(fill(G.saved, { item: G.items[item] }));
      onSaved(r);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  const label = 'text-[0.8rem] font-semibold';
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={fill(G.dlgItem, { item: G.items[item] })} description={G.dlgItemLead} className="max-w-[520px]" data-testid="gear-item-dialog">
        <form className="grid gap-3.5" onSubmit={(e) => { e.preventDefault(); if (!countBad && !lifeBad) void save(); }}>
          {item === 'sensor' ? (
            <div className="grid gap-1.5">
              <label htmlFor="gear-preset" className={label}>{G.preset}</label>
              <Select id="gear-preset" value={preset} onChange={(e) => { const p = SENSOR_PRESETS.find(([n]) => n === e.target.value); if (p) { setModel(p[0]); setLife(String(p[1])); } else setModel(''); }}>
                <option value="">{G.presetOther}</option>
                {SENSOR_PRESETS.map(([n, d]) => <option key={n} value={n}>{`${n} – ${plural(G.days, d, lang)}`}</option>)}
              </Select>
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <label htmlFor="gear-count" className={label}>{G.count}</label>
            <Input id="gear-count" type="number" inputMode="numeric" min={0} max={999} value={count} onChange={(e) => setCount(e.target.value)} aria-invalid={countBad} aria-describedby="gear-count-hint" />
            <span id="gear-count-hint" className="text-[0.75rem] text-muted">{G.countHint}</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <label htmlFor="gear-life" className={label}>{G.lifeDays}</label>
              <Input id="gear-life" type="number" inputMode="numeric" min={1} max={365} value={life} onChange={(e) => setLife(e.target.value)} aria-invalid={lifeBad} />
            </div>
            <div className="grid gap-1.5">
              <label htmlFor="gear-model" className={label}>{G.model}</label>
              <Input id="gear-model" maxLength={60} value={model} onChange={(e) => setModel(e.target.value)} />
            </div>
          </div>
          {problem ? <ProblemAlert problem={problem} className="!mb-0" /> : null}
          <div className="flex flex-wrap justify-end gap-2.5">
            <DialogClose asChild><Button type="button" variant="secondary" disabled={busy}>{G.cancel}</Button></DialogClose>
            <Button type="submit" disabled={busy || countBad || lifeBad} data-testid="gear-item-save">{busy ? G.saving : G.save}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeliveryDialog({ g, G, onClose, onSaved }: { g: GearDto; G: GearText; onClose: () => void; onSaved: (x: GearDto) => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [key] = useState(() => crypto.randomUUID());
  const [vals, setVals] = useState<Record<SupplyItem, string>>({ sensor: '', site: '', reservoir: '' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const parsed = ITEMS.map((k) => [k, vals[k].trim() === '' ? null : Number(vals[k])] as const);
  const bad = parsed.some(([, n]) => n !== null && (!Number.isInteger(n) || n < 1 || n > 999));
  const any = parsed.some(([, n]) => n !== null);

  async function save() {
    setBusy(true);
    setProblem(null);
    try {
      const body = Object.fromEntries(parsed.filter(([, n]) => n !== null)) as Partial<Record<SupplyItem, number>>;
      const r = await api.addSupplyDelivery(body, key, g.subscriptionId);
      toast(G.deliverySaved);
      onSaved(r);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={G.dlgDelivery} description={G.dlgDeliveryLead} className="max-w-[480px]" data-testid="gear-delivery-dialog">
        <form className="grid gap-3.5" onSubmit={(e) => { e.preventDefault(); if (any && !bad) void save(); }}>
          {ITEMS.map((k) => (
            <div key={k} className="flex items-center justify-between gap-3">
              <label htmlFor={`gear-del-${k}`} className="text-[0.9rem] font-semibold">{G.items[k]}</label>
              <Input id={`gear-del-${k}`} type="number" inputMode="numeric" min={1} max={999} placeholder="0" value={vals[k]} onChange={(e) => setVals((v) => ({ ...v, [k]: e.target.value }))} className="w-28 text-right" />
            </div>
          ))}
          {problem ? <ProblemAlert problem={problem} className="!mb-0" /> : null}
          <div className="flex flex-wrap justify-end gap-2.5">
            <DialogClose asChild><Button type="button" variant="secondary" disabled={busy}>{G.cancel}</Button></DialogClose>
            <Button type="submit" disabled={busy || !any || bad} data-testid="gear-delivery-save">{busy ? G.saving : G.save}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
