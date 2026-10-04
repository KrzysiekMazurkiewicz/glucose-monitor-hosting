import { useMemo, useState } from 'react';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import { KNOWN_FEATURES, type AdminPlanDto, type AdminPlanUpdate, type BillingPeriod, type Currency, type PlanFeatureDto, type ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { TRIAL_PERIOD_DAYS } from '@/domain/trialPeriod';
import { featureLabel, MIN_CHARGE, yearlyHintMinor } from '@/features/plans/offer';
import { formatMoney } from '@/lib/format';
import { cn } from '@/lib/utils';
import { btnGhost, btnPrimary, card } from './shared';

const CURRENCIES: Currency[] = ['EUR', 'PLN', 'USD'];
const INTERVALS: BillingPeriod[] = ['month', 'year'];

const copy = {
  pl: {
    modules: 'Plany',
    pick: 'Wybierz plan do edycji',
    name: 'Nazwa',
    description: 'Opis',
    active: 'W sprzedaży',
    recommended: 'Polecany',
    trialDays: 'Dni okresu próbnego',
    prices: 'Tabela cen',
    pricesHint: 'Pusta komórka albo 0 oznacza, że tej pary waluta × okres nie sprzedajemy. Zapis następuje dopiero po „Zapisz”.',
    month: 'Miesiąc',
    year: 'Rok',
    plusMonth: 'Plus nie ma ceny miesięcznej. Zostaw to pole puste — roczna cena jest obok.',
    hint: 'Podpowiedź roczna: {{amount}} (miesięczna × 12 × 0,8). Nic się nie zapisuje, dopóki jej nie przyjmiesz i nie klikniesz Zapisz.',
    useHint: 'Użyj podpowiedzi',
    features: 'Funkcje planu',
    removal: 'Gdy zabierasz funkcję',
    retain: 'Zostaje do końca subskrypcji (także przy zwykłym odnowieniu)',
    end: 'Znika po końcu opłaconego okresu',
    removalNote: 'Nikt nie traci od razu tego, za co już zapłacił. „Zostaje” trzyma funkcję przy odnowieniu. „Koniec okresu” zostawia ją do daty, do której klient już zapłacił.',
    preview: 'Podgląd skutków',
    previewBusy: 'Liczę…',
    affected: 'Ta zmiana dotyczy {{n}} klientów.',
    affectedNone: 'Ta zmiana nie odbiera ani nie dodaje funkcji żadnemu obecnemu klientowi.',
    previewFirst: 'Najpierw zobacz podgląd skutków. Zapis funkcji jest dopiero po potwierdzeniu.',
    save: 'Zapisz',
    saving: 'Zapisywanie…',
    saved: 'Zapisano plan',
    confirmH: 'Zapisać zmianę funkcji?',
    confirmP: 'Podgląd: {{n}} klientów. Tryb zabrania: {{mode}}.',
    confirmRetain: 'zachowane do końca subskrypcji',
    confirmEnd: 'do końca opłaconego okresu',
    confirmGo: 'Zapisz mimo to',
    cancel: 'Wróć',
    subscribers: '{{n}} aktywnych',
    on: 'w sprzedaży',
    off: 'wyłączony',
    previewCard: 'Podgląd karty',
    perMonth: '/ mies.',
    perYear: '/ rok',
    unavailable: 'Niedostępny w tym widoku',
    tooSmall: 'Za mało (minimum operatora płatności).',
  },
  en: {
    modules: 'Plans',
    pick: 'Choose a plan to edit',
    name: 'Name',
    description: 'Description',
    active: 'On sale',
    recommended: 'Recommended',
    trialDays: 'Trial length (days)',
    prices: 'Price table',
    pricesHint: 'An empty cell or 0 means that currency × period is not for sale. Nothing is stored until you press Save.',
    month: 'Month',
    year: 'Year',
    plusMonth: 'Plus has no monthly price. Leave this blank — the yearly price is beside it.',
    hint: 'Yearly suggestion: {{amount}} (monthly × 12 × 0.8). Nothing is stored until you accept it and press Save.',
    useHint: 'Use suggestion',
    features: 'Plan features',
    removal: 'When you remove a feature',
    retain: 'Kept for the rest of the subscription (including a normal renewal)',
    end: 'Drops at the end of the paid period',
    removalNote: 'Nobody loses at once what they already paid for. “Kept” stays across a renewal. “End of period” leaves it until the date they have paid through.',
    preview: 'Preview the effect',
    previewBusy: 'Counting…',
    affected: 'This change affects {{n}} customers.',
    affectedNone: 'This change does not add or remove a feature for any current customer.',
    previewFirst: 'Preview the effect first. Feature changes are saved only after you confirm.',
    save: 'Save',
    saving: 'Saving…',
    saved: 'Plan saved',
    confirmH: 'Save the feature change?',
    confirmP: 'Preview: {{n}} customers. Removal: {{mode}}.',
    confirmRetain: 'kept for the rest of the subscription',
    confirmEnd: 'until the end of the paid period',
    confirmGo: 'Save anyway',
    cancel: 'Back',
    subscribers: '{{n}} active',
    on: 'on sale',
    off: 'off',
    previewCard: 'Card preview',
    perMonth: '/ month',
    perYear: '/ year',
    unavailable: 'Not offered in this view',
    tooSmall: 'Too small (payment provider minimum).',
  },
  de: {
    modules: 'Tarife',
    pick: 'Tarif zum Bearbeiten wählen',
    name: 'Name',
    description: 'Beschreibung',
    active: 'Im Verkauf',
    recommended: 'Empfohlen',
    trialDays: 'Testdauer (Tage)',
    prices: 'Preistabelle',
    pricesHint: 'Eine leere Zelle oder 0 heißt: diese Währung × Zeitraum ist nicht im Verkauf. Gespeichert wird erst mit „Speichern“.',
    month: 'Monat',
    year: 'Jahr',
    plusMonth: 'Plus hat keinen Monatspreis. Lass das Feld leer — der Jahrespreis steht daneben.',
    hint: 'Jahresvorschlag: {{amount}} (monatlich × 12 × 0,8). Nichts wird gespeichert, bis du ihn übernimmst und Speichern drückst.',
    useHint: 'Vorschlag übernehmen',
    features: 'Tariffunktionen',
    removal: 'Wenn du eine Funktion wegnimmst',
    retain: 'Bleibt bis zum Ende des Abos (auch bei normaler Verlängerung)',
    end: 'Fällt am Ende des bezahlten Zeitraums weg',
    removalNote: 'Niemand verliert sofort, wofür er schon bezahlt hat. „Bleibt“ hält die Funktion bei der Verlängerung. „Ende des Zeitraums“ lässt sie bis zum bezahlten Datum.',
    preview: 'Auswirkung ansehen',
    previewBusy: 'Zähle…',
    affected: 'Diese Änderung betrifft {{n}} Kunden.',
    affectedNone: 'Diese Änderung gibt keinem aktuellen Kunden eine Funktion und nimmt sie keinem weg.',
    previewFirst: 'Sieh zuerst die Auswirkung. Funktionen werden erst nach der Bestätigung gespeichert.',
    save: 'Speichern',
    saving: 'Speichern…',
    saved: 'Tarif gespeichert',
    confirmH: 'Funktionsänderung speichern?',
    confirmP: 'Vorschau: {{n}} Kunden. Entzug: {{mode}}.',
    confirmRetain: 'bis zum Ende des Abos behalten',
    confirmEnd: 'bis zum Ende des bezahlten Zeitraums',
    confirmGo: 'Trotzdem speichern',
    cancel: 'Zurück',
    subscribers: '{{n}} aktiv',
    on: 'im Verkauf',
    off: 'aus',
    previewCard: 'Kartenvorschau',
    perMonth: '/ Monat',
    perYear: '/ Jahr',
    unavailable: 'In dieser Ansicht nicht angeboten',
    tooSmall: 'Zu klein (Minimum des Zahlungsanbieters).',
  },
};
type Copy = typeof copy.pl;
const textOf = (lang: string): Copy => (lang.startsWith('pl') ? copy.pl : lang.startsWith('de') ? copy.de : copy.en);
const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''));

const toMinor = (v: string) => {
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) : Number.NaN;
};
const fromMinor = (m: number) => (m / 100).toFixed(2);
const cellKey = (interval: BillingPeriod, currency: Currency) => `${interval}-${currency}`;

function readCell(plan: AdminPlanDto, interval: BillingPeriod, currency: Currency): string {
  const n = plan.prices[interval]?.[currency]?.priceMinor;
  return n && n > 0 ? fromMinor(n) : '';
}

export function PlanModules({ items, lang, onSaved }: { items: AdminPlanDto[]; lang: string; onSaved: () => void }) {
  const P = textOf(lang);
  const [id, setId] = useState(items.find((p) => p.id === 'standard')?.id ?? items[0]?.id ?? '');
  const plan = items.find((p) => p.id === id) ?? items[0];
  if (!plan) return <p className="m-0 text-muted">{P.modules}</p>;
  return (
    <section className={cn(card, 'gap-4 p-5')} aria-labelledby="adm-plans-h" data-testid="admin-plans">
      <h2 id="adm-plans-h" className="m-0 text-[1rem] font-extrabold">{P.modules}</h2>
      <div role="tablist" aria-label={P.pick} className="flex flex-wrap gap-2">
        {items.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={p.id === plan.id}
            className={cn(btnGhost, 'h-11', p.id === plan.id && 'border-primary bg-primary-soft text-foreground')}
            onClick={() => setId(p.id)}
            data-testid={`admin-plan-${p.id}`}
          >
            {p.name}
            <span className="sr-only">, {p.active ? P.on : P.off}</span>
          </button>
        ))}
      </div>
      <Editor key={plan.id + ':' + plan.planVersion} plan={plan} plans={items} lang={lang} P={P} onSaved={onSaved} />
    </section>
  );
}

function Editor({ plan, plans, lang, P, onSaved }: { plan: AdminPlanDto; plans: AdminPlanDto[]; lang: string; P: Copy; onSaved: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const catalog = useMemo(() => {
    const map = new Map<string, PlanFeatureDto>();
    for (const p of plans) for (const f of p.features) if (!map.has(f.key)) map.set(f.key, f);
    for (const f of KNOWN_FEATURES) if (!map.has(f.key)) map.set(f.key, f);
    return [...map.values()];
  }, [plans]);
  const [name, setName] = useState(plan.name);
  const [description, setDescription] = useState(plan.description);
  const [active, setActive] = useState(plan.active);
  const [recommended, setRecommended] = useState(plan.recommended);
  const [days, setDays] = useState(String(plan.trialDays ?? TRIAL_PERIOD_DAYS));
  const [cells, setCells] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const interval of INTERVALS) for (const currency of CURRENCIES) out[cellKey(interval, currency)] = readCell(plan, interval, currency);
    return out;
  });
  const [features, setFeatures] = useState<string[]>(() => plan.features.map((f) => f.key));
  const [removal, setRemoval] = useState<'retain' | 'end_of_period'>('retain');
  const [preview, setPreview] = useState<{ key: string; removal: string; n: number } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [view, setView] = useState<BillingPeriod>(plan.tier === 'plus' ? 'year' : 'month');
  const [viewCur, setViewCur] = useState<Currency>('EUR');

  const featureKey = [...features].sort().join(',');
  const featuresDirty = featureKey !== plan.features.map((f) => f.key).sort().join(',');
  const plus = plan.tier === 'plus';
  const trial = plan.tier === 'trial';
  const hasTrial = trial || plus;

  function minorAt(interval: BillingPeriod, currency: Currency): number {
    const raw = cells[cellKey(interval, currency)]?.trim() ?? '';
    if (!raw) return 0;
    return toMinor(raw);
  }
  const badPrice = INTERVALS.some((interval) => CURRENCIES.some((currency) => {
    if (plus && interval === 'month') return false;
    if (trial) return false;
    const n = minorAt(interval, currency);
    return Number.isNaN(n) || (n > 0 && n < MIN_CHARGE[currency]);
  }));
  const badDays = hasTrial && (!Number.isInteger(Number(days)) || Number(days) < 0 || Number(days) > 60);

  function pricesBody(): AdminPlanUpdate['prices'] {
    if (trial) return undefined;
    const out: NonNullable<AdminPlanUpdate['prices']> = [];
    for (const interval of INTERVALS) {
      for (const currency of CURRENCIES) {
        if (plus && interval === 'month') continue;
        const n = minorAt(interval, currency);
        const prev = plan.prices[interval]?.[currency]?.priceMinor ?? 0;
        if (n !== prev) out.push({ interval, currency, priceMinor: Number.isNaN(n) ? 0 : n });
      }
    }
    return out.length ? out : undefined;
  }

  async function runPreview() {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.previewAdminPlanFeatures(plan.id, { features, featureRemoval: removal });
      setPreview({ key: featureKey, removal, n: r.affectedCustomers });
      return r.affectedCustomers;
    } catch (e) {
      setProblem(toProblem(e));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function persist(withFeatures: boolean) {
    setBusy(true);
    setProblem(null);
    try {
      if (hasTrial && Number(days) !== plan.trialDays) {
        const settings = await api.getAdminSettings();
        await api.updateAdminTrial({ days: Number(days), version: settings.trial.version });
      }
      const body: AdminPlanUpdate = {
        ...(name.trim() !== plan.name ? { name: name.trim() } : {}),
        ...(description.trim() !== plan.description ? { description: description.trim() } : {}),
        ...(active !== plan.active ? { active } : {}),
        ...(recommended !== plan.recommended ? { recommended } : {}),
        ...(pricesBody() ? { prices: pricesBody() } : {}),
        ...(withFeatures ? { features, featureRemoval: removal } : {}),
      };
      if (Object.keys(body).length > 0) await api.updateAdminPlan(plan.id, body);
      toast(P.saved);
      setConfirm(false);
      onSaved();
    } catch (e) {
      setProblem(toProblem(e));
      setConfirm(false);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (badPrice || badDays) return;
    if (!featuresDirty) {
      await persist(false);
      return;
    }
    const fresh = preview && preview.key === featureKey && preview.removal === removal;
    if (!fresh) {
      const n = await runPreview();
      if (n === null) return;
    }
    setConfirm(true);
  }

  const shown = minorAt(view, viewCur);
  const previewFeatures = catalog.filter((f) => features.includes(f.key));
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }} data-testid="admin-plan-editor">
        <label className="grid gap-1.5 text-[0.8rem] font-semibold">{P.name}
          <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} data-testid="admin-plan-name" />
        </label>
        <label className="grid gap-1.5 text-[0.8rem] font-semibold">{P.description}
          <Input value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-2 text-[0.875rem] font-semibold"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />{P.active}</label>
          <label className="flex items-center gap-2 text-[0.875rem] font-semibold"><input type="checkbox" checked={recommended} onChange={(e) => setRecommended(e.target.checked)} />{P.recommended}</label>
        </div>
        {hasTrial ? (
          <label className="grid gap-1.5 text-[0.8rem] font-semibold" data-testid="admin-trial-days">{P.trialDays}
            <Input type="number" min={0} max={60} value={days} onChange={(e) => setDays(e.target.value)} aria-invalid={badDays} />
          </label>
        ) : null}
        {trial ? null : (
          <fieldset className="m-0 grid gap-2 border-0 p-0" data-testid="admin-price-table">
            <legend className="text-[0.8rem] font-semibold">{P.prices}</legend>
            <p className="m-0 text-[0.8rem] text-muted">{P.pricesHint}</p>
            {plus ? <p className="m-0 text-[0.9rem] font-semibold" id="plus-month-note" data-testid="admin-plus-month">{P.plusMonth}</p> : null}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse text-[0.875rem]">
                <caption className="sr-only">{P.prices}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="px-2 py-2 text-left">{P.prices}</th>
                    {CURRENCIES.map((c) => <th key={c} scope="col" className="px-2 py-2 text-left">{c}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {INTERVALS.map((interval) => (
                    <tr key={interval} className="border-t border-border">
                      <th scope="row" className="px-2 py-2 text-left">{interval === 'month' ? P.month : P.year}</th>
                      {CURRENCIES.map((currency) => {
                        const locked = plus && interval === 'month';
                        const n = minorAt(interval, currency);
                        const invalid = !locked && !trial && !Number.isNaN(n) && n > 0 && n < MIN_CHARGE[currency];
                        const month = minorAt('month', currency);
                        const hint = interval === 'year' && month > 0 ? yearlyHintMinor(month) : null;
                        return (
                          <td key={currency} className="px-2 py-2 align-top">
                            <input
                              inputMode="decimal"
                              aria-label={`${plan.name} ${currency} ${interval === 'month' ? P.month : P.year}`}
                              aria-invalid={invalid || undefined}
                              disabled={locked}
                              aria-describedby={locked ? 'plus-month-note' : undefined}
                              value={locked ? '' : cells[cellKey(interval, currency)]}
                              onChange={(e) => setCells((s) => ({ ...s, [cellKey(interval, currency)]: e.target.value }))}
                              className="h-10 w-full rounded-[8px] border border-border bg-surface px-2 disabled:cursor-not-allowed disabled:bg-surface2"
                              data-testid={`admin-price-${plan.id}-${interval}-${currency}`}
                            />
                            {invalid ? <span className="mt-1 block text-[0.75rem] text-bad">{P.tooSmall}</span> : null}
                            {hint !== null ? (
                              <span className="mt-1 block text-[0.75rem] text-muted" data-testid={`admin-hint-${currency}`}>
                                {fill(P.hint, { amount: formatMoney(hint, currency, lang) })}
                                <button
                                  type="button"
                                  className="mt-1 block font-semibold text-primary underline"
                                  onClick={() => setCells((s) => ({ ...s, [cellKey('year', currency)]: fromMinor(hint) }))}
                                  data-testid={`admin-hint-apply-${currency}`}
                                >
                                  {P.useHint}
                                </button>
                              </span>
                            ) : null}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </fieldset>
        )}
        <fieldset className="m-0 grid gap-2 border-0 p-0">
          <legend className="text-[0.8rem] font-semibold">{P.features}</legend>
          {catalog.map((f) => (
            <label key={f.key} className="flex items-center gap-2 text-[0.875rem]">
              <input
                type="checkbox"
                checked={features.includes(f.key)}
                onChange={(e) => setFeatures((xs) => (e.target.checked ? [...xs, f.key] : xs.filter((k) => k !== f.key)))}
              />
              {featureLabel(f, lang)}
            </label>
          ))}
          <legend className="mt-2 text-[0.8rem] font-semibold">{P.removal}</legend>
          <label className="flex items-start gap-2 text-[0.875rem]"><input type="radio" name="removal" checked={removal === 'retain'} onChange={() => setRemoval('retain')} />{P.retain}</label>
          <label className="flex items-start gap-2 text-[0.875rem]"><input type="radio" name="removal" checked={removal === 'end_of_period'} onChange={() => setRemoval('end_of_period')} />{P.end}</label>
          <p className="m-0 text-[0.8rem] text-muted">{P.removalNote}</p>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={btnGhost} disabled={busy || !featuresDirty} onClick={() => void runPreview()} data-testid="admin-features-preview">
              {busy ? P.previewBusy : P.preview}
            </button>
            {preview && preview.key === featureKey && preview.removal === removal ? (
              <p className="m-0 text-[0.9rem] font-semibold" data-testid="admin-features-affected" role="status">
                {preview.n === 0 ? P.affectedNone : fill(P.affected, { n: preview.n })}
              </p>
            ) : featuresDirty ? <p className="m-0 text-[0.8rem] text-muted">{P.previewFirst}</p> : null}
          </div>
        </fieldset>
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        <div className="flex justify-end">
          <button type="submit" className={btnPrimary} disabled={busy || badPrice || badDays} data-testid="admin-plan-save">{busy ? P.saving : P.save}</button>
        </div>
      </form>
      <aside className="rounded-[16px] border border-border bg-surface2/40 p-4" aria-label={P.previewCard} data-testid="admin-plan-preview">
        <h3 className="m-0 text-[0.8rem] font-bold uppercase tracking-wide text-muted">{P.previewCard}</h3>
        <div className="mt-2 flex flex-wrap gap-1">
          {(['month', 'year'] as const).map((p) => (
            <button key={p} type="button" aria-pressed={view === p} className={cn(btnGhost, 'h-9', view === p && 'border-primary')} onClick={() => setView(p)}>{p === 'month' ? P.month : P.year}</button>
          ))}
          {CURRENCIES.map((c) => (
            <button key={c} type="button" aria-pressed={viewCur === c} className={cn(btnGhost, 'h-9', viewCur === c && 'border-primary')} onClick={() => setViewCur(c)}>{c}</button>
          ))}
        </div>
        <article className={cn('mt-3 rounded-lg border bg-surface p-4', recommended && 'border-primary', plus && view === 'month' && 'opacity-70')} aria-labelledby="adm-preview-h">
          <h4 id="adm-preview-h" className="m-0">{name || plan.name}</h4>
          {description ? <p className="m-0 mt-1 text-[0.85rem] text-muted">{description}</p> : null}
          <p className="my-2 text-[1.6rem] font-extrabold">
            {plus && view === 'month' ? P.plusMonth : shown > 0 ? <>{formatMoney(shown, viewCur, lang)} <small className="text-[0.85rem] font-semibold text-muted">{view === 'year' ? P.perYear : P.perMonth}</small></> : P.unavailable}
          </p>
          <ul className="m-0 list-none p-0 text-[0.875rem]">
            {previewFeatures.map((f) => <li key={f.key}>{featureLabel(f, lang)}</li>)}
          </ul>
        </article>
        <p className="m-0 mt-2 text-[0.8rem] text-muted">{fill(P.subscribers, { n: plan.subscribers })}</p>
      </aside>
      {confirm ? (
        <Dialog open onOpenChange={(o) => { if (!o && !busy) setConfirm(false); }}>
          <DialogContent title={P.confirmH} description={fill(P.confirmP, { n: preview?.n ?? 0, mode: removal === 'retain' ? P.confirmRetain : P.confirmEnd })} data-testid="admin-features-confirm">
            <div className="flex justify-end gap-2">
              <button type="button" className={btnGhost} disabled={busy} onClick={() => setConfirm(false)}>{P.cancel}</button>
              <button type="button" className={btnPrimary} disabled={busy} onClick={() => void persist(true)} data-testid="admin-features-confirm-go">{P.confirmGo}</button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
