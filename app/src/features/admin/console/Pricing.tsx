import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AdminPlanDto, PlanDto, ProblemDetails, PromoCodeCreate, PromoCodeDto } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { fill } from '@/features/account/live/text';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { btnGhost, btnPrimary, card, money, mono, PageTitle, Pill, Section, useConsole } from './shared';

/*
 * Konfiguracja › Cennik i promocje – GET/PUT /v1/admin/plans, GET/POST/PATCH /v1/admin/promo-codes.
 * The price of every plan (new payments; recurring subscriptions keep the price they bought at), the trial length,
 * and promo codes (percent or amount, plans, limit, end date; once per account, first payment only).
 */

const pl = {
  title: 'Cennik i promocje',
  sub: 'Ceny pakietów i kody rabatowe. Nowa cena obowiązuje od nowych płatności – subskrypcje cykliczne zostają na cenie z chwili zakupu.',
  plansH: 'Pakiety',
  colPlan: 'Pakiet',
  colPrice: 'Cena',
  colSubs: 'Aktywne',
  colStatus: 'Status',
  per: { day: '{n} dni', week: '/ tydz.', month: '/ mies.', year: '/ rok' } as Record<string, string>,
  trial: 'okres próbny',
  on: 'w sprzedaży',
  off: 'wyłączony',
  edited: 'zmieniony {date}',
  edit: 'Zmień',
  editH: 'Zmień pakiet: {name}',
  editP: 'Klienci zobaczą nową cenę od razu w cenniku i w zamówieniu. Kto płaci cyklicznie, zostaje na starej cenie, dopóki nie anuluje.',
  name: 'Nazwa',
  price: 'Cena ({cur})',
  minPrice: 'Najmniej {v} (minimum operatora płatności)',
  trialDays: 'Długość okresu próbnego (dni)',
  active: 'W sprzedaży',
  save: 'Zapisz',
  saving: 'Zapisywanie…',
  cancel: 'Anuluj',
  saved: 'Zapisano cennik',
  promosH: 'Kody promocyjne',
  newCode: 'Nowy kod',
  promosNone: 'Nie ma jeszcze kodów. Kod działa raz na konto i tylko na pierwszą płatność.',
  colCode: 'Kod',
  colDiscount: 'Rabat',
  colUse: 'Użycia',
  colValid: 'Ważny do',
  allPlans: 'wszystkie pakiety',
  noEnd: 'bez końca',
  disable: 'Wyłącz',
  enable: 'Włącz',
  disabled: 'wyłączony',
  expired: 'wygasł',
  usedUp: 'wykorzystany',
  newH: 'Nowy kod promocyjny',
  newP: 'Kod działa raz na konto, tylko na pierwszą płatność (zakup, przejście z okresu próbnego, odnowienie ręczne). Kolejne odnowienia cykliczne są w pełnej cenie.',
  code: 'Kod (A–Z, 0–9, - _)',
  kind: 'Rodzaj rabatu',
  kindPct: 'Procent',
  kindAmt: 'Kwota',
  pct: 'Procent (1–90)',
  amount: 'Kwota rabatu',
  currency: 'Waluta',
  plansFor: 'Dla pakietów',
  plansHint: '(nic nie zaznaczone = wszystkie)',
  max: 'Limit użyć (puste = bez limitu)',
  until: 'Ważny do (puste = bez końca)',
  note: 'Notatka (np. skąd kod)',
  create: 'Utwórz kod',
  created: 'Utworzono kod {code}',
};
type PT = typeof pl;
const en: PT = {
  ...pl,
  title: 'Prices & promos',
  sub: 'Plan prices and discount codes. A new price applies to new payments – recurring subscriptions keep the price they bought at.',
  plansH: 'Plans', colPlan: 'Plan', colPrice: 'Price', colSubs: 'Active', colStatus: 'Status',
  per: { day: '{n} days', week: '/ week', month: '/ month', year: '/ year' },
  trial: 'trial', on: 'on sale', off: 'off', edited: 'changed {date}', edit: 'Change',
  editH: 'Change plan: {name}',
  editP: 'Customers see the new price at once in the price list and the order. Recurring payers keep the old price until they cancel.',
  name: 'Name', price: 'Price ({cur})', minPrice: 'At least {v} (payment provider minimum)', trialDays: 'Trial length (days)', active: 'On sale',
  save: 'Save', saving: 'Saving…', cancel: 'Cancel', saved: 'Price list saved',
  promosH: 'Promo codes', newCode: 'New code', promosNone: 'No codes yet. A code works once per account and only on the first payment.',
  colCode: 'Code', colDiscount: 'Discount', colUse: 'Used', colValid: 'Valid until', allPlans: 'all plans', noEnd: 'no end',
  disable: 'Disable', enable: 'Enable', disabled: 'disabled', expired: 'expired', usedUp: 'used up',
  newH: 'New promo code',
  newP: 'A code works once per account, on the first payment only (purchase, trial upgrade, manual renewal). Later recurring renewals are at full price.',
  code: 'Code (A–Z, 0–9, - _)', kind: 'Discount type', kindPct: 'Percent', kindAmt: 'Amount', pct: 'Percent (1–90)', amount: 'Discount amount', currency: 'Currency',
  plansFor: 'For plans', plansHint: '(none ticked = all)', max: 'Use limit (empty = no limit)', until: 'Valid until (empty = no end)', note: 'Note (e.g. where the code is from)', create: 'Create code', created: 'Code {code} created',
};
const de: PT = { ...en, title: 'Preise & Aktionen', plansH: 'Pakete', promosH: 'Aktionscodes', newCode: 'Neuer Code', save: 'Speichern', cancel: 'Abbrechen' };
const textOf = (lang: string): PT => ({ pl, en, de } as Record<string, PT>)[lang.slice(0, 2)] ?? en;

const toMinor = (v: string) => Math.round(Number(v.replace(',', '.')) * 100);
const fromMinor = (m: number) => (m / 100).toFixed(2);

export function Pricing() {
  const { T, lang } = useConsole();
  const P = textOf(lang);
  const api = useApi();
  const plans = useAsync<{ items: AdminPlanDto[] }>((signal) => api.getAdminPlans({ signal }), [api]);
  const promos = useAsync<{ items: PromoCodeDto[] }>((signal) => api.getPromoCodes({ signal }), [api]);
  const [edit, setEdit] = useState<AdminPlanDto | null>(null);
  const [creating, setCreating] = useState(false);
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' });
  const th = 'px-5 py-2.5 text-left text-[0.7rem] font-bold uppercase tracking-[0.06em] text-muted';
  const td = 'px-5 py-3 align-middle';

  return (
    <>
      <PageTitle title={P.title} sub={P.sub} />
      <Section a={plans} T={T} h="h-48">
        {(d) => (
          <section className={cn(card, 'overflow-hidden')} aria-labelledby="adm-plans-h" data-testid="admin-plans">
            <h2 id="adm-plans-h" className="m-0 px-5 pb-2 pt-4 text-[1rem] font-extrabold">{P.plansH}</h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] border-collapse text-[0.875rem]">
                <thead><tr className="border-b border-border"><th className={th}>{P.colPlan}</th><th className={th}>{P.colPrice}</th><th className={th}>{P.colSubs}</th><th className={th}>{P.colStatus}</th><th className={th}><span className="sr-only">{P.edit}</span></th></tr></thead>
                <tbody>
                  {d.items.map((p) => (
                    <tr key={p.id} className="border-b border-border last:border-0" data-testid={`admin-plan-${p.id}`}>
                      <td className={td}><b>{p.name}</b><span className={cn('block text-[0.75rem] text-muted', mono)}>{p.id}</span></td>
                      <td className={cn(td, 'tabular-nums')}>{p.trial ? <>{fill(P.per.day!, { n: p.intervalCount })} · {P.trial}</> : <><b>{money(p.priceMinor, p.currency, lang)}</b> {P.per[p.interval]?.replace('{n}', String(p.intervalCount))}</>}</td>
                      <td className={cn(td, 'tabular-nums')}>{p.subscribers}</td>
                      <td className={td}>
                        <Pill className={p.active ? 'bg-[#E4F4EC] text-[#0B7A52]' : 'bg-surface2 text-muted'}>{p.active ? P.on : P.off}</Pill>
                        {p.editedAt ? <span className="block pt-1 text-[0.7rem] text-muted">{fill(P.edited, { date: date.format(Date.parse(p.editedAt)) })}</span> : null}
                      </td>
                      <td className={cn(td, 'text-right')}><button type="button" className={btnGhost} onClick={() => setEdit(p)}>{P.edit}<span className="sr-only">: {p.name}</span></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </Section>
      <Section a={promos} T={T} h="h-48">
        {(d) => (
          <section className={cn(card, 'overflow-hidden')} aria-labelledby="adm-promo-h" data-testid="admin-promos">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-2 pt-4">
              <h2 id="adm-promo-h" className="m-0 text-[1rem] font-extrabold">{P.promosH}</h2>
              <button type="button" className={cn(btnPrimary, 'inline-flex h-[34px] items-center gap-1.5 px-3 text-[0.8rem]')} onClick={() => setCreating(true)} data-testid="admin-promo-new"><Plus aria-hidden="true" className="h-4 w-4" />{P.newCode}</button>
            </div>
            {d.items.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] border-collapse text-[0.875rem]">
                  <thead><tr className="border-b border-border"><th className={th}>{P.colCode}</th><th className={th}>{P.colDiscount}</th><th className={th}>{P.colUse}</th><th className={th}>{P.colValid}</th><th className={th}><span className="sr-only">{P.disable}</span></th></tr></thead>
                  <tbody>{d.items.map((c) => <PromoRow key={c.code} c={c} P={P} lang={lang} onChanged={promos.reload} />)}</tbody>
                </table>
              </div>
            ) : <p className="m-0 px-5 pb-5 text-[0.875rem] text-muted">{P.promosNone}</p>}
          </section>
        )}
      </Section>
      {edit ? <PlanDialog p={edit} P={P} lang={lang} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); plans.reload(); }} /> : null}
      {creating && plans.data ? <PromoDialog plans={plans.data.items} P={P} lang={lang} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); promos.reload(); }} /> : null}
    </>
  );
}

function PromoRow({ c, P, lang, onChanged }: { c: PromoCodeDto; P: PT; lang: string; onChanged: () => void }) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' });
  const [now] = useState(() => Date.now());
  const expired = !!c.validUntil && Date.parse(c.validUntil) <= now;
  const usedUp = c.maxRedemptions !== null && c.redemptions >= c.maxRedemptions;
  async function toggle() {
    setBusy(true);
    setProblem(null);
    try {
      await api.updatePromoCode(c.code, { active: !c.active });
      onChanged();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  const td = 'px-5 py-3 align-middle';
  return (
    <tr className="border-b border-border last:border-0" data-testid={`admin-promo-${c.code}`}>
      <td className={td}>
        <b className={mono}>{c.code}</b>
        {!c.active ? <Pill className="ml-2 bg-surface2 text-muted">{P.disabled}</Pill> : expired ? <Pill className="ml-2 bg-surface2 text-muted">{P.expired}</Pill> : usedUp ? <Pill className="ml-2 bg-[#FBF0DE] text-[#8A4F06]">{P.usedUp}</Pill> : null}
        {c.note ? <span className="block text-[0.75rem] text-muted">{c.note}</span> : null}
        {problem ? <ProblemAlert problem={problem} className="!mb-0 mt-2" /> : null}
      </td>
      <td className={cn(td, 'tabular-nums')}>
        <b>{c.percentOff !== null ? `−${c.percentOff}%` : `−${money(c.amountOffMinor!, c.currency!, lang)}`}</b>
        <span className="block text-[0.75rem] text-muted">{c.planIds?.join(', ') ?? P.allPlans}</span>
      </td>
      <td className={cn(td, 'tabular-nums')}>{c.redemptions}{c.maxRedemptions !== null ? ` / ${c.maxRedemptions}` : ''}</td>
      <td className={td}>{c.validUntil ? date.format(Date.parse(c.validUntil)) : P.noEnd}</td>
      <td className={cn(td, 'text-right')}><button type="button" className={btnGhost} disabled={busy} onClick={() => void toggle()}>{c.active ? P.disable : P.enable}<span className="sr-only">: {c.code}</span></button></td>
    </tr>
  );
}

function useSubmit(onSaved: () => void, okText: string) {
  const { toast } = useLive();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  async function run(fn: () => Promise<unknown>, msg = okText) {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      toast(msg);
      onSaved();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, problem, run };
}

const label = 'grid gap-1.5 text-[0.8rem] font-semibold';

function PlanDialog({ p, P, lang, onClose, onSaved }: { p: AdminPlanDto; P: PT; lang: string; onClose: () => void; onSaved: () => void }) {
  const api = useApi();
  const [name, setName] = useState(p.name);
  const [price, setPrice] = useState(fromMinor(p.priceMinor));
  const [days, setDays] = useState(String(p.intervalCount));
  const [active, setActive] = useState(p.active);
  const { busy, problem, run } = useSubmit(onSaved, P.saved);
  const priceMinor = toMinor(price);
  const badPrice = !p.trial && (!Number.isFinite(priceMinor) || priceMinor < p.minPriceMinor);
  const badDays = p.trial && (!Number.isInteger(Number(days)) || Number(days) < 1 || Number(days) > 90);
  const save = () => run(() => api.updateAdminPlan(p.id, {
    ...(name.trim() !== p.name ? { name: name.trim() } : {}),
    ...(!p.trial && priceMinor !== p.priceMinor ? { priceMinor } : {}),
    ...(p.trial && Number(days) !== p.intervalCount ? { trialDays: Number(days) } : {}),
    ...(active !== p.active ? { active } : {}),
  }));
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={fill(P.editH, { name: p.name })} description={P.editP} className="max-w-[480px]" data-testid="admin-plan-dialog">
        <form className="grid gap-3.5" onSubmit={(e) => { e.preventDefault(); if (!badPrice && !badDays) void save(); }}>
          <label className={label}>{P.name}<Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></label>
          {p.trial ? (
            <label className={label}>{P.trialDays}<Input type="number" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} aria-invalid={badDays} /></label>
          ) : (
            <label className={label}>{fill(P.price, { cur: p.currency })}
              <Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} aria-invalid={badPrice} aria-describedby="adm-plan-min" data-testid="admin-plan-price" />
              <span id="adm-plan-min" className="text-[0.75rem] font-normal text-muted">{fill(P.minPrice, { v: money(p.minPriceMinor, p.currency, lang) })}</span>
            </label>
          )}
          <label className="flex items-center gap-2 text-[0.875rem] font-semibold"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="h-4 w-4 accent-[var(--primary)]" />{P.active}</label>
          {problem ? <ProblemAlert problem={problem} className="!mb-0" /> : null}
          <div className="flex justify-end gap-2.5">
            <DialogClose asChild><button type="button" className={btnGhost} disabled={busy}>{P.cancel}</button></DialogClose>
            <button type="submit" className={btnPrimary} disabled={busy || badPrice || badDays} data-testid="admin-plan-save">{busy ? P.saving : P.save}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PromoDialog({ plans, P, lang, onClose, onSaved }: { plans: AdminPlanDto[]; P: PT; lang: string; onClose: () => void; onSaved: () => void }) {
  const api = useApi();
  const paid = plans.filter((p) => !p.trial);
  const currencies = [...new Set(paid.map((p) => p.currency))];
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<'pct' | 'amt'>('pct');
  const [pct, setPct] = useState('20');
  const [amount, setAmount] = useState('5.00');
  const [currency, setCurrency] = useState(currencies[0] ?? 'EUR');
  const [planIds, setPlanIds] = useState<string[]>([]);
  const [max, setMax] = useState('');
  const [until, setUntil] = useState('');
  const [note, setNote] = useState('');
  const { busy, problem, run } = useSubmit(onSaved, P.saved);
  const norm = code.trim().toUpperCase();
  const badCode = !/^[A-Z0-9_-]{3,32}$/.test(norm);
  const badPct = kind === 'pct' && !(Number.isInteger(Number(pct)) && Number(pct) >= 1 && Number(pct) <= 90);
  const badAmt = kind === 'amt' && !(toMinor(amount) > 0);
  const save = () => {
    const body: PromoCodeCreate = {
      code: norm,
      ...(kind === 'pct' ? { percentOff: Number(pct) } : { amountOffMinor: toMinor(amount), currency }),
      ...(planIds.length ? { planIds } : {}),
      ...(max.trim() ? { maxRedemptions: Number(max) } : {}),
      ...(until ? { validUntil: new Date(`${until}T23:59:59`).toISOString() } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    };
    return run(() => api.createPromoCode(body), fill(P.created, { code: norm }));
  };
  const planLabel = (p: PlanDto | AdminPlanDto) => `${p.name} · ${money(p.priceMinor, p.currency, lang)}`;
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={P.newH} description={P.newP} className="max-w-[560px]" data-testid="admin-promo-dialog">
        <form className="grid gap-3.5" onSubmit={(e) => { e.preventDefault(); if (!badCode && !badPct && !badAmt) void save(); }}>
          <label className={label}>{P.code}<Input value={code} onChange={(e) => setCode(e.target.value)} className={cn('uppercase', mono)} maxLength={32} aria-invalid={code !== '' && badCode} data-testid="admin-promo-code" /></label>
          <fieldset className="m-0 grid gap-2 border-0 p-0">
            <legend className="mb-1.5 text-[0.8rem] font-semibold">{P.kind}</legend>
            <div className="flex gap-2">
              {(['pct', 'amt'] as const).map((k) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={cn('h-9 rounded-[10px] border px-3 text-[0.8rem] font-semibold', kind === k ? 'border-primary bg-primary-soft text-primary' : 'border-border bg-surface')}>{k === 'pct' ? P.kindPct : P.kindAmt}</button>
              ))}
            </div>
          </fieldset>
          {kind === 'pct' ? (
            <label className={label}>{P.pct}<Input type="number" min={1} max={90} value={pct} onChange={(e) => setPct(e.target.value)} aria-invalid={badPct} data-testid="admin-promo-pct" /></label>
          ) : (
            <div className="grid grid-cols-[1fr_120px] gap-3">
              <label className={label}>{P.amount}<Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={badAmt} /></label>
              <label className={label}>{P.currency}<Select value={currency} onChange={(e) => setCurrency(e.target.value)}>{currencies.map((c) => <option key={c}>{c}</option>)}</Select></label>
            </div>
          )}
          <fieldset className="m-0 grid gap-1.5 border-0 p-0">
            <legend className="mb-1.5 text-[0.8rem] font-semibold">{P.plansFor} <span className="font-normal text-muted">{P.plansHint}</span></legend>
            {paid.map((p) => (
              <label key={p.id} className="flex items-center gap-2 text-[0.85rem]">
                <input type="checkbox" checked={planIds.includes(p.id)} onChange={(e) => setPlanIds((x) => (e.target.checked ? [...x, p.id] : x.filter((y) => y !== p.id)))} className="h-4 w-4 accent-[var(--primary)]" />
                {planLabel(p)}
              </label>
            ))}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={label}>{P.max}<Input type="number" min={1} value={max} onChange={(e) => setMax(e.target.value)} /></label>
            <label className={label}>{P.until}<Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
          </div>
          <label className={label}>{P.note}<Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></label>
          {problem ? <ProblemAlert problem={problem} className="!mb-0" /> : null}
          <div className="flex justify-end gap-2.5">
            <DialogClose asChild><button type="button" className={btnGhost} disabled={busy}>{P.cancel}</button></DialogClose>
            <button type="submit" className={btnPrimary} disabled={busy || badCode || badPct || badAmt} data-testid="admin-promo-save">{busy ? P.saving : P.create}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
