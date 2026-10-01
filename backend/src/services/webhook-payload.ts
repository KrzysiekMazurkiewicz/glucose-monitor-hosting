/**
 * Minimalizacja danych przed zapisem do `webhook_events.payload` (RODO / PCI).
 * Zamiast całego zdarzenia Stripe (może zawierać dane karty, billing_details, e-mail, adres) zapisujemy WYŁĄCZNIE pola,
 * które czytają handlery (`dispatch` w webhooks.ts) i ponowne przetwarzanie (`processWebhookEvent` czyta `created` i `data.object`).
 * Whitelista, nie blacklista: nowe pola Stripe nie trafiają do bazy, dopóki ktoś ich tu świadomie nie doda.
 */
type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const scalar = (v: unknown) => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : undefined);

/** Tylko klucze `gh_*` (nasze identyfikatory) i tylko wartości tekstowe, max 200 znaków. Reszta metadanych klienta Stripe jest pomijana. */
export function pickMetadata(m: unknown): Obj | undefined {
  if (!isObj(m)) return undefined;
  const out: Obj = {};
  for (const [k, v] of Object.entries(m)) if (/^gh_[a-z0-9_]{1,60}$/i.test(k) && typeof v === 'string') out[k] = v.slice(0, 200);
  return Object.keys(out).length ? out : undefined;
}

const compact = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const SCALAR_KEYS = [
  'id', 'object', 'mode', 'status', 'currency', 'billing_reason', 'cancel_at_period_end', 'current_period_end',
  'amount', 'amount_paid', 'amount_received', 'amount_due', 'total_excluding_tax',
] as const;
const STRING_REF_KEYS = ['subscription', 'invoice', 'charge'] as const; // w zdarzeniach bywają rozwinięte do obiektu – wtedy zapisujemy samo `id`

export function minimizeStripeObject(obj: unknown): Obj {
  if (!isObj(obj)) return {};
  const out: Obj = {};
  for (const k of SCALAR_KEYS) out[k] = scalar(obj[k]);
  for (const k of STRING_REF_KEYS) out[k] = str(obj[k]) ?? (isObj(obj[k]) ? str(obj[k].id) : undefined);
  out.metadata = pickMetadata(obj.metadata);
  const sd = obj.subscription_details;
  if (isObj(sd)) out.subscription_details = compact({ metadata: pickMetadata(sd.metadata) });
  const psd = obj.parent?.subscription_details;
  if (isObj(psd)) out.parent = { subscription_details: compact({ metadata: pickMetadata(psd.metadata) }) };
  const line = Array.isArray(obj.lines?.data) ? obj.lines.data[0] : undefined;
  if (isObj(line)) out.lines = { data: [{ period: compact({ end: num(line.period?.end) }) }] };
  const lpe = obj.last_payment_error;
  if (isObj(lpe)) out.last_payment_error = compact({ code: str(lpe.code) }); // bez payment_method / message / decline_code
  return compact(out);
}

/** Zdarzenie w zredukowanej postaci, kompatybilne z handlerami: `{ id, object, type, created, data: { object } }`. */
export function minimizeStripeEvent(raw: unknown, ev: { id: string; type: string }): Obj {
  const r: Obj = isObj(raw) ? raw : {};
  return compact({
    id: ev.id, object: 'event', type: ev.type, created: num(r.created) ?? (Number.isFinite(Number(r.created)) ? Number(r.created) : undefined),
    livemode: typeof r.livemode === 'boolean' ? r.livemode : undefined,
    data: { object: minimizeStripeObject(r.data?.object) },
  });
}
