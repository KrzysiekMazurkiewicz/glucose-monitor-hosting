import { Check, Tag, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { BillingPeriod, Currency, PromoQuoteDto } from '@/api/types';
import { formatMoney } from '@/lib/format';
import { cn } from '@/lib/utils';

/*
 * "Have a discount code?" – POST /v1/promo/check shows the price after the discount before paying; the code then goes
 * with the checkout / upgrade / renewal (`promoCode`). Once per account and on the first payment only.
 */

const TEXT = {
  pl: {
    open: 'Mam kod rabatowy', label: 'Kod rabatowy', apply: 'Zastosuj', checking: 'Sprawdzam…', remove: 'Usuń kod',
    applied: 'Kod {code}: −{off} · zapłacisz {pay}', firstOnly: 'Rabat dotyczy pierwszej płatności.',
    why: {
      not_found: 'Nie ma takiego kodu albo jest już nieaktywny.', expired: 'Ten kod wygasł.', used_up: 'Ten kod został już wykorzystany.',
      plan: 'Ten kod nie działa dla wybranego pakietu.', currency: 'Ten kod jest w innej walucie.', already_used: 'Ten kod został już użyty na tym koncie.',
      too_large: 'Rabat jest większy, niż pozwala ta płatność.', other: 'Nie udało się sprawdzić kodu. Spróbuj ponownie.',
    } as Record<string, string>,
  },
  en: {
    open: 'I have a discount code', label: 'Discount code', apply: 'Apply', checking: 'Checking…', remove: 'Remove code',
    applied: 'Code {code}: −{off} · you pay {pay}', firstOnly: 'The discount applies to the first payment.',
    why: {
      not_found: 'No such code, or it is no longer active.', expired: 'This code has expired.', used_up: 'This code has been used up.',
      plan: 'This code does not work for the chosen plan.', currency: 'This code is in another currency.', already_used: 'This code was already used on this account.',
      too_large: 'The discount is larger than this payment allows.', other: 'Could not check the code. Try again.',
    } as Record<string, string>,
  },
};
const textOf = (lang: string) => (lang.startsWith('pl') ? TEXT.pl : TEXT.en);
const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? '');

/** the reason of a 422 promo_invalid (errors[0].code), for a message at the field */
export function promoReason(e: unknown): string | null {
  const p = toProblem(e);
  return p.code === 'promo_invalid' ? (p.errors?.[0]?.code ?? 'not_found') : null;
}

export function PromoField({ planId, interval, currency, value, onChange, error, className }: { planId: string | null; interval?: BillingPeriod; currency?: Currency; value: PromoQuoteDto | null; onChange: (q: PromoQuoteDto | null) => void; error?: string | null; className?: string }) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const S = textOf(lang);
  const api = useApi();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const reason = why ?? error ?? null;
  const money = (m: number, c: string) => formatMoney(m, c as Currency, lang);

  async function apply() {
    if (!planId || !code.trim()) return;
    setBusy(true);
    setWhy(null);
    try {
      onChange(await api.checkPromo({ code: code.trim(), planId, ...(interval ? { interval } : {}), ...(currency ? { currency } : {}) }));
    } catch (e) {
      setWhy(promoReason(e) ?? 'other');
      onChange(null);
    } finally {
      setBusy(false);
    }
  }

  if (value) {
    return (
      <div className={cn('flex flex-wrap items-center gap-2 rounded-xl bg-[#E4F4EC] px-3.5 py-2.5 text-[0.875rem] text-[#0B5E40] dark:bg-[#123A2C] dark:text-[#7FDCB5]', className)} role="status" data-testid="promo-applied">
        <Check aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1"><b>{fill(S.applied, { code: value.code, off: money(value.discountMinor, value.currency), pay: money(value.amountMinor, value.currency) })}</b> <span className="opacity-80">{S.firstOnly}</span></span>
        <button type="button" onClick={() => { onChange(null); setCode(''); }} aria-label={S.remove} className="grid h-7 w-7 place-items-center rounded-lg hover:bg-black/5"><X aria-hidden="true" className="h-4 w-4" /></button>
      </div>
    );
  }
  if (!open && !reason) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={cn('inline-flex items-center gap-1.5 self-start text-[0.85rem] font-semibold text-primary underline-offset-2 hover:underline', className)} data-testid="promo-open">
        <Tag aria-hidden="true" className="h-4 w-4" />{S.open}
      </button>
    );
  }
  return (
    <div className={cn('grid gap-1.5', className)}>
      <label htmlFor="promo-code" className="text-[0.8rem] font-semibold">{S.label}</label>
      <div className="flex gap-2">
        <input
          id="promo-code" value={code} onChange={(e) => { setCode(e.target.value); setWhy(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void apply(); } }}
          autoComplete="off" maxLength={40} aria-invalid={!!reason} aria-describedby={reason ? 'promo-why' : undefined}
          className="h-10 min-w-0 flex-1 rounded-[10px] border border-border bg-surface px-3 font-mono text-[0.9rem] uppercase outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
          data-testid="promo-input"
        />
        <button type="button" onClick={() => void apply()} disabled={busy || !code.trim() || !planId} className="h-10 rounded-[10px] border border-border bg-surface px-4 text-[0.85rem] font-semibold hover:bg-surface2 disabled:opacity-50" data-testid="promo-apply">{busy ? S.checking : S.apply}</button>
      </div>
      {reason ? <span id="promo-why" role="alert" className="text-[0.8rem] text-g-low">{S.why[reason] ?? S.why.other}</span> : null}
    </div>
  );
}
