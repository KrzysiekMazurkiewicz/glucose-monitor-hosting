import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AdminPlanDto, ProblemDetails, PromoCodeCreate, PromoCodeDto } from '@/api/types';
import { PlanModules } from './PlanEditor';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { btnGhost, btnPrimary, card, money, mono, PageTitle, Pill, Problem, Section, useConsole, useNarrow } from './shared';

/*
 * Konfiguracja › Cennik i promocje – GET/PUT /v1/admin/plans, GET/POST/PATCH /v1/admin/promo-codes.
 * Plan prices (new payments; recurring subscriptions keep the price they bought at) and promo codes
 * (percent or amount, plans, limit, end date; once per account, first payment only).
 * Copy lives in the locale files (pricing_adm_* / pricing_loading). On a phone, prices and codes are cards.
 */

const toMinor = (v: string) => Math.round(Number(v.replace(',', '.')) * 100);
const label = 'grid min-w-0 gap-1.5 text-[0.8rem] font-semibold';
const th = 'px-5 py-2.5 text-left text-[0.7rem] font-bold uppercase tracking-[0.06em] text-muted';
const dt = 'text-[0.7rem] font-bold uppercase tracking-[0.06em] text-muted';

export function Pricing() {
  const { T, lang } = useConsole();
  const { t } = useTranslation();
  const api = useApi();
  const plans = useAsync<{ items: AdminPlanDto[] }>((signal) => api.getAdminPlans({ signal }), [api]);
  const promos = useAsync<{ items: PromoCodeDto[] }>((signal) => api.getPromoCodes({ signal }), [api]);
  const [creating, setCreating] = useState(false);
  const narrow = useNarrow();

  return (
    <>
      <PageTitle title={t('pricing_adm_title')} sub={t('pricing_adm_sub')} />
      {plans.data != null ? (
        <PlanModules items={plans.data.items} lang={lang} onSaved={plans.reload} />
      ) : plans.status === 'error' ? (
        <Problem problem={plans.error} onRetry={plans.reload} T={T} />
      ) : (
        <div aria-busy="true" data-testid="admin-pricing-loading">
          <Skeleton className="h-48 w-full" />
          <p className="m-0 mt-2 text-[0.875rem] text-muted" role="status">{t('pricing_loading')}</p>
        </div>
      )}
      <Section a={promos} T={T} h="h-48">
        {(d) => (
          <section className={cn(card, 'min-w-0')} aria-labelledby="adm-promo-h" data-testid="admin-promos">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 pb-2 pt-4 sm:px-5">
              <h2 id="adm-promo-h" className="m-0 text-[1rem] font-extrabold">{t('pricing_adm_promos')}</h2>
              <button type="button" className={cn(btnPrimary, 'inline-flex h-11 items-center gap-1.5 px-3 text-[0.8rem] sm:h-[34px]')} onClick={() => setCreating(true)} data-testid="admin-promo-new"><Plus aria-hidden="true" className="h-4 w-4" />{t('pricing_adm_new')}</button>
            </div>
            {d.items.length ? (
              narrow ? (
                <ul className="m-0 list-none p-0" data-testid="admin-promo-cards">
                  {d.items.map((c) => <PromoCard key={c.code} c={c} lang={lang} onChanged={promos.reload} />)}
                </ul>
              ) : (
                // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard access to the scrollport when the table is wider than the pane
                <div className="min-w-0 overflow-x-auto" tabIndex={0} role="region" aria-labelledby="adm-promo-h">
                  <table className="w-full min-w-[720px] border-collapse text-[0.875rem]">
                    <thead>
                      <tr className="border-b border-border">
                        <th className={th}>{t('pricing_adm_col_code')}</th>
                        <th className={th}>{t('pricing_adm_col_discount')}</th>
                        <th className={th}>{t('pricing_adm_col_used')}</th>
                        <th className={th}>{t('pricing_adm_col_until')}</th>
                        <th className={th}><span className="sr-only">{t('pricing_adm_disable')}</span></th>
                      </tr>
                    </thead>
                    <tbody>{d.items.map((c) => <PromoTableRow key={c.code} c={c} lang={lang} onChanged={promos.reload} />)}</tbody>
                  </table>
                </div>
              )
            ) : <p className="m-0 px-4 pb-5 text-[0.875rem] text-muted sm:px-5">{t('pricing_adm_none')}</p>}
          </section>
        )}
      </Section>
      {creating && plans.data ? <PromoDialog plans={plans.data.items} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); promos.reload(); }} /> : null}
    </>
  );
}

function discountText(c: PromoCodeDto, lang: string): string {
  return c.percentOff !== null ? `−${c.percentOff}%` : `−${money(c.amountOffMinor!, c.currency!, lang)}`;
}

function usePromoToggle(c: PromoCodeDto, onChanged: () => void) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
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
  return { busy, problem, expired, usedUp, toggle };
}

function PromoMark({ c, expired, usedUp }: { c: PromoCodeDto; expired: boolean; usedUp: boolean }) {
  const { t } = useTranslation();
  if (!c.active) return <Pill className="bg-surface2 text-muted">{t('pricing_adm_disabled')}</Pill>;
  if (expired) return <Pill className="bg-surface2 text-muted">{t('pricing_adm_expired')}</Pill>;
  if (usedUp) return <Pill className="bg-[#FBF0DE] text-[#8A4F06] dark:bg-[#3A2A0E] dark:text-[#FFC978]">{t('pricing_adm_used_up')}</Pill>;
  return null;
}

function PromoToggleButton({ c, busy, onToggle, className }: { c: PromoCodeDto; busy: boolean; onToggle: () => void; className?: string }) {
  const { t } = useTranslation();
  return (
    <button type="button" className={cn(btnGhost, className)} disabled={busy} onClick={() => void onToggle()}>
      {c.active ? t('pricing_adm_disable') : t('pricing_adm_enable')}
      <span className="sr-only">: {c.code}</span>
    </button>
  );
}

function PromoCard({ c, lang, onChanged }: { c: PromoCodeDto; lang: string; onChanged: () => void }) {
  const { t } = useTranslation();
  const row = usePromoToggle(c, onChanged);
  const when = c.validUntil ? new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' }).format(Date.parse(c.validUntil)) : t('pricing_adm_no_end');
  const plans = c.planIds?.join(', ') ?? t('pricing_adm_all_plans');
  const used = `${c.redemptions}${c.maxRedemptions !== null ? ` / ${c.maxRedemptions}` : ''}`;
  const facts = [
    [t('pricing_adm_col_discount'), discountText(c, lang), plans],
    [t('pricing_adm_col_used'), used, null],
    [t('pricing_adm_col_until'), when, null],
  ] as const;
  return (
    <li className="min-w-0 border-t border-border px-4 py-4" data-testid={`admin-promo-${c.code}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <b className={cn(mono, 'min-w-0 break-all')}>{c.code}</b>
        <PromoMark c={c} expired={row.expired} usedUp={row.usedUp} />
      </div>
      {c.note ? <p className="m-0 mt-1 break-words text-[0.75rem] text-muted">{c.note}</p> : null}
      <dl className="m-0 mt-3 grid gap-2.5">
        {facts.map(([k, v, sub]) => (
          <div key={k} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3">
            <dt className={dt}>{k}</dt>
            <dd className="m-0 min-w-0 text-right">
              <b className="tabular-nums">{v}</b>
              {sub ? <span className="block break-words text-[0.75rem] text-muted">{sub}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
      {row.problem ? <ProblemAlert problem={row.problem} className="mb-0! mt-2" /> : null}
      <PromoToggleButton c={c} busy={row.busy} onToggle={row.toggle} className="mt-3 min-h-11 w-full" />
    </li>
  );
}

function PromoTableRow({ c, lang, onChanged }: { c: PromoCodeDto; lang: string; onChanged: () => void }) {
  const { t } = useTranslation();
  const row = usePromoToggle(c, onChanged);
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' });
  const td = 'px-5 py-3 align-middle';
  return (
    <tr className="border-b border-border last:border-0" data-testid={`admin-promo-${c.code}`}>
      <td className={td}>
        <b className={cn(mono, 'break-all')}>{c.code}</b>
        <span className="ml-2"><PromoMark c={c} expired={row.expired} usedUp={row.usedUp} /></span>
        {c.note ? <span className="block text-[0.75rem] text-muted">{c.note}</span> : null}
        {row.problem ? <ProblemAlert problem={row.problem} className="mb-0! mt-2" /> : null}
      </td>
      <td className={cn(td, 'tabular-nums')}>
        <b>{discountText(c, lang)}</b>
        <span className="block text-[0.75rem] text-muted">{c.planIds?.join(', ') ?? t('pricing_adm_all_plans')}</span>
      </td>
      <td className={cn(td, 'tabular-nums')}>{c.redemptions}{c.maxRedemptions !== null ? ` / ${c.maxRedemptions}` : ''}</td>
      <td className={td}>{c.validUntil ? date.format(Date.parse(c.validUntil)) : t('pricing_adm_no_end')}</td>
      <td className={cn(td, 'text-right')}><PromoToggleButton c={c} busy={row.busy} onToggle={row.toggle} /></td>
    </tr>
  );
}

function useSubmit(onSaved: () => void) {
  const { toast } = useLive();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  async function run(fn: () => Promise<unknown>, msg: string) {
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

function PromoDialog({ plans, onClose, onSaved }: { plans: AdminPlanDto[]; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const paid = plans.filter((p) => p.tier !== 'trial');
  const currencies = ['EUR', 'PLN', 'USD'];
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<'pct' | 'amt'>('pct');
  const [pct, setPct] = useState('20');
  const [amount, setAmount] = useState('5.00');
  const [currency, setCurrency] = useState(currencies[0] ?? 'EUR');
  const [planIds, setPlanIds] = useState<string[]>([]);
  const [max, setMax] = useState('');
  const [until, setUntil] = useState('');
  const [note, setNote] = useState('');
  const { busy, problem, run } = useSubmit(onSaved);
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
    return run(() => api.createPromoCode(body), t('pricing_adm_created', { code: norm }));
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={t('pricing_adm_dialog_h')} description={t('pricing_adm_dialog_p')} className="max-w-[560px]" data-testid="admin-promo-dialog">
        <form className="grid min-w-0 gap-3.5" onSubmit={(e) => { e.preventDefault(); if (!badCode && !badPct && !badAmt) void save(); }}>
          <label className={label}>{t('pricing_adm_code')}<Input value={code} onChange={(e) => setCode(e.target.value)} className={cn('uppercase', mono)} maxLength={32} aria-invalid={code !== '' && badCode} data-testid="admin-promo-code" /></label>
          <fieldset className="m-0 grid min-w-0 gap-2 border-0 p-0">
            <legend className="mb-1.5 text-[0.8rem] font-semibold">{t('pricing_adm_kind')}</legend>
            <div className="flex flex-wrap gap-2">
              {(['pct', 'amt'] as const).map((k) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={cn('h-11 rounded-[10px] border px-3 text-[0.8rem] font-semibold', kind === k ? 'border-primary bg-primary-soft text-primary' : 'border-border bg-surface')}>{k === 'pct' ? t('pricing_adm_kind_pct') : t('pricing_adm_kind_amt')}</button>
              ))}
            </div>
          </fieldset>
          {kind === 'pct' ? (
            <label className={label}>{t('pricing_adm_pct')}<Input type="number" min={1} max={90} value={pct} onChange={(e) => setPct(e.target.value)} aria-invalid={badPct} data-testid="admin-promo-pct" /></label>
          ) : (
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_7.5rem] gap-3">
              <label className={label}>{t('pricing_adm_amount')}<Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={badAmt} /></label>
              <label className={label}>{t('pricing_adm_currency')}<Select value={currency} onChange={(e) => setCurrency(e.target.value)}>{currencies.map((c) => <option key={c}>{c}</option>)}</Select></label>
            </div>
          )}
          <fieldset className="m-0 grid min-w-0 gap-1.5 border-0 p-0">
            <legend className="mb-1.5 text-[0.8rem] font-semibold">{t('pricing_adm_plans')} <span className="font-normal text-muted">{t('pricing_adm_plans_hint')}</span></legend>
            {paid.map((p) => (
              <label key={p.id} className="flex min-w-0 items-center gap-2 text-[0.85rem]">
                <input type="checkbox" checked={planIds.includes(p.id)} onChange={(e) => setPlanIds((x) => (e.target.checked ? [...x, p.id] : x.filter((y) => y !== p.id)))} className="h-4 w-4 shrink-0 accent-(--primary)" />
                <span className="min-w-0 break-words">{p.name}</span>
              </label>
            ))}
          </fieldset>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className={label}>{t('pricing_adm_max')}<Input type="number" min={1} value={max} onChange={(e) => setMax(e.target.value)} /></label>
            <label className={label}>{t('pricing_adm_until')}<Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
          </div>
          <label className={label}>{t('pricing_adm_note')}<Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></label>
          {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
          <div className="flex flex-wrap justify-end gap-2.5">
            <DialogClose asChild><button type="button" className={btnGhost} disabled={busy}>{t('pricing_adm_cancel')}</button></DialogClose>
            <button type="submit" className={btnPrimary} disabled={busy || badCode || badPct || badAmt} data-testid="admin-promo-save">{busy ? t('pricing_adm_saving') : t('pricing_adm_create')}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
