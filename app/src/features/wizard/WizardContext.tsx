import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import type { BillingPeriod, Currency, DataSourceType, GlucoseUnits, NsLanguage, PaymentMethodType, PlanTier, WireUnits } from '@/api/types';
import type { LangCode } from '@/config';
import { loadCountryHint } from '@/features/landing/countryHint';
import { isLang } from '@/i18n';
import { NS_DEFAULT_THRESHOLDS_MGDL, THRESHOLD_KEYS, convertDisplay, mgdlToDisplay, type SettingsIssue, type ThresholdKey } from '@/lib/instanceSettings';
import { emitSessionExpired } from '@/lib/sessionEvents';
import { readJson, session, writeJson } from '@/lib/storage';

export interface Consents {
  terms: boolean;
  health: boolean;
  adult: boolean;
  marketing: boolean;
}

/** openapi InstanceSettings thresholds: bgLow = "urgent low", bgTargetBottom = "low", bgTargetTop = "high", bgHigh = "urgent high" */
export type ThKey = ThresholdKey;

export interface AlarmFlags {
  high: boolean;
  low: boolean;
  urgentHigh: boolean;
  urgentLow: boolean;
}
export const wireUnits = (u: GlucoseUnits) => (u === 'mmol' ? ('mmol' as const) : ('mg/dl' as const));

/** Everything the wizard remembers across steps. Nothing secret lives here (it is persisted to sessionStorage). */
export interface Draft {
  plan: PlanTier;
  period: BillingPeriod;
  currency: Currency;
  currencyTouched: boolean;
  /** country of the account (ISO 3166-1 alpha-2), '' = not chosen yet. Pre-filled from GET /v1/country/hint in step 1, sent with the sign-up and the checkout. */
  country: string;
  email: string;
  authMode: 'password' | 'magic_link';
  consents: Consents;
  subdomain: string;
  units: GlucoseUnits;
  /** the optional "Instance settings" section is switched on → `instanceSettings` goes into POST /v1/checkout; off → not sent at all */
  customize: boolean;
  /** display strings in the CURRENT `units` (mg/dL or mmol/L) – always one unit, converted on a unit switch. '' = not sent (Nightscout default) */
  th: Record<ThKey, string>;
  /**
   * Exact values before the last unit switch (`th` in `units`, and what the conversion showed): switching straight back restores untouched
   * fields exactly (55 mg/dL → 3.1 mmol/L → 55 mg/dL, not 56) – the display rounds to 0.1 mmol/L, so converting the rounded text would drift.
   */
  thOrigin?: { units: WireUnits; th: Record<ThKey, string>; shown: Record<ThKey, string> };
  alarm: AlarmFlags;
  /** timeago alarms: on/off + minutes ('' = Nightscout default: warn 15, urgent 30) */
  timeago: { warnOn: boolean; warnMins: string; urgentOn: boolean; urgentMins: string };
  /** the customer explicitly confirmed switching a low-glucose alarm off (required while alarm.low / alarm.urgentLow is off) */
  lowAlarmAck: boolean;
  /** Nightscout LANGUAGE ('' = follow `nsLang`, not sent) */
  isLanguage: NsLanguage | '';
  /** metadata only – never credentials ('' = not sent) */
  dataSource: DataSourceType | '';
  timeZone: string;
  nsLang: LangCode;
  /** e-mail of the account created by POST /v1/signup (persisted: it survives the trip to Stripe and back; the session itself lives in the adapter) */
  accountCreated: string | null;
  pay: PaymentMethodType;
  renewOk: boolean;
}

/** In memory only – never persisted. */
export interface Secrets {
  password: string;
  apiSecret: string;
}

const KEY = 'gh-wizard-v2';

function defaultTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Warsaw';
  } catch {
    return 'Europe/Warsaw';
  }
}

function thDefaults(units: GlucoseUnits): Record<ThKey, string> {
  const w = wireUnits(units);
  return {
    bgLow: mgdlToDisplay(NS_DEFAULT_THRESHOLDS_MGDL.bgLow, w),
    bgTargetBottom: mgdlToDisplay(NS_DEFAULT_THRESHOLDS_MGDL.bgTargetBottom, w),
    bgTargetTop: mgdlToDisplay(NS_DEFAULT_THRESHOLDS_MGDL.bgTargetTop, w),
    bgHigh: mgdlToDisplay(NS_DEFAULT_THRESHOLDS_MGDL.bgHigh, w),
  };
}

export function defaultDraft(lang: string): Draft {
  return {
    plan: 'trial',
    period: 'month',
    currency: 'EUR',
    currencyTouched: false,
    country: '',
    email: '',
    authMode: 'password',
    consents: { terms: false, health: false, adult: false, marketing: false },
    subdomain: '',
    units: 'mgdl',
    customize: false,
    th: thDefaults('mgdl'),
    alarm: { high: true, low: true, urgentHigh: true, urgentLow: true },
    timeago: { warnOn: true, warnMins: '', urgentOn: true, urgentMins: '' },
    lowAlarmAck: false,
    isLanguage: '',
    dataSource: '',
    timeZone: defaultTz(),
    nsLang: isLang(lang) ? lang : 'en',
    accountCreated: null,
    pay: 'card',
    renewOk: false,
  };
}

const emptySecrets = (): Secrets => ({ password: '', apiSecret: '' });

interface WizardCtx {
  draft: Draft;
  /** memory only – never written to storage */
  secrets: Secrets;
  update: (patch: Partial<Draft>) => void;
  updateConsents: (patch: Partial<Consents>) => void;
  setSecret: <K extends keyof Secrets>(k: K, v: Secrets[K]) => void;
  /** switches the unit AND converts every threshold field (mg/dL ↔ mmol/L) so the fields never mix two units */
  setUnits: (u: GlucoseUnits) => void;
  setThreshold: (k: ThKey, v: string) => void;
  /** turning both low-glucose alarms back on drops the confirmation (it is asked again next time) */
  setAlarm: (k: keyof AlarmFlags, on: boolean) => void;
  reset: () => void;
  /**
   * E-mail of the account created by POST /v1/signup (persisted in the draft). When the checkout that follows fails
   * (subdomain taken, capacity, cancelled payment…) the retry must not sign up a second time.
   */
  signedUp: string | null;
  setSignedUp: (email: string | null) => void;
  /**
   * The session behind `signedUp` is gone (GET /v1/me or POST /v1/checkout answered 401: expired, or the account was deleted).
   * Drops `accountCreated` (the only session-dependent value in the draft) so the next order signs up again, raises
   * `sessionLost` (memory only) so step 2 explains why the customer is back there, and tells AuthContext the cookie is dead
   * so "add another instance" does not bounce them off the account step.
   */
  dropSession: () => void;
  /** true after `dropSession` until the customer continues from step 2 (or the wizard is reset) */
  sessionLost: boolean;
  dismissSessionLost: () => void;
  /** 422 invalid_instance_settings from POST /v1/checkout (step 4) – shown at the fields when the customer is sent back to step 3 */
  serverIssues: SettingsIssue[] | null;
  setServerIssues: (i: SettingsIssue[] | null) => void;
  /**
   * 422 `subdomain_invalid` from POST /v1/checkout (step 4): the customer is sent back to step 3 and the message for `reason`
   * (`''` = no/unknown reason → generic text) is shown at the subdomain field. null = nothing to show.
   */
  serverSubdomainReason: string | null;
  setServerSubdomainReason: (r: string | null) => void;
  /** the country GET /v1/country/hint suggested (memory only); null = no hint or not asked yet */
  suggestedCountry: string | null;
  /**
   * Asks GET /v1/country/hint once (the answer is kept; asking again returns it) and pre-fills an EMPTY `country`: what the customer picked meanwhile is never overwritten.
   * Resolves to the suggestion, null when there is none or the request failed (a failed hint is no hint).
   */
  requestCountryHint: () => Promise<string | null>;
  /**
   * The chosen country, '' = nothing. Only while the suggestion is still on its way does an empty field wait for it (a quick click on "Continue" must not beat the
   * answer); once the suggestion is in, an empty field is the customer's own choice and stays empty.
   */
  ensureCountry: () => Promise<string>;
  /** countries the server refused with 409 `region_not_open` in this session (the waiting list is shown for them, also when they are not on the built-in list) */
  refusedCountries: string[];
  refuseCountry: (country: string) => void;
  /** a step past the first was reached without a country: step 1 shows the error at the field (memory only) */
  countryError: boolean;
  setCountryError: (on: boolean) => void;
}

const Ctx = createContext<WizardCtx | null>(null);

export function WizardProvider({ children }: { children: ReactNode }) {
  const { i18n } = useTranslation();
  const [stored, setDraft] = useState<Draft>(() => {
    const saved = readJson<Partial<Draft>>(session(), KEY);
    const base = defaultDraft(i18n.language);
    return saved
      ? {
          ...base,
          ...saved,
          consents: { ...base.consents, ...saved.consents },
          th: { ...base.th, ...saved.th },
          alarm: { ...base.alarm, ...saved.alarm },
          timeago: { ...base.timeago, ...saved.timeago },
        }
      : base;
  });
  const [secrets, setSecrets] = useState<Secrets>(emptySecrets);
  const [serverIssues, setServerIssues] = useState<SettingsIssue[] | null>(null);
  const [serverSubdomainReason, setServerSubdomainReason] = useState<string | null>(null);
  const [sessionLost, setSessionLost] = useState(false);
  const api = useApi();
  const [suggestedCountry, setSuggestedCountry] = useState<string | null>(null);
  const [refusedCountries, setRefusedCountries] = useState<string[]>([]);
  const [countryError, setCountryError] = useState(false);
  const hintRequest = useRef<Promise<string | null> | null>(null);
  const hintState = useRef<'idle' | 'pending' | 'done'>('idle');

  // Currency starts as the API hint (`suggestedCurrency`), applied once plans load. A choice the customer makes stays.
  const draft = stored;

  useEffect(() => {
    writeJson(session(), KEY, stored);
  }, [stored]);

  // the draft as the last render and the last pre-fill left it (read by the async functions below, which must not see a stale copy)
  const draftRef = useRef(stored);
  useEffect(() => {
    draftRef.current = stored;
  });

  const requestCountryHint = useCallback((): Promise<string | null> => {
    if (!hintRequest.current) {
      hintState.current = 'pending';
      // the same shared, cached request the app shell makes for the market (features/landing/countryHint): one request for both, and it never
      // rejects – no answer is no suggestion
      hintRequest.current = loadCountryHint(api).then((country) => {
        hintState.current = 'done';
        setSuggestedCountry(country);
        // only an empty field is pre-filled (what the customer picked meanwhile stays); once the account exists its country is not up to the suggestion
        const d = draftRef.current;
        if (country && !d.country && d.accountCreated === null) {
          draftRef.current = { ...d, country };
          setDraft((cur) => (cur.country || cur.accountCreated !== null ? cur : { ...cur, country }));
        }
        return country;
      });
    }
    return hintRequest.current;
  }, [api]);
  const ensureCountry = useCallback(async (): Promise<string> => {
    if (draftRef.current.country) return draftRef.current.country;
    // the suggestion is in and the field is empty: that is the customer's own choice (they cleared it), and it stays empty
    if (hintState.current === 'done') return '';
    // the suggestion is still on its way: wait for it
    const suggested = await requestCountryHint();
    return draftRef.current.country || suggested || '';
  }, [requestCountryHint]);
  const refuseCountry = useCallback((country: string) => setRefusedCountries((c) => (c.includes(country) ? c : [...c, country])), []);

  const update = useCallback((patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch })), []);
  const updateConsents = useCallback((patch: Partial<Consents>) => setDraft((d) => ({ ...d, consents: { ...d.consents, ...patch } })), []);
  const setSecret = useCallback(<K extends keyof Secrets>(k: K, v: Secrets[K]) => setSecrets((s) => ({ ...s, [k]: v })), []);

  const setUnits = useCallback((units: GlucoseUnits) => {
    setDraft((d) => {
      if (d.units === units) return d;
      const from = wireUnits(d.units);
      const to = wireUnits(units);
      const th = { ...d.th };
      for (const k of THRESHOLD_KEYS) {
        const o = d.thOrigin;
        if (o && o.units === to && o.shown[k] === d.th[k]) {
          th[k] = o.th[k]; // untouched since the last switch: go back to the exact original
          continue;
        }
        // '' stays '' (not sent); an unparsable value is left as typed (it keeps showing its error) instead of being guessed
        const converted = th[k].trim() === '' ? '' : convertDisplay(th[k], from, to);
        if (converted !== null) th[k] = converted;
      }
      return { ...d, units, th, thOrigin: { units: from, th: d.th, shown: th } };
    });
  }, []);

  const setThreshold = useCallback((k: ThKey, v: string) => setDraft((d) => ({ ...d, th: { ...d.th, [k]: v } })), []);
  const setAlarm = useCallback((k: keyof AlarmFlags, on: boolean) => {
    setDraft((d) => {
      const alarm = { ...d.alarm, [k]: on };
      return { ...d, alarm, lowAlarmAck: alarm.low && alarm.urgentLow ? false : d.lowAlarmAck };
    });
  }, []);
  const setSignedUp = useCallback((email: string | null) => setDraft((d) => ({ ...d, accountCreated: email })), []);
  const dropSession = useCallback(() => {
    setDraft((d) => ({ ...d, accountCreated: null }));
    setSessionLost(true);
    emitSessionExpired();
  }, []);
  const dismissSessionLost = useCallback(() => setSessionLost(false), []);
  const reset = useCallback(() => {
    setSessionLost(false);
    setSecrets(emptySecrets());
    setServerIssues(null);
    setServerSubdomainReason(null);
    setCountryError(false);
    hintRequest.current = null; // a clean draft asks for the hint again
    hintState.current = 'idle';
    setDraft(defaultDraft(i18n.language));
  }, [i18n.language]);

  const value = useMemo<WizardCtx>(
    () => ({
      draft, secrets, update, updateConsents, setSecret, setUnits, setThreshold, setAlarm, reset, signedUp: draft.accountCreated, setSignedUp, dropSession, sessionLost, dismissSessionLost,
      serverIssues, setServerIssues, serverSubdomainReason, setServerSubdomainReason, suggestedCountry, requestCountryHint, ensureCountry, refusedCountries, refuseCountry, countryError, setCountryError,
    }),
    [
      draft, secrets, update, updateConsents, setSecret, setUnits, setThreshold, setAlarm, reset, setSignedUp, dropSession, sessionLost, dismissSessionLost, serverIssues, serverSubdomainReason,
      suggestedCountry, requestCountryHint, ensureCountry, refusedCountries, refuseCountry, countryError,
    ],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWizard(): WizardCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('WizardProvider missing');
  return v;
}
