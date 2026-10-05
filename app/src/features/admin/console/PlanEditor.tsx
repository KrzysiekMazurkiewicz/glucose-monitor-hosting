import { Check } from 'lucide-react';
import { useMemo, useState, type KeyboardEvent } from 'react';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import { KNOWN_FEATURES, type AdminPlanDto, type AdminPlanUpdate, type BillingPeriod, type Currency, type PlanFeatureDto, type ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { isScreenFeatureKey } from '@/features/entitlements/screenCatalog';
import { featureLabel, MIN_CHARGE, yearlyHintMinor } from '@/features/plans/offer';
import { clearCachedPlans } from '@/features/pricing/plansCache';
import { useAsync } from '@/lib/async';
import { formatMoney } from '@/lib/format';
import { local } from '@/lib/storage';
import { cn } from '@/lib/utils';
import { AapsSaleWarning, PlanFeatureTable } from './PlanFeatureTable';
import { blocksPurchasableAaps, builderOffFromRunner, draftFrom, plansStamp, withHold } from './planFeatures';
import { btnGhost, btnPrimary, card, useNarrow } from './shared';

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
    removal: 'Gdy odznaczasz funkcję',
    retain: 'Obecni klienci zachowują ją do końca subskrypcji, także po odnowieniu.',
    end: 'Obecni klienci mają ją do końca już opłaconego okresu, potem znika.',
    removalNote: 'Nikomu nic nie znika od razu. Odznaczona funkcja przestaje trafiać do nowych klientów planu. Obecni klienci zachowują ją według wybranej opcji. Podgląd mówi, ilu obecnych klientów planu ta zmiana dotyczy.',
    preview: 'Podgląd skutków',
    previewBusy: 'Liczę…',
    affected: 'Ta zmiana dotyczy {{n}} klientów.',
    affectedNone: 'Ta zmiana nie odbiera ani nie dodaje funkcji żadnemu obecnemu klientowi.',
    previewFirst: 'Najpierw zobacz podgląd skutków. Zapis funkcji jest dopiero po potwierdzeniu.',
    save: 'Zapisz',
    saving: 'Zapisywanie…',
    saved: 'Zapisano plan',
    confirmH: 'Zapisać zmianę funkcji planu?',
    confirmP: 'Zmiana dotyczy {{n}} obecnych klientów tego planu. {{mode}} Nowi klienci planu nie dostaną odznaczonych funkcji.',
    confirmOne: 'Zmiana dotyczy 1 obecnego klienta tego planu. {{mode}} Nowi klienci planu nie dostaną odznaczonych funkcji.',
    confirmNone: 'Zmiana nie dotyczy żadnego obecnego klienta tego planu. Nowi klienci planu nie dostaną odznaczonych funkcji.',
    confirmRetain: 'Zachowają odznaczone funkcje do końca subskrypcji, także po odnowieniu, więc nic im nie znika.',
    confirmEnd: 'Zachowają odznaczone funkcje tylko do końca już opłaconego okresu, potem je stracą.',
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
    view: 'Widok funkcji',
    viewTable: 'Tabela',
    viewTabs: 'Zakładki',
    matrixCaption: 'Pozycje menu konta. Włączony przełącznik oznacza, że plan zawiera tę pozycję.',
    snapshot: 'Dodanie funkcji działa od razu: obecni klienci tego planu dostają ją natychmiast.',
    dirty: 'Niezapisane zmiany: {{n}}',
    discard: 'Odrzuć',
    always: 'Zawsze dostępne',
    alwaysNote: 'Start, Osoby oraz Plan i faktury są w każdym planie. Nie da się ich tu wyłączyć.',
    aapsWarn: 'Niekupowalne: budowanie APK jest wyłączone na serwerze',
    savedSome: 'Zapisano: {{names}}.',
    failedSome: 'Nie zapisano: {{names}}.',
    savedMany: 'Zapisano plany',
    confirmMany: 'Zmiany funkcji dotyczą obecnych klientów planów, które edytujesz. {{mode}} Nowi klienci nie dostaną odznaczonych funkcji.',
    cell: '{{feature}} w planie {{plan}}',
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
    removal: 'When you turn a feature off',
    retain: 'Current customers keep it until the end of their subscription, including renewals.',
    end: 'Current customers keep it until the end of the period they already paid for, then it drops.',
    removalNote: 'Nothing disappears at once. A feature you turn off stops being given to new customers of the plan. Current customers keep it as chosen here. The preview says how many current customers of the plan this change touches.',
    preview: 'Preview the effect',
    previewBusy: 'Counting…',
    affected: 'This change affects {{n}} customers.',
    affectedNone: 'This change does not add or remove a feature for any current customer.',
    previewFirst: 'Preview the effect first. Feature changes are saved only after you confirm.',
    save: 'Save',
    saving: 'Saving…',
    saved: 'Plan saved',
    confirmH: 'Save the plan feature change?',
    confirmP: 'This change affects {{n}} current customers of this plan. {{mode}} New customers of the plan will not get the features you turned off.',
    confirmOne: 'This change affects 1 current customer of this plan. {{mode}} New customers of the plan will not get the features you turned off.',
    confirmNone: 'No current customer of this plan is affected. New customers of the plan will not get the features you turned off.',
    confirmRetain: 'They keep the turned-off features until the end of their subscription, including renewals, so nothing is taken away.',
    confirmEnd: 'They keep the turned-off features only until the end of the period they already paid for, then they lose them.',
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
    view: 'Feature view',
    viewTable: 'Table',
    viewTabs: 'Tabs',
    matrixCaption: 'Account menu items. A switch on means the plan includes that item.',
    snapshot: 'Adding a feature applies at once: current customers of that plan receive it immediately.',
    dirty: 'Unsaved changes: {{n}}',
    discard: 'Discard',
    always: 'Always available',
    alwaysNote: 'Start, People and Plan & invoices are in every plan. They cannot be turned off here.',
    aapsWarn: 'Not for sale: APK building is switched off on the server',
    savedSome: 'Saved: {{names}}.',
    failedSome: 'Not saved: {{names}}.',
    savedMany: 'Plans saved',
    confirmMany: 'These feature changes affect current customers of the plans you edit. {{mode}} New customers will not get the features you turned off.',
    cell: '{{feature}} in the {{plan}} plan',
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
    removal: 'Wenn du eine Funktion abschaltest',
    retain: 'Aktuelle Kunden behalten sie bis zum Ende ihres Abos, auch bei Verlängerungen.',
    end: 'Aktuelle Kunden behalten sie bis zum Ende des bereits bezahlten Zeitraums, danach entfällt sie.',
    removalNote: 'Nichts verschwindet sofort. Eine abgeschaltete Funktion wird neuen Kunden des Tarifs nicht mehr gegeben. Aktuelle Kunden behalten sie wie hier gewählt. Die Vorschau sagt, wie viele aktuelle Kunden des Tarifs die Änderung betrifft.',
    preview: 'Auswirkung ansehen',
    previewBusy: 'Zähle…',
    affected: 'Diese Änderung betrifft {{n}} Kunden.',
    affectedNone: 'Diese Änderung gibt keinem aktuellen Kunden eine Funktion und nimmt sie keinem weg.',
    previewFirst: 'Sieh zuerst die Auswirkung. Funktionen werden erst nach der Bestätigung gespeichert.',
    save: 'Speichern',
    saving: 'Speichern…',
    saved: 'Tarif gespeichert',
    confirmH: 'Änderung der Tariffunktionen speichern?',
    confirmP: 'Die Änderung betrifft {{n}} aktuelle Kunden dieses Tarifs. {{mode}} Neue Kunden des Tarifs erhalten die abgeschalteten Funktionen nicht.',
    confirmOne: 'Die Änderung betrifft 1 aktuellen Kunden dieses Tarifs. {{mode}} Neue Kunden des Tarifs erhalten die abgeschalteten Funktionen nicht.',
    confirmNone: 'Kein aktueller Kunde dieses Tarifs ist betroffen. Neue Kunden des Tarifs erhalten die abgeschalteten Funktionen nicht.',
    confirmRetain: 'Sie behalten die abgeschalteten Funktionen bis zum Ende des Abos, auch bei Verlängerungen, es wird also nichts weggenommen.',
    confirmEnd: 'Sie behalten die abgeschalteten Funktionen nur bis zum Ende des bereits bezahlten Zeitraums, danach verlieren sie sie.',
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
    view: 'Funktionsansicht',
    viewTable: 'Tabelle',
    viewTabs: 'Reiter',
    matrixCaption: 'Punkte des Kontomenüs. Ein eingeschalteter Schalter bedeutet, dass der Tarif den Punkt enthält.',
    snapshot: 'Eine hinzugefügte Funktion gilt sofort: bisherige Kunden dieses Tarifs bekommen sie gleich.',
    dirty: 'Ungespeicherte Änderungen: {{n}}',
    discard: 'Verwerfen',
    always: 'Immer verfügbar',
    alwaysNote: 'Start, Personen und Tarif & Rechnungen sind in jedem Tarif. Sie lassen sich hier nicht ausschalten.',
    aapsWarn: 'Nicht kaufbar: APK-Builds sind auf dem Server ausgeschaltet',
    savedSome: 'Gespeichert: {{names}}.',
    failedSome: 'Nicht gespeichert: {{names}}.',
    savedMany: 'Tarife gespeichert',
    confirmMany: 'Diese Funktionsänderungen betreffen aktuelle Kunden der bearbeiteten Tarife. {{mode}} Neue Kunden erhalten die abgeschalteten Funktionen nicht.',
    cell: '{{feature}} im Tarif {{plan}}',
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

export const PLAN_VIEW_KEY = 'gh-admin-plans-view';

function initialView(): 'table' | 'tabs' {
  try {
    const saved = local()?.getItem(PLAN_VIEW_KEY);
    if (saved === 'table' || saved === 'tabs') return saved;
  } catch {
    /* storage unavailable */
  }
  if (typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 1024px)').matches) return 'table';
  return 'tabs';
}

function rememberView(v: 'table' | 'tabs') {
  try {
    local()?.setItem(PLAN_VIEW_KEY, v);
  } catch {
    /* storage unavailable */
  }
}

export function PlanModules({ items, lang, onSaved }: { items: AdminPlanDto[]; lang: string; onSaved: () => void }) {
  const api = useApi();
  const P = textOf(lang);
  const builds = useAsync((signal) => api.getAdminBuilds({ signal }), [api]);
  const builderOff = builderOffFromRunner(builds.data?.runner.state);
  const [view, setView] = useState<'table' | 'tabs'>(initialView);
  const [id, setId] = useState(items.find((p) => p.id === 'standard')?.id ?? items[0]?.id ?? '');
  const [draft, setDraft] = useState<Record<string, string[]>>(() => draftFrom(items));
  const [hold, setHold] = useState<Record<string, string[]> | null>(null);
  const stamp = plansStamp(items);
  const [seen, setSeen] = useState(stamp);
  if (seen !== stamp) {
    const keep = hold;
    setSeen(stamp);
    if (hold) setHold(null);
    setDraft(withHold(draftFrom(items), keep));
  }
  const plan = items.find((p) => p.id === id) ?? items[0];
  const builderState = builds.status === 'success' ? (builderOff ? 'off' : 'on') : builds.status;

  function choose(next: 'table' | 'tabs') {
    setView(next);
    rememberView(next);
  }

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (index + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
    const target = items[next];
    if (!target) return;
    setId(target.id);
    e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  if (!plan) return <p className="m-0 text-muted">{P.modules}</p>;
  return (
    <section className={cn(card, 'gap-4 p-5')} aria-labelledby="adm-plans-h" data-testid="admin-plans" data-builder={builderState}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="adm-plans-h" className="m-0 text-[1rem] font-extrabold">{P.modules}</h2>
        <div role="group" aria-label={P.view} className="flex flex-wrap gap-2">
          {(['table', 'tabs'] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              className={cn(
                'inline-flex h-11 items-center gap-2 rounded-[9px] border-2 bg-surface px-3 text-[0.8rem]',
                view === v ? 'border-foreground font-extrabold underline decoration-2 decoration-foreground underline-offset-4' : 'border-border font-semibold',
              )}
              onClick={() => choose(v)}
              data-testid={`admin-plans-view-${v}`}
            >
              {view === v ? <Check aria-hidden="true" className="h-4 w-4" strokeWidth={3} /> : <span aria-hidden="true" className="inline-block h-4 w-4" />}
              {v === 'table' ? P.viewTable : P.viewTabs}
            </button>
          ))}
        </div>
      </div>
      {view === 'table' ? (
        <PlanFeatureTable
          plans={items}
          lang={lang}
          P={P}
          builderOff={builderOff}
          draft={draft}
          setDraft={setDraft}
          onHold={setHold}
          onSaved={onSaved}
        />
      ) : (
        <>
          <div role="tablist" aria-label={P.pick} className="flex flex-wrap gap-2">
            {items.map((p, index) => {
              const selected = p.id === plan.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  id={`admin-plan-tab-${p.id}`}
                  aria-selected={selected}
                  aria-controls={`admin-plan-panel-${p.id}`}
                  tabIndex={0}
                  className={cn(
                    'inline-flex h-11 items-center gap-2 rounded-[9px] border-2 bg-surface px-3 text-[0.8rem]',
                    selected ? 'border-foreground font-extrabold underline decoration-2 decoration-foreground underline-offset-4' : 'border-border font-semibold',
                  )}
                  onClick={() => setId(p.id)}
                  onKeyDown={(e) => onTabKey(e, index)}
                  data-testid={`admin-plan-${p.id}`}
                >
                  {selected ? <Check aria-hidden="true" className="h-4 w-4" strokeWidth={3} /> : <span aria-hidden="true" className="inline-block h-4 w-4" />}
                  {p.name}
                  <span className="sr-only">, {p.active ? P.on : P.off}</span>
                </button>
              );
            })}
          </div>
          <div role="tabpanel" className="min-w-0" id={`admin-plan-panel-${plan.id}`} aria-labelledby={`admin-plan-tab-${plan.id}`}>
            <Editor key={plan.id + ':' + plan.planVersion} plan={plan} plans={items} lang={lang} P={P} builderOff={builderOff} onSaved={onSaved} />
          </div>
        </>
      )}
    </section>
  );
}

function Editor({ plan, plans, lang, P, builderOff, onSaved }: { plan: AdminPlanDto; plans: AdminPlanDto[]; lang: string; P: Copy; builderOff: boolean; onSaved: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const narrow = useNarrow();
  const catalog = useMemo(() => {
    const map = new Map<string, PlanFeatureDto>();
    for (const p of plans) for (const f of p.features) if (!map.has(f.key)) map.set(f.key, f);
    for (const f of KNOWN_FEATURES) if (!map.has(f.key)) map.set(f.key, f);
    // Menu screens are edited in the matrix. A save from these tabs still keeps their keys.
    return [...map.values()].filter((f) => !isScreenFeatureKey(f.key));
  }, [plans]);
  const [name, setName] = useState(plan.name);
  const [description, setDescription] = useState(plan.description);
  const [active, setActive] = useState(plan.active);
  const [recommended, setRecommended] = useState(plan.recommended);
  const [days, setDays] = useState(String(plan.trialDays ?? 14));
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
  const [saleAttempt, setSaleAttempt] = useState(false);
  const [view, setView] = useState<BillingPeriod>(plan.tier === 'plus' ? 'year' : 'month');
  const [viewCur, setViewCur] = useState<Currency>('EUR');

  const featureKey = [...features].sort().join(',');
  const featuresDirty = featureKey !== plan.features.map((f) => f.key).sort().join(',');
  const saleBlocked = blocksPurchasableAaps({
    builderOff,
    active,
    wasActive: plan.active,
    features,
    hadAaps: plan.features.some((f) => f.key === 'aaps_build'),
    featuresDirty,
  });
  const aapsOn = features.includes('aaps_build');
  const plus = plan.tier === 'plus';
  const trial = plan.tier === 'trial';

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
  const badDays = trial && (!Number.isInteger(Number(days)) || Number(days) < 1 || Number(days) > 90);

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
      const body: AdminPlanUpdate = {
        ...(name.trim() !== plan.name ? { name: name.trim() } : {}),
        ...(description.trim() !== plan.description ? { description: description.trim() } : {}),
        ...(active !== plan.active ? { active } : {}),
        ...(recommended !== plan.recommended ? { recommended } : {}),
        ...(trial && Number(days) !== plan.trialDays ? { trialDays: Number(days) } : {}),
        ...(pricesBody() ? { prices: pricesBody() } : {}),
        ...(withFeatures ? { features, featureRemoval: removal } : {}),
      };
      await api.updateAdminPlan(plan.id, body);
      clearCachedPlans(); // the storefront's catalogue (cached 5 minutes in this browser) is out of date now: the next read asks the API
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
    if (saleBlocked) {
      setSaleAttempt(true);
      return;
    }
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

  function priceCell(interval: BillingPeriod, currency: Currency) {
    const locked = plus && interval === 'month';
    const n = minorAt(interval, currency);
    const invalid = !locked && !trial && !Number.isNaN(n) && n > 0 && n < MIN_CHARGE[currency];
    const month = minorAt('month', currency);
    const hint = interval === 'year' && month > 0 ? yearlyHintMinor(month) : null;
    const period = interval === 'month' ? P.month : P.year;
    return (
      <div className="min-w-0">
        <input
          inputMode="decimal"
          aria-label={`${plan.name} ${currency} ${period}`}
          aria-invalid={invalid || undefined}
          disabled={locked}
          aria-describedby={locked ? 'plus-month-note' : undefined}
          value={locked ? '' : cells[cellKey(interval, currency)]}
          onChange={(e) => setCells((s) => ({ ...s, [cellKey(interval, currency)]: e.target.value }))}
          className="h-10 w-full min-w-0 rounded-[8px] border border-border bg-surface px-2 text-foreground disabled:cursor-not-allowed disabled:bg-surface2"
          data-testid={`admin-price-${plan.id}-${interval}-${currency}`}
        />
        {invalid ? <span className="mt-1 block text-[0.75rem] text-bad">{P.tooSmall}</span> : null}
        {hint !== null ? (
          <span className="mt-1 block break-words text-[0.75rem] text-muted" data-testid={`admin-hint-${currency}`}>
            {fill(P.hint, { amount: formatMoney(hint, currency, lang) })}
            <button
              type="button"
              className="mt-1 block text-left font-semibold text-primary underline"
              onClick={() => setCells((s) => ({ ...s, [cellKey('year', currency)]: fromMinor(hint) }))}
              data-testid={`admin-hint-apply-${currency}`}
            >
              {P.useHint}
            </button>
          </span>
        ) : null}
      </div>
    );
  }

  const shown = minorAt(view, viewCur);
  const previewFeatures = catalog.filter((f) => features.includes(f.key) && !isScreenFeatureKey(f.key));
  return (
    <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
      <form className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }} data-testid="admin-plan-editor">
        <label className="grid gap-1.5 text-[0.8rem] font-semibold">{P.name}
          <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} data-testid="admin-plan-name" />
        </label>
        <label className="grid gap-1.5 text-[0.8rem] font-semibold">{P.description}
          <Input value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <div className="flex flex-wrap gap-4">
          <label className="flex min-w-0 items-center gap-2 text-[0.875rem] font-semibold">
            <input
              type="checkbox"
              className="shrink-0"
              checked={active}
              disabled={builderOff && aapsOn && !active}
              aria-describedby={builderOff && aapsOn ? 'admin-aaps-sale' : undefined}
              onChange={(e) => {
                if (e.target.checked && builderOff && aapsOn) {
                  setSaleAttempt(true);
                  return;
                }
                setSaleAttempt(false);
                setActive(e.target.checked);
              }}
            />
            <span className="min-w-0">{P.active}</span>
          </label>
          <label className="flex min-w-0 items-center gap-2 text-[0.875rem] font-semibold"><input type="checkbox" className="shrink-0" checked={recommended} onChange={(e) => setRecommended(e.target.checked)} /><span className="min-w-0">{P.recommended}</span></label>
        </div>
        {trial ? (
          <label className="grid gap-1.5 text-[0.8rem] font-semibold">{P.trialDays}
            <Input type="number" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} aria-invalid={badDays} />
          </label>
        ) : (
          <fieldset className="m-0 grid min-w-0 gap-2 border-0 p-0" data-testid="admin-price-table">
            <legend className="text-[0.8rem] font-semibold">{P.prices}</legend>
            <p className="m-0 break-words text-[0.8rem] text-muted">{P.pricesHint}</p>
            {plus ? <p className="m-0 break-words text-[0.9rem] font-semibold" id="plus-month-note" data-testid="admin-plus-month">{P.plusMonth}</p> : null}
            {narrow ? (
              <div className="grid gap-3" data-testid="admin-price-cards">
                {INTERVALS.map((interval) => (
                  <div key={interval} className="grid min-w-0 gap-3 rounded-xl border border-border bg-surface2 p-3">
                    <h3 className="m-0 text-[0.85rem] font-extrabold">{interval === 'month' ? P.month : P.year}</h3>
                    {CURRENCIES.map((currency) => (
                      <div key={currency} className="grid min-w-0 gap-1">
                        <span className="text-[0.8rem] font-semibold">{currency}</span>
                        {priceCell(interval, currency)}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard access to the scrollport when the table is wider than the pane
              <div className="min-w-0 overflow-x-auto" tabIndex={0} role="region" aria-label={P.prices}>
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
                        {CURRENCIES.map((currency) => (
                          <td key={currency} className="px-2 py-2 align-top">{priceCell(interval, currency)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </fieldset>
        )}
        <fieldset className="m-0 grid gap-2 border-0 p-0">
          <legend className="text-[0.8rem] font-semibold">{P.features}</legend>
          {catalog.map((f) => (
            <label key={f.key} className="flex min-w-0 items-start gap-2 text-[0.875rem]">
              <input
                type="checkbox"
                className="mt-1 shrink-0"
                checked={features.includes(f.key)}
                onChange={(e) => setFeatures((xs) => (e.target.checked ? [...xs, f.key] : xs.filter((k) => k !== f.key)))}
              />
              <span className="min-w-0 break-words">{featureLabel(f, lang)}</span>
            </label>
          ))}
          {builderOff && aapsOn ? <AapsSaleWarning id="admin-aaps-sale" text={P.aapsWarn} testId="admin-aaps-unpurchasable" /> : null}
          {saleAttempt && saleBlocked ? <p role="alert" data-testid="admin-aaps-block" className="m-0 text-[0.9rem] font-semibold text-warn">{P.aapsWarn}</p> : null}
          <legend className="mt-2 text-[0.8rem] font-semibold">{P.removal}</legend>
          <label className="flex min-w-0 items-start gap-2 text-[0.875rem]"><input type="radio" name="removal" className="mt-1 shrink-0" checked={removal === 'retain'} onChange={() => setRemoval('retain')} /><span className="min-w-0 break-words">{P.retain}</span></label>
          <label className="flex min-w-0 items-start gap-2 text-[0.875rem]"><input type="radio" name="removal" className="mt-1 shrink-0" checked={removal === 'end_of_period'} onChange={() => setRemoval('end_of_period')} /><span className="min-w-0 break-words">{P.end}</span></label>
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
      <aside className="min-w-0 rounded-[16px] border border-border bg-surface2/40 p-4" aria-label={P.previewCard} data-testid="admin-plan-preview">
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
          <DialogContent title={P.confirmH} description={fill((preview?.n ?? 0) === 0 ? P.confirmNone : preview?.n === 1 ? P.confirmOne : P.confirmP, { n: preview?.n ?? 0, mode: removal === 'retain' ? P.confirmRetain : P.confirmEnd })} data-testid="admin-features-confirm">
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
