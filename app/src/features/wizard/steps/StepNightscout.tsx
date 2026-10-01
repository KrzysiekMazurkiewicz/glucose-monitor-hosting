import { ArrowRight, Check, Eye, EyeOff, RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { Banner } from '@/components/Banner';
import { Field, FieldError } from '@/components/Field';
import { useLive } from '@/components/Live';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Select } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { config, instanceHost, type LangCode } from '@/config';
import { NS_LANGUAGES, type DataSourceType, type NsLanguage } from '@/api/types';
import { NS_DEFAULT_THRESHOLDS_MGDL, NS_DEFAULT_TIMEAGO_MINS, THRESHOLD_RANGES, TIMEAGO_MINUTES, mgdlToDisplay, parseNumber, toMgdl } from '@/lib/instanceSettings';
import { subdomainInvalidMessage, tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { generateSecret, subdomainMax } from '@/lib/validation';
import { ErrorSummary, StepHeading, focusFirstError } from '../common';
import { IS, defaultedOrderIssue, issuesToErrors } from '../instanceErrors';
import { buildInstanceSettings } from '../buildCheckout';
import { useSubdomainCheck } from '../useSubdomainCheck';
import { F, validateInstance, type FieldErrors } from '../validate';
import { useExistingAccount } from '../useExistingAccount';
import { wireUnits, useWizard, type AlarmFlags, type ThKey } from '../WizardContext';

const TZS = ['Europe/Warsaw', 'Europe/Berlin', 'Europe/London', 'Europe/Madrid', 'Europe/Paris', 'Europe/Amsterdam', 'Europe/Dublin', 'Europe/Kyiv', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Asia/Dubai', 'Australia/Sydney', 'UTC'];

const DATA_SOURCES: { value: DataSourceType; label: 'ds_xdrip' | 'ds_dexcom' | 'ds_libre' | 'ds_other' }[] = [
  { value: 'xdrip', label: 'ds_xdrip' },
  { value: 'dexcom_share', label: 'ds_dexcom' },
  { value: 'libre_link_up', label: 'ds_libre' },
  { value: 'other', label: 'ds_other' },
];

/** bgLow = "urgent low", bgTargetBottom = "low", bgTargetTop = "high", bgHigh = "urgent high" (Nightscout BG_LOW … BG_HIGH) */
const TH_KEYS: { key: ThKey; label: 'th_low' | 'th_bottom' | 'th_top' | 'th_high' }[] = [
  { key: 'bgLow', label: 'th_low' },
  { key: 'bgTargetBottom', label: 'th_bottom' },
  { key: 'bgTargetTop', label: 'th_top' },
  { key: 'bgHigh', label: 'th_high' },
];

const ALARM_KEYS: { key: keyof AlarmFlags; label: 'al_high' | 'al_low' | 'al_urgent_high' | 'al_urgent_low' }[] = [
  { key: 'high', label: 'al_high' },
  { key: 'low', label: 'al_low' },
  { key: 'urgentHigh', label: 'al_urgent_high' },
  { key: 'urgentLow', label: 'al_urgent_low' },
];

/** Nightscout LANGUAGE code → BCP-47 for Intl.DisplayNames (dk = Danish in Nightscout) */
const LANG_BCP: Record<string, string> = { dk: 'da', zh_cn: 'zh-CN', zh_tw: 'zh-TW' };

function languageName(code: string, ui: string): string {
  try {
    const n = new Intl.DisplayNames([ui], { type: 'language' }).of(LANG_BCP[code] ?? code);
    return n ? `${n} (${code})` : code;
  } catch {
    return code;
  }
}

const fmtRange = (n: number, mmol: boolean) => (mmol ? n.toFixed(1) : String(n));

function ThresholdBar({ mg }: { mg: Record<ThKey, number> }) {
  const { t } = useTranslation();
  const min = 40;
  const max = 400;
  const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100))}%`;
  return (
    <div
      role="img"
      aria-label={t('th_bar_alt', { a: mg.bgLow, b: mg.bgTargetBottom, c: mg.bgTargetTop, d: mg.bgHigh })}
      className="relative h-3 overflow-hidden rounded-full border border-border bg-bad-bg"
      title={t('th_vis')}
    >
      <div className="absolute inset-y-0 bg-ok-bg" style={{ left: pos(mg.bgTargetBottom), right: `calc(100% - ${pos(mg.bgTargetTop)})` }} />
      <div className="absolute inset-y-0 w-0.5 bg-bad" style={{ left: pos(mg.bgLow) }} />
      <div className="absolute inset-y-0 w-0.5 bg-warn" style={{ left: pos(mg.bgTargetBottom) }} />
      <div className="absolute inset-y-0 w-0.5 bg-warn" style={{ left: pos(mg.bgTargetTop) }} />
      <div className="absolute inset-y-0 w-0.5 bg-bad" style={{ left: pos(mg.bgHigh) }} />
    </div>
  );
}

function CheckRow({ id, checked, onChange, children, invalid, describedBy }: { id: string; checked: boolean; onChange: (v: boolean) => void; children: ReactNode; invalid?: boolean; describedBy?: string | undefined }) {
  return (
    <div className="flex items-start gap-3">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} aria-invalid={invalid ? true : undefined} aria-describedby={describedBy} />
      <label htmlFor={id} className="min-w-0 cursor-pointer">{children}</label>
    </div>
  );
}

export function StepNightscout({ canceled = false }: { canceled?: boolean } = {}) {
  const { announce } = useLive();
  const { t, i18n } = useTranslation();
  const { draft, secrets, update, setSecret, setUnits, setThreshold, setAlarm, serverIssues, setServerIssues, serverSubdomainReason, setServerSubdomainReason } = useWizard();
  const existing = useExistingAccount();
  const nav = useNavigate();
  const units = wireUnits(draft.units);
  const mmol = units === 'mmol';
  // a 422 invalid_instance_settings from step 4 sends the customer back here with the messages at the right fields
  // a 422 subdomain_invalid (with `reason`) from step 4 puts its own message at the subdomain field
  const [errors, setErrors] = useState<FieldErrors>(() => {
    const e: FieldErrors = serverIssues ? issuesToErrors(t, serverIssues, units, buildInstanceSettings(draft) ?? {}) : {};
    if (serverSubdomainReason !== null) e[F.subdomain] = subdomainInvalidMessage(t, serverSubdomainReason || undefined);
    return e;
  });
  useEffect(() => {
    if (serverIssues || serverSubdomainReason !== null) {
      setServerIssues(null);
      setServerSubdomainReason(null);
      focusFirstError(errors);
    }
    // once, on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [showSecret, setShowSecret] = useState(false);
  const sub = useSubdomainCheck(draft.subdomain);
  const lowOff = !draft.alarm.low || !draft.alarm.urgentLow;
  const mgForBar = useMemo(() => {
    const out = { ...NS_DEFAULT_THRESHOLDS_MGDL };
    for (const k of Object.keys(out) as ThKey[]) {
      const n = parseNumber(draft.th[k]);
      if (n !== null) out[k] = toMgdl(n, units);
    }
    return out;
  }, [draft.th, units]);
  // a threshold left empty takes the Nightscout default (bgHigh 260 mg/dL = 14.4 mmol/L): when the typed ones collide with it, say so at the empty field right away
  const liveOrder = useMemo(() => {
    const s = draft.customize ? buildInstanceSettings(draft) : undefined;
    return s ? defaultedOrderIssue(t, units, s) : null;
  }, [draft, units, t]);
  const ordered = mgForBar.bgLow < mgForBar.bgTargetBottom && mgForBar.bgTargetBottom < mgForBar.bgTargetTop && mgForBar.bgTargetTop < mgForBar.bgHigh;

  const submit = () => {
    const e = validateInstance(draft, secrets, t);
    if (sub.status === 'unavailable' && !e[F.subdomain]) e[F.subdomain] = tl(t, sub.result.reason === 'reserved' ? 'problem_subdomain_reserved' : 'problem_subdomain_taken');
    setErrors(e);
    if (Object.keys(e).length) {
      focusFirstError(e);
      return;
    }
    nav('/order/4');
  };

  const subError = errors[F.subdomain];
  const subMsg = (() => {
    switch (sub.status) {
      case 'checking':
        return <span className="text-muted">{t('sub_checking')}</span>;
      case 'invalid':
        return <span className="font-semibold text-bad">{t('sub_invalid')}</span>;
      case 'available':
        return (
          <span className="flex items-center gap-1.5 font-semibold text-ok">
            <Check aria-hidden="true" className="h-4 w-4" />
            {t('sub_ok', { addr: instanceHost(sub.name) })}
          </span>
        );
      case 'unavailable':
        return (
          <span className="font-semibold text-bad">
            {sub.result.reason === 'reserved' ? t('sub_reserved', { name: sub.result.name }) : sub.result.reason === 'taken' || !sub.result.reason ? t('sub_taken', { name: sub.result.name }) : t('sub_invalid')}
          </span>
        );
      case 'error':
        return <span className="text-muted">{t('sub_net')}</span>;
      default:
        return null;
    }
  })();
  const subAnnounce =
    sub.status === 'available'
      ? t('sub_ok', { addr: instanceHost(sub.name) })
      : sub.status === 'unavailable'
        ? sub.result.reason === 'reserved'
          ? t('sub_reserved', { name: sub.result.name })
          : t('sub_taken', { name: sub.result.name })
        : sub.status === 'invalid'
          ? t('sub_invalid')
          : '';

  return (
    <form
      noValidate
      className="grid gap-[22px]"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <StepHeading step={3}>{t('s3_h')}</StepHeading>
      <p className="-mt-2.5 m-0 text-muted">{t('s3_p')}</p>
      <ErrorSummary errors={errors} />

      <div className="grid gap-1.5">
        <label htmlFor={F.subdomain} className="font-bold">{t('f_sub')}</label>
        <div className="flex items-stretch">
          <Input
            id={F.subdomain}
            value={draft.subdomain}
            onChange={(e) => {
              update({ subdomain: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') });
              // the server message was about the previous value
              setErrors((prev) => {
                if (!(F.subdomain in prev)) return prev;
                const { [F.subdomain]: _gone, ...rest } = prev;
                return rest;
              });
            }}
            placeholder={t('sub_ph')}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={subdomainMax()}
            className="rounded-r-none border-r-0"
            aria-invalid={subError || sub.status === 'invalid' || sub.status === 'unavailable' ? true : undefined}
            aria-describedby="sub-hint sub-status"
          />
          <span className="flex min-w-0 items-center break-all rounded-r-[10px] border-2 border-input-border bg-surface2 px-3 font-mono text-[0.9rem]">
            {config.instanceHostSuffix}.{config.instanceBaseDomain}
          </span>
        </div>
        <span id="sub-hint" className="text-[0.92rem] text-muted">{t('sub_hint')}</span>
        <div id="sub-status" className="min-h-[1.5em] text-[0.93rem]" data-testid="sub-status">{subMsg}</div>
        <div className="sr-only" role="status" aria-live="polite" data-testid="sub-live">{subAnnounce}</div>
        {subError && sub.status !== 'unavailable' && sub.status !== 'invalid' ? <FieldError>{subError}</FieldError> : null}
      </div>

      <div className="grid gap-1.5">
        <label htmlFor={F.secret} className="font-bold">{t('f_secret')}</label>
        <div className="flex items-stretch gap-2">
          <Input
            id={F.secret}
            type={showSecret ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            value={secrets.apiSecret}
            onChange={(e) => setSecret('apiSecret', e.target.value)}
            className="font-mono"
            aria-invalid={errors[F.secret] ? true : undefined}
            aria-describedby={`${canceled ? 'sec-canceled ' : ''}sec-hint sec-len${errors[F.secret] ? ' sec-err' : ''}`}
          />
          <Button variant="secondary" size="sm" aria-pressed={showSecret} aria-label={t('secret_show')} onClick={() => setShowSecret((v) => !v)}>
            {showSecret ? <EyeOff aria-hidden="true" className="h-5 w-5" /> : <Eye aria-hidden="true" className="h-5 w-5" />}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setSecret('apiSecret', generateSecret());
              setShowSecret(true);
              announce(t('secret_generated'));
            }}
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            {t('generate')}
          </Button>
        </div>
        {canceled ? (
          <Banner tone="warn" role="note" title={t('sec_canceled_h')} className="!mb-0" data-testid="secret-canceled-hint" id="sec-canceled">
            <p>{t('sec_canceled_p')}</p>
          </Banner>
        ) : null}
        <span id="sec-hint" className="text-[0.92rem] text-muted">{t('sec_hint')}</span>
        <span id="sec-len" className="text-[0.9rem] text-muted">{t('sec_len', { n: secrets.apiSecret.length })}</span>
        {errors[F.secret] ? <FieldError id="sec-err">{errors[F.secret]}</FieldError> : null}
      </div>

      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="mb-1.5 font-bold">{t('f_units')}</legend>
        <RadioGroup value={draft.units} onValueChange={(v) => setUnits(v === 'mmol' ? 'mmol' : 'mgdl')} aria-label={t('f_units')} className="sm:grid-cols-2">
          {(['mgdl', 'mmol'] as const).map((u) => (
            <label
              key={u}
              htmlFor={`units-${u}`}
              className={cn(
                'flex min-h-[56px] cursor-pointer items-start gap-3 rounded-xl border-2 border-border bg-surface px-4 py-3.5 has-[:focus-visible]:outline has-[:focus-visible]:outline-[3px] has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary',
                draft.units === u && 'border-primary bg-primary-soft',
              )}
            >
              <RadioGroupItem id={`units-${u}`} value={u} />
              <span className="min-w-0">
                <b className="block">{u === 'mgdl' ? 'mg/dL' : 'mmol/L'}</b>
                <span className="block text-[0.9rem] text-muted">{u === 'mgdl' ? t('units_mgdl') : t('units_mmol')}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('f_tz')} id="f-tz">
          {(p) => (
            <Select {...p} value={draft.timeZone} onChange={(e) => update({ timeZone: e.target.value })}>
              {(TZS.includes(draft.timeZone) ? TZS : [draft.timeZone, ...TZS]).map((z) => <option key={z} value={z}>{z}</option>)}
            </Select>
          )}
        </Field>
        <Field label={t('f_nslang')} id="f-nslang">
          {(p) => (
            <Select {...p} value={draft.nsLang} onChange={(e) => update({ nsLang: e.target.value as LangCode })}>
              <option value="en">English</option>
              <option value="pl">Polski</option>
              <option value="de">Deutsch</option>
            </Select>
          )}
        </Field>
      </div>
      <section aria-labelledby="is-h" className="grid gap-4 rounded-xl border-2 border-border p-4 sm:p-5" data-testid="instance-settings">
        <div className="flex items-start gap-3">
          <Checkbox
            id={IS.customize}
            checked={draft.customize}
            onCheckedChange={(v) => update({ customize: v === true })}
            aria-expanded={draft.customize}
            aria-controls="is-panel"
          />
          <div className="min-w-0">
            <h3 id="is-h" className="m-0 text-[1.1rem]"><label htmlFor={IS.customize} className="cursor-pointer">{t('is_h')}</label></h3>
            <p className="m-0 text-[0.92rem] text-muted">{t('is_p')}</p>
          </div>
        </div>

        {draft.customize ? (
          <div id="is-panel" className="grid gap-5" data-testid="is-panel">
            <fieldset className="m-0 min-w-0 border-0 p-0" aria-describedby="th-hint">
              <legend className="mb-1.5 font-bold">{t('f_thresholds')} ({mmol ? 'mmol/L' : 'mg/dL'})</legend>
              <p className="m-0 mb-2 text-[0.92rem] text-muted" data-testid="th-units-note">{t('is_units_note', { unit: mmol ? 'mmol/L' : 'mg/dL' })}</p>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {TH_KEYS.map(({ key, label }) => {
                  const [lo, hi] = THRESHOLD_RANGES[units][key];
                  const err = errors[IS.th(key)] ?? (liveOrder?.id === IS.th(key) ? liveOrder.message : undefined);
                  return (
                    <div key={key} className="grid min-w-0 content-start gap-1.5">
                      <label htmlFor={IS.th(key)} className="text-[0.92rem] font-semibold">{t(label)}</label>
                      <Input
                        id={IS.th(key)}
                        inputMode="decimal"
                        value={draft.th[key]}
                        placeholder={mgdlToDisplay(NS_DEFAULT_THRESHOLDS_MGDL[key], units)}
                        onChange={(e) => {
                          setThreshold(key, e.target.value);
                          // the message of the submit round at THIS field is stale once the customer edits it
                          if (errors[IS.th(key)]) setErrors(({ [IS.th(key)]: _stale, ...rest }) => rest);
                        }}
                        aria-invalid={err ? true : undefined}
                        aria-describedby={`${IS.th(key)}-range${draft.th[key].trim() === '' ? ` ${IS.th(key)}-default` : ''}${err ? ` ${IS.th(key)}-err` : ''}`}
                      />
                      <span id={`${IS.th(key)}-range`} className="text-[0.85rem] text-muted">{t('is_range', { min: fmtRange(lo, mmol), max: fmtRange(hi, mmol), unit: mmol ? 'mmol/L' : 'mg/dL' })}</span>
                      {draft.th[key].trim() === '' ? (
                        <span id={`${IS.th(key)}-default`} className="text-[0.85rem] text-muted" data-testid={`th-default-${key}`}>
                          {t('is_default_hint', { value: mgdlToDisplay(NS_DEFAULT_THRESHOLDS_MGDL[key], units), unit: mmol ? 'mmol/L' : 'mg/dL' })}
                        </span>
                      ) : null}
                      {err ? <FieldError id={`${IS.th(key)}-err`}>{err}</FieldError> : null}
                    </div>
                  );
                })}
              </div>
              {ordered ? <div className="mt-3"><ThresholdBar mg={mgForBar} /></div> : null}
              <span id="th-hint" className="mt-1.5 block text-[0.92rem] text-muted">{t('th_hint')}</span>
            </fieldset>

            <fieldset className="m-0 grid min-w-0 gap-3 border-0 p-0">
              <legend className="mb-1.5 font-bold">{t('is_alarms')}</legend>
              {ALARM_KEYS.map(({ key, label }) => (
                <CheckRow key={key} id={IS.alarm(key)} checked={draft.alarm[key]} onChange={(v) => setAlarm(key, v)}>
                  {t(label)}
                </CheckRow>
              ))}
              {lowOff ? (
                <Banner tone="warn" role="alert" title={t('is_low_warn_h')} className="!mb-0" data-testid="low-alarm-warning">
                  <p>{t('is_low_warn_p')}</p>
                  <div className="mt-2 flex items-start gap-3">
                    <Checkbox
                      id={IS.lowAck}
                      checked={draft.lowAlarmAck}
                      onCheckedChange={(v) => update({ lowAlarmAck: v === true })}
                      aria-invalid={errors[IS.lowAck] ? true : undefined}
                      aria-describedby={errors[IS.lowAck] ? 'lowack-err' : undefined}
                    />
                    <div className="min-w-0">
                      <label htmlFor={IS.lowAck} className="cursor-pointer font-semibold">{t('is_low_ack')}</label>
                      {errors[IS.lowAck] ? <FieldError id="lowack-err">{errors[IS.lowAck]}</FieldError> : null}
                    </div>
                  </div>
                </Banner>
              ) : null}
            </fieldset>

            <fieldset className="m-0 grid min-w-0 gap-3 border-0 p-0">
              <legend className="mb-1.5 font-bold">{t('is_timeago')}</legend>
              <p className="m-0 text-[0.92rem] text-muted" id="ta-hint">{t('is_timeago_hint', { warn: NS_DEFAULT_TIMEAGO_MINS.warn, urgent: NS_DEFAULT_TIMEAGO_MINS.urgent })}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                {([
                  ['warn', 'is_ta_warn', IS.warnMins, draft.timeago.warnOn, draft.timeago.warnMins, NS_DEFAULT_TIMEAGO_MINS.warn],
                  ['urgent', 'is_ta_urgent', IS.urgentMins, draft.timeago.urgentOn, draft.timeago.urgentMins, NS_DEFAULT_TIMEAGO_MINS.urgent],
                ] as const).map(([k, label, id, on, mins, def]) => {
                  const err = errors[id];
                  return (
                    <div key={k} className="grid min-w-0 content-start gap-1.5">
                      <CheckRow id={`f-ta-${k}-on`} checked={on} onChange={(v) => update({ timeago: { ...draft.timeago, [`${k}On`]: v } })}>{t(label)}</CheckRow>
                      <label htmlFor={id} className="text-[0.92rem] font-semibold">{t('is_minutes')}</label>
                      <Input
                        id={id}
                        inputMode="numeric"
                        disabled={!on}
                        value={mins}
                        placeholder={String(def)}
                        onChange={(e) => update({ timeago: { ...draft.timeago, [`${k}Mins`]: e.target.value } })}
                        aria-invalid={err ? true : undefined}
                        aria-describedby={`ta-hint${err ? ` ${id}-err` : ''}`}
                      />
                      <span className="text-[0.85rem] text-muted">{t('is_range', { min: TIMEAGO_MINUTES[0], max: TIMEAGO_MINUTES[1], unit: t('is_min_unit') })}</span>
                      {err ? <FieldError id={`${id}-err`}>{err}</FieldError> : null}
                    </div>
                  );
                })}
              </div>
            </fieldset>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('is_language')} id="f-is-lang">
                {(p) => (
                  <Select {...p} value={draft.isLanguage} onChange={(e) => update({ isLanguage: e.target.value as NsLanguage | '' })}>
                    <option value="">{t('is_language_default')}</option>
                    {NS_LANGUAGES.map((c) => <option key={c} value={c}>{languageName(c, i18n.language)}</option>)}
                  </Select>
                )}
              </Field>
              <Field label={t('is_source')} id="f-is-source" hint={t('is_source_hint')}>
                {(p) => (
                  <Select {...p} value={draft.dataSource} onChange={(e) => update({ dataSource: e.target.value as DataSourceType | '' })}>
                    <option value="">{t('is_source_none')}</option>
                    {DATA_SOURCES.map((d) => <option key={d.value} value={d.value}>{t(d.label)}</option>)}
                  </Select>
                )}
              </Field>
            </div>
            <p className="m-0 flex items-start gap-2 text-[0.9rem] text-muted"><TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />{t('is_no_credentials')}</p>
          </div>
        ) : null}
      </section>
      <Banner tone="info" role="note" className="!mb-0"><p>{t('disc_body')}</p></Banner>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <Link to={existing ? '/order/1' : '/order/2'} className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('back')}</Link>
        <Button type="submit" size="lg">
          {t('next')}
          <ArrowRight aria-hidden="true" className="h-5 w-5" />
        </Button>
      </div>
    </form>
  );
}

