import { BellOff, BellRing, Copy, Mail, MessageCircle, MessageSquare, Plus, Send, Smartphone, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AlertChannelDto, AlertChannelKind, AlertDeliveryDto, AlertEventDto, AlertHistoryDto, AlertPersonDto, AlertRecipientDto, AlertRuleDto, AlertsDto, AppDeviceStatusDto, AppDevicesDto, AppPairingCodeDto, ProblemDetails } from '@/api/types';
import { currentPushSubscription, pushSupport, subscribePush, unsubscribePush } from '@/lib/push';
import { Input } from '@/components/ui/input';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { ReadOnlyNotice } from '@/features/entitlements/ReadOnlyNotice';
import { useEntitlements } from '@/features/entitlements/useEntitlements';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { alertsText, type AlertsText } from './alertsText';
import { useAccountMe } from './hooks';
import { agoText, personName } from './model';
import { phoneLink, phoneTest, phoneTestRunning, RECEIPTS_FROM, type PhoneTest } from './phones';
import { PersonPicker, usePerson } from './PersonPicker';
import { Qr } from './SourcesPage';
import { fill } from './text';

/*
 * Opieka › Powiadomienia – GET/PUT /v1/me/alerts, POST /v1/me/alerts/test, POST /v1/me/alerts/telegram/link, the recipients
 * (POST /v1/me/alerts/recipients, PATCH/DELETE …/:id) with their channels (POST/PATCH/DELETE …/:id/channels, P15: Telegram, SMS, push,
 * e-mail), push of this device (PUT/DELETE /v1/me/push-subscriptions: the owner's devices are the one push channel), phones with the GlucareHub app
 * (GET /v1/me/devices, POST …/:id/test, DELETE …/:id) and a code for the own phone of another person (POST/DELETE …/recipients/:id/app-pairing, B8:
 * second parent, grandmother – their phone rings for alarms). Rules of the person (safety rules free and through quiet hours), each with
 * its threshold and channels; quiet hours, a test and the history with deliveries per channel. The orchestrator evaluates and sends –
 * an extra to the CGM app alarms. An e-mail or SMS of a recipient gets alarms only once the address is confirmed (AUD-006): the list says what each such channel waits for,
 * sends the request again (…/channels/:id/resend) and takes the code from the confirmation SMS (…/channels/:id/verify).
 */

const GROUPS: { key: keyof AlertsText['groups']; rules: AlertRuleDto['rule'][] }[] = [
  { key: 'safety', rules: ['no_data', 'urgent_low'] },
  { key: 'glucose', rules: ['low', 'high', 'fast_drop'] },
  { key: 'devices', rules: ['loop_stale', 'sensor_ending', 'phone_battery'] },
];
const card = 'flex min-w-0 flex-col rounded-xl border border-border bg-surface';
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);

/** threshold choices of a rule within its range (the current value always among them) */
function options(r: AlertRuleDto): number[] {
  const steps: Record<AlertRuleDto['unit'], number[]> = {
    mgdl: range(r.min, r.max, r.max > 200 ? 10 : 5),
    min: [10, 15, 20, 30, 45, 60, 90, 120, 180],
    h: [2, 6, 12, 24, 36, 48, 72],
    pct: [5, 10, 15, 20, 25, 30, 40, 50],
    rate: [15, 20, 25, 30, 40, 50, 60],
  };
  return [...new Set([...steps[r.unit].filter((x) => x >= r.min && x <= r.max), r.threshold])].sort((a, b) => a - b);
}
function range(a: number, b: number, step: number): number[] {
  const out: number[] = [];
  for (let x = a; x <= b; x += step) out.push(x);
  return out;
}

function fmtThreshold(r: Pick<AlertRuleDto, 'unit'>, v: number, units: 'mg/dl' | 'mmol', lang: string, A: AlertsText): string {
  switch (r.unit) {
    case 'mgdl': return units === 'mmol' ? `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(v / 18)} mmol/L` : `${v} mg/dL`;
    case 'min': return fill(A.min, { n: v });
    case 'h': return fill(A.hours, { n: v });
    case 'pct': return `${v}%`;
    case 'rate': return fill(A.rate, { n: new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(v / 10) });
  }
}

export function AlertsPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const A = alertsText(lang);
  const api = useApi();
  const me = useAccountMe();
  const ent = useEntitlements(me.data);
  const { rows, picked, pick } = usePerson(me.data);
  const data = useAsync<AlertsDto>((signal) => api.getAlerts({ signal }), [api]);
  const [override, setOverride] = useState<AlertPersonDto | null>(null);
  const d = data.data;
  const fromList = d?.items.find((x) => x.subscriptionId === picked?.sub.id) ?? d?.items[0] ?? null;
  const p = override && override.subscriptionId === fromList?.subscriptionId ? override : fromList;
  const saved = (x: AlertPersonDto) => setOverride(x);
  // the screen is always there (owner's decision 9.10.2026); a person whose plan lacks it keeps the free part, the paid rules and quiet hours show
  // locked with the plan – they can only be switched off (the server refuses the rest)
  const access = ent.screen('alerts');
  const locked = p && !ent.personAllows(p.subscriptionId, 'alerts') ? (access.plan ? t('an_locked_desc', { plan: access.plan.name }) : t('an_locked_unknown')) : undefined;

  return (
    <AccountShell current="alerts" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="alerts">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-[0.8rem] text-muted">{A.kicker}</span>
            <PageHeading title={A.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
            <p className="m-0 max-w-[720px] text-[0.9rem] leading-relaxed text-muted">{A.lead}</p>
          </div>
          <PersonPicker label={A.person} rows={rows} picked={picked} pick={pick} />
        </div>
        <p className="m-0 rounded-xl border border-warn bg-warn-bg px-4 py-3 text-[0.9rem]" data-testid="alerts-disclaimer">{A.disclaimer}</p>
        {data.status === 'error' && !d ? <ProblemAlert problem={data.error} onRetry={data.reload} /> : null}
        {!d && data.status === 'loading' ? <><Skeleton className="h-64 w-full rounded-xl" /><Skeleton className="h-48 w-full rounded-xl" /></> : null}
        {d && !p ? (
          <section className={cn(card, 'gap-2 p-6')} data-testid="alerts-empty"><h2 className="m-0 text-[1.05rem] font-bold">{A.emptyH}</h2><p className="m-0 text-muted">{A.emptyP}</p></section>
        ) : null}
        {d && p ? (
          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
            <div className="flex min-w-0 flex-col gap-5">
              {locked ? <ReadOnlyNotice access={access} text={t('gate_alerts_paid')} /> : null}
              {GROUPS.map((g) => (
                <section key={g.key} className={cn(card, 'p-5 sm:p-6')} aria-labelledby={`al-${g.key}`} data-testid={`alerts-group-${g.key}`}>
                  <h2 id={`al-${g.key}`} className="m-0 mb-2 text-[1.1rem] font-bold">{A.groups[g.key]}</h2>
                  <ul className="m-0 grid list-none p-0">
                    {g.rules.map((k) => {
                      const r = p.rules.find((x) => x.rule === k);
                      return r ? <RuleRow key={k} p={p} r={r} lang={lang} A={A} channels={d.channels} onSaved={saved} locked={r.free ? undefined : locked} /> : null;
                    })}
                  </ul>
                </section>
              ))}
              <Quiet p={p} A={A} onSaved={saved} locked={locked} />
              <History items={d.history} lang={lang} A={A} />
            </div>
            <div className="flex min-w-0 flex-col gap-5">
              <Channels d={d} A={A} lang={lang} onChanged={data.reload} />
              <Preview p={p} A={A} onSent={data.reload} />
            </div>
          </div>
        ) : null}
      </div>
    </AccountShell>
  );
}

/* ------------------------------------------------------------------ one rule */

function useSave(onSaved: (x: AlertPersonDto) => void, subscriptionId: string, A: AlertsText) {
  const api = useApi();
  const { toast } = useLive();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  async function save(body: Parameters<typeof api.updateAlerts>[0]) {
    setBusy(true);
    setProblem(null);
    try {
      onSaved(await api.updateAlerts(body, subscriptionId));
      toast(A.saved);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, problem, save };
}

export function Switch({ on, label, disabled, onChange, testId }: { on: boolean; label: string; disabled?: boolean; onChange: (v: boolean) => void; testId?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} data-testid={testId}
      className={cn('inline-flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition-colors disabled:opacity-60', on ? 'justify-end bg-primary' : 'justify-start bg-border')}>
      <span className="h-5 w-5 rounded-full bg-surface shadow-sm" />
    </button>
  );
}

const CHANNEL_ICON: Record<AlertChannelKind, typeof Mail> = { push: Smartphone, telegram: MessageCircle, sms: MessageSquare, email: Mail };
const CHANNEL_ORDER: AlertChannelKind[] = ['push', 'telegram', 'sms', 'email'];

/** `locked` – a paid rule of a person whose plan lacks the screen: the plan line; the switch can only turn it off (R2B-3) */
function RuleRow({ p, r, lang, A, channels, onSaved, locked }: { p: AlertPersonDto; r: AlertRuleDto; lang: string; A: AlertsText; channels: AlertsDto['channels']; onSaved: (x: AlertPersonDto) => void; locked?: string }) {
  const { busy, problem, save } = useSave(onSaved, p.subscriptionId, A);
  const name = A.names[r.rule]!;
  const put = (x: Partial<Pick<AlertRuleDto, 'enabled' | 'threshold' | 'telegram' | 'email' | 'sms' | 'push'>>) =>
    void save({ rules: [{ rule: r.rule, enabled: r.enabled, threshold: r.threshold, telegram: r.telegram, email: r.email, sms: r.sms ?? true, push: r.push ?? true, ...x }] });
  // push: Web Push on the server, or phones with the app that get alarms (they need no Web Push)
  const available: Record<AlertChannelKind, boolean> = { telegram: channels.telegram.available, email: true, sms: channels.sms?.available ?? false, push: (channels.push?.available ?? false) || (channels.push?.phones ?? 0) > 0 };
  const chip = (ch: AlertChannelKind) => {
    const Icon = CHANNEL_ICON[ch];
    const on = ch === 'sms' ? r.sms ?? true : ch === 'push' ? r.push ?? true : r[ch];
    return (
      <button key={ch} type="button" aria-pressed={on} aria-label={fill(A.chLabel, { ch: A.ch[ch]!, rule: name })} title={ch === 'sms' ? A.smsCostHint : undefined} disabled={busy || !r.enabled || !available[ch]} onClick={() => put({ [ch]: !on })}
        className={cn('inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[0.75rem] font-semibold disabled:opacity-50', on && r.enabled ? 'border-primary bg-primary-soft text-primary' : 'border-border bg-surface text-muted hover:bg-surface2')}>
        <Icon aria-hidden="true" className="h-3.5 w-3.5" />{A.ch[ch]}
      </button>
    );
  };
  return (
    <li className="flex flex-col gap-2.5 border-b border-border py-4 first:pt-2 last:border-0 last:pb-0" data-testid={`alert-rule-${r.rule}`}>
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <b className="text-[1rem]">{name}</b>
            {r.free ? <span className="rounded-full bg-[#E4F4EC] px-2 py-0.5 text-[0.7rem] font-bold text-[#0B6B47] dark:bg-[#123A2C] dark:text-[#7FDCB5]">{A.free}</span> : null}
            {locked ? <span className="rounded-full bg-primary-soft px-2 py-0.5 text-[0.7rem] font-bold text-primary" data-testid="alert-rule-locked">{locked}</span> : null}
            {r.active && r.enabled ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#FBF0DE] px-2 py-0.5 text-[0.7rem] font-bold text-[#8A4F06] dark:bg-[#3A2E14] dark:text-[#F2B45A]" data-testid="alert-active">
                {r.muted ? <BellOff aria-hidden="true" className="h-3 w-3" /> : <BellRing aria-hidden="true" className="h-3 w-3" />}{r.muted ? A.mutedNow : A.activeNow}
              </span>
            ) : null}
          </div>
          <p className="m-0 mt-0.5 text-[0.9rem] text-muted">{fill(A.desc[r.rule]!, { t: fmtThreshold(r, r.threshold, p.units, lang, A) })}{r.breaksQuiet ? ` ${A.breaksQuiet}.` : ''}</p>
        </div>
        <Switch on={r.enabled} label={fill(A.switchLabel, { rule: name })} disabled={busy || (!!locked && !r.enabled)} onChange={(v) => put({ enabled: v })} testId="alert-switch" />
      </div>
      {r.enabled && !locked ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-[0.8rem] font-semibold text-muted">
            {A.threshold}
            <Select value={String(r.threshold)} disabled={busy} onChange={(e) => put({ threshold: Number(e.target.value) })} className="h-8 w-auto py-0 text-[0.8rem]" aria-label={`${A.threshold}: ${name}`} data-testid="alert-threshold">
              {options(r).map((n) => <option key={n} value={n}>{fmtThreshold(r, n, p.units, lang, A)}</option>)}
            </Select>
          </label>
          <span className="ml-auto flex flex-wrap gap-1.5">{CHANNEL_ORDER.map(chip)}</span>
        </div>
      ) : null}
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </li>
  );
}

/* ------------------------------------------------------------------ quiet hours */

/**
 * `locked` – the person's plan lacks the Notifications screen: the plan line, and quiet hours can only be switched off (R2B-3). The alarm engine
 * ignores quiet hours meanwhile (owner's decision 9.10.2026, R2B-4), so the page says so.
 */
function Quiet({ p, A, onSaved, locked }: { p: AlertPersonDto; A: AlertsText; onSaved: (x: AlertPersonDto) => void; locked?: string }) {
  const { busy, problem, save } = useSave(onSaved, p.subscriptionId, A);
  const q = p.quiet;
  const put = (x: Partial<AlertPersonDto['quiet']>) => void save({ quiet: { ...q, ...x } });
  return (
    <section className={cn(card, 'gap-3 p-5 sm:p-6')} aria-labelledby="al-quiet" data-testid="alerts-quiet">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 id="al-quiet" className="m-0 text-[1.1rem] font-bold">{A.quietH}</h2>
          {locked ? <span className="mt-1 inline-block rounded-full bg-primary-soft px-2 py-0.5 text-[0.7rem] font-bold text-primary" data-testid="alerts-quiet-locked">{locked}</span> : null}
          <p className="m-0 mt-0.5 text-[0.9rem] text-muted" data-testid="alerts-quiet-text">{q.muteLow ? A.quietTextMuted : A.quietText}</p>
        </div>
        <Switch on={q.enabled} label={A.quietLabel} disabled={busy || (!!locked && !q.enabled)} onChange={(v) => put({ enabled: v })} testId="alerts-quiet-switch" />
      </div>
      {locked ? <p className="m-0 rounded-xl border border-warn bg-warn-bg px-3 py-2 text-[0.85rem]" role="note" data-testid="alerts-quiet-no-plan">{A.quietNoPlan}</p> : null}
      {q.enabled && !locked ? (
        <>
          <div className="flex flex-wrap items-center gap-3 text-[0.85rem] font-semibold">
            <label className="flex items-center gap-2">{A.quietFrom}
              <Select value={q.start} disabled={busy} onChange={(e) => put({ start: e.target.value })} className="h-9 w-auto" data-testid="alerts-quiet-start">{TIMES.map((x) => <option key={x}>{x}</option>)}</Select>
            </label>
            <label className="flex items-center gap-2">{A.quietTo}
              <Select value={q.end} disabled={busy} onChange={(e) => put({ end: e.target.value })} className="h-9 w-auto" data-testid="alerts-quiet-end">{TIMES.map((x) => <option key={x}>{x}</option>)}</Select>
            </label>
            <span className="text-[0.75rem] font-normal text-muted">{fill(A.quietTz, { tz: p.timeZone })}</span>
          </div>
          <div className="flex items-start gap-4 border-t border-border pt-3" data-testid="alerts-quiet-low">
            <div className="min-w-0 flex-1">
              <b className="block text-[0.95rem]">{A.muteLowH}</b>
              <p className="m-0 mt-0.5 text-[0.85rem] text-muted">{q.muteLow ? A.muteLowOn : A.muteLowOff}</p>
            </div>
            <Switch on={q.muteLow} label={A.muteLowLabel} disabled={busy} onChange={(v) => put({ muteLow: v })} testId="alerts-quiet-mute-low" />
          </div>
        </>
      ) : null}
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </section>
  );
}

/* ------------------------------------------------------------------ channels: recipients with Telegram, SMS, push and e-mail */

type Locale = 'pl' | 'en' | 'de' | 'cs' | 'uk';
const LOCALES: Locale[] = ['pl', 'en', 'de', 'cs', 'uk'];
const LOCALE_NAMES: Record<Locale, string> = { pl: 'polski', en: 'English', de: 'Deutsch', cs: 'čeština', uk: 'українська' };

function useRun() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setProblem(toProblem(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, problem, run, setProblem };
}

/** the one form that adds a new person (name, optional first channel, language, unit) */
function AddRecipient({ A, channels, onDone, onCancel }: { A: AlertsText; channels: AlertsDto['channels']; onDone: (r: AlertRecipientDto) => void; onCancel: () => void }) {
  const api = useApi();
  const { busy, problem, run } = useRun();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'none' | 'sms' | 'email'>(channels.sms?.available ? 'sms' : 'email');
  const [address, setAddress] = useState('');
  const [locale, setLocale] = useState<'' | Locale>('');
  const [units, setUnits] = useState<'' | 'mg/dl' | 'mmol'>('');
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    await run(async () => {
      const r = await api.addAlertRecipient({
        name: name.trim(), locale: locale || null, units: units || null,
        ...(kind !== 'none' ? { channel: { kind, address: address.trim() } } : {}),
      });
      onDone(r);
    });
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-2xl bg-surface2 p-4" data-testid="alerts-add-recipient">
      <b className="text-[0.9rem]">{A.addPersonH}</b>
      <label className="flex flex-col gap-1 text-[0.8rem] font-semibold">{A.nameLabel}
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={A.namePh} maxLength={60} required data-testid="alerts-add-name" />
      </label>
      <label className="flex flex-col gap-1 text-[0.8rem] font-semibold">{A.firstChannel}
        <Select value={kind} onChange={(e) => setKind(e.target.value as 'none' | 'sms' | 'email')} data-testid="alerts-add-kind">
          {channels.sms?.available ? <option value="sms">{A.addSms}</option> : null}
          <option value="email">{A.addEmail}</option>
          <option value="none">{A.chNone}</option>
        </Select>
      </label>
      {kind !== 'none' ? (
        <label className="flex flex-col gap-1 text-[0.8rem] font-semibold">{kind === 'sms' ? A.addressSms : A.addressEmail}
          <Input value={address} onChange={(e) => setAddress(e.target.value)} type={kind === 'sms' ? 'tel' : 'email'} inputMode={kind === 'sms' ? 'tel' : 'email'} placeholder={kind === 'sms' ? A.addressSmsPh : 'name@example.com'} required data-testid="alerts-add-address" />
          {kind === 'sms' ? <span className="text-[0.75rem] font-normal text-muted" data-testid="alerts-add-sms-hint">{channels.sms?.replies ? A.addressSmsHint : A.addressSmsHintNoReplies}</span> : null}
          <span className="text-[0.75rem] font-normal text-muted" data-testid="alerts-add-verify-hint">{A.verify.addHint}</span>
        </label>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-[0.8rem] font-semibold">{A.localeLabel}
          <Select value={locale} onChange={(e) => setLocale(e.target.value as '' | Locale)} data-testid="alerts-add-locale">
            <option value="">{A.localeAccount}</option>
            {LOCALES.map((l) => <option key={l} value={l}>{LOCALE_NAMES[l]}</option>)}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-[0.8rem] font-semibold">{A.unitsLabel}
          <Select value={units} onChange={(e) => setUnits(e.target.value as '' | 'mg/dl' | 'mmol')} data-testid="alerts-add-units">
            <option value="">{A.unitsPerson}</option>
            <option value="mg/dl">mg/dL</option>
            <option value="mmol">mmol/L</option>
          </Select>
        </label>
      </div>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy || !name.trim()} data-testid="alerts-add-submit">{A.create}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>{A.cancel}</Button>
      </div>
    </form>
  );
}

/** adds SMS or e-mail to an existing person (Telegram is a link, push comes from the person’s own device) */
function AddChannel({ A, r, channels, onDone, onCancel, onTelegram }: { A: AlertsText; r: AlertRecipientDto; channels: AlertsDto['channels']; onDone: () => void; onCancel: () => void; onTelegram: () => void }) {
  const api = useApi();
  const { busy, problem, run } = useRun();
  const [kind, setKind] = useState<'sms' | 'email'>(channels.sms?.available ? 'sms' : 'email');
  const [address, setAddress] = useState('');
  const hasTelegram = r.channels.some((c) => c.kind === 'telegram');
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (await run(() => api.addAlertChannel(r.id, { kind, address: address.trim() }))) onDone();
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2 rounded-xl bg-surface2 p-3" data-testid="alerts-add-channel">
      <b className="text-[0.85rem]">{fill(A.addChannelFor, { name: r.name })}</b>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[0.75rem] font-semibold">{A.firstChannel}
          <Select value={kind} onChange={(e) => setKind(e.target.value as 'sms' | 'email')} className="h-9 w-auto" data-testid="alerts-channel-kind">
            {channels.sms?.available ? <option value="sms">{A.addSms}</option> : null}
            <option value="email">{A.addEmail}</option>
          </Select>
        </label>
        <label className="flex min-w-[180px] flex-1 flex-col gap-1 text-[0.75rem] font-semibold">{kind === 'sms' ? A.addressSms : A.addressEmail}
          <Input value={address} onChange={(e) => setAddress(e.target.value)} type={kind === 'sms' ? 'tel' : 'email'} inputMode={kind === 'sms' ? 'tel' : 'email'} placeholder={kind === 'sms' ? A.addressSmsPh : 'name@example.com'} className="h-9" required data-testid="alerts-channel-address" />
        </label>
        <Button type="submit" size="sm" disabled={busy || !address.trim()} data-testid="alerts-channel-submit">{A.create}</Button>
      </div>
      <span className="text-[0.75rem] text-muted">{A.verify.addHint}</span>
      {!hasTelegram && channels.telegram.available ? <button type="button" onClick={onTelegram} className="self-start text-[0.8rem] font-semibold text-primary underline-offset-2 hover:underline" data-testid="alerts-channel-telegram">{A.addTelegram}</button> : null}
      <span className="text-[0.75rem] text-muted">{r.isOwner ? A.addPushHint : A.addPushHintOther}</span>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      <Button type="button" size="sm" variant="ghost" className="self-start" onClick={onCancel}>{A.cancel}</Button>
    </form>
  );
}

/** the address does not get alarms until the recipient confirms it (AUD-006): new, past its transition period or unsubscribed */
const waitsForConfirmation = (c: AlertChannelDto) => c.verifyStatus === 'pending' || c.verifyStatus === 'lapsed' || c.verifyStatus === 'unsubscribed';

function ChannelChip({ A, r, c, busy, onToggle, onRemove }: { A: AlertsText; r: AlertRecipientDto; c: AlertChannelDto; busy: boolean; onToggle: () => void; onRemove: () => void }) {
  const Icon = CHANNEL_ICON[c.kind];
  const on = c.enabled && !c.failed;
  const waiting = waitsForConfirmation(c);
  // push kept after the last device (AUD-026): on, but no alarm reaches anyone – shown like a channel that waits
  const noDevices = !!c.noDevices && on;
  const address = c.address ?? c.label ?? A.ch[c.kind]!;
  return (
    <span className="inline-flex items-center gap-0.5" data-testid={`alerts-channel-${c.kind}`} data-on={on} data-verify={c.verifyStatus} data-no-devices={noDevices || undefined}>
      <button type="button" aria-pressed={on} disabled={busy} onClick={onToggle} title={c.failed ? A.chFailed : waiting ? A.verify.chip : noDevices ? A.chNoDevices : address}
        aria-label={fill(A.chToggle, { ch: A.ch[c.kind]!, address, state: c.failed ? A.chFailed : waiting ? `${on ? A.chOn : A.chOff}, ${A.verify.chip}` : noDevices ? `${A.chOn}, ${A.chNoDevices}` : on ? A.chOn : A.chOff })}
        className={cn('inline-flex h-7 items-center gap-1 rounded-l-full border px-2.5 text-[0.72rem] font-semibold disabled:opacity-50', waiting || noDevices ? 'border-dashed border-warn bg-surface text-muted' : on ? 'border-primary bg-primary-soft text-primary' : c.failed ? 'border-warn bg-warn-bg text-foreground' : 'border-border bg-surface text-muted')}>
        <Icon aria-hidden="true" className="h-3 w-3" />{c.address ?? A.ch[c.kind]}
      </button>
      {c.kind !== 'push' || r.isOwner ? (
        <button type="button" disabled={busy} onClick={onRemove} aria-label={`${fill(A.chRemove, { ch: A.ch[c.kind]! })}: ${r.name}`} className="grid h-7 w-7 place-items-center rounded-r-full border border-l-0 border-border text-muted hover:bg-surface2 disabled:opacity-50"><Trash2 aria-hidden="true" className="h-3 w-3" /></button>
      ) : null}
    </span>
  );
}

/**
 * an e-mail / SMS of a recipient that is not confirmed (AUD-006): what happens with the alarms now, "Send again" (a new link or code) and – for SMS – the code from the
 * confirmation text message (the recipient reads it out to the account owner)
 */
function ChannelVerify({ A, r, c, lang, onChanged }: { A: AlertsText; r: AlertRecipientDto; c: AlertChannelDto; lang: string; onChanged: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const { busy, problem, run } = useRun();
  const [code, setCode] = useState('');
  const V = A.verify;
  const digits = code.replace(/\s/g, '');
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'long' });
  const sent = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const text = c.verifyStatus === 'grace' ? (c.verifyDeadline ? fill(V.grace, { date: date.format(new Date(c.verifyDeadline)) }) : V.graceSoon)
    : c.verifyStatus === 'lapsed' ? V.lapsed : c.verifyStatus === 'unsubscribed' ? V.unsubscribed : c.kind === 'sms' ? V.pendingSms : V.pendingEmail;
  async function resend() {
    if (await run(() => api.resendAlertChannelVerification(r.id, c.id))) {
      toast(V.resent);
      onChanged();
    }
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (await run(() => api.verifyAlertChannel(r.id, c.id, digits))) {
      setCode('');
      toast(V.confirmed);
      onChanged();
    }
  }
  return (
    <div className={cn('flex flex-col gap-2 rounded-xl border px-3 py-2 text-[0.8rem]', c.verifyStatus === 'grace' ? 'border-border bg-surface2' : 'border-warn bg-warn-bg')} data-testid="alerts-verify" data-channel-id={c.id} data-status={c.verifyStatus}>
      <p className="m-0">
        <b>{A.ch[c.kind]} {c.address}</b> · {text}
        {c.verifySentAt && c.verifyStatus !== 'unsubscribed' ? <span className="text-muted"> {fill(V.sentAt, { time: sent.format(new Date(c.verifySentAt)) })}</span> : null}
      </p>
      {c.kind === 'sms' && c.verifyStatus !== 'unsubscribed' ? (
        <form onSubmit={(e) => void verify(e)} className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 font-semibold">{V.codeLabel}
            <Input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" className="h-9 w-32" data-testid="alerts-verify-code" />
          </label>
          <Button type="submit" size="sm" disabled={busy || !/^\d{6}$/.test(digits)} data-testid="alerts-verify-submit">{V.codeSubmit}</Button>
        </form>
      ) : null}
      <Button type="button" size="sm" variant="secondary" className="self-start" disabled={busy} onClick={() => void resend()} data-testid="alerts-verify-resend">{V.resend}</Button>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      {problem?.code === 'invalid_code' && typeof problem.attemptsLeft === 'number' ? <span className="font-semibold" data-testid="alerts-verify-attempts">{fill(V.attemptsLeft, { n: problem.attemptsLeft })}</span> : null}
    </div>
  );
}

/** the question for a channel: push stands for every device of the account; Telegram, SMS and e-mail say what stops, what bringing it back takes and when it is the last one */
function channelAsk(A: AlertsText, r: AlertRecipientDto, c: AlertChannelDto, devices: number): { title: string; body: string } {
  const Q = A.removeAsk;
  if (c.kind === 'push') return { title: Q.pushH, body: fill(Q.pushP, { n: devices }) };
  const what = c.kind === 'telegram' ? Q.telegramP : c.kind === 'sms' ? Q.smsP : Q.emailP;
  const body = fill(what, { name: r.name, address: c.address ?? c.label ?? A.ch[c.kind]! });
  return { title: fill(Q.channelH, { ch: A.ch[c.kind]!, name: r.name }), body: r.channels.length === 1 ? `${body} ${Q.lastP}` : body };
}

/**
 * the question before removing a person or a channel (AUD-153; Telegram, SMS and e-mail too – owner's decision 9.10.2026): what goes with it, "Cancel" first (it gets
 * the focus) – at night the trash cans of a person and of a channel sit next to each other, and the push channel stands for every device of the account
 */
function RemoveConfirm({ A, title, body, go, onCancel, onGo }: { A: AlertsText; title: string; body: string; go?: string; onCancel: () => void; onGo: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <DialogContent title={title} description={body} data-testid="alerts-remove-confirm">
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onCancel} data-testid="alerts-remove-cancel">{A.cancel}</Button>
          <Button variant="outlineDanger" onClick={onGo} data-testid="alerts-remove-go">{go ?? A.removeAsk.go}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ phones with the app */

/** the list with the server's clock minus the computer's (`offset`), taken when it arrives */
/**
 * A code for the own phone of a person on the list (plan-mobile.md B8; owner's request 11.10.2026: second parent, grandmother): the code is created when the
 * panel opens, typed in the app under "I have a code from the family" and works once, for an hour. While it is open the panel asks every 5 s whether a new phone
 * of this person connected (GET /v1/me/devices) and then closes itself.
 */
function PhonePairing({ A, r, lang, onClose, onJoined }: { A: AlertsText; r: AlertRecipientDto; lang: string; onClose: () => void; onJoined: () => void }) {
  const P = A.pairPhone;
  const api = useApi();
  const { toast } = useLive();
  const { busy, problem, run } = useRun();
  // the code is created when the panel opens and again with "New code"; the phones known before it tell the new one apart
  const pairing = useAsync<{ code: AppPairingCodeDto; known: Set<string> }>(async () => {
    const before = await api.listAppDevices().catch(() => null);
    const code = await api.createAppPairing(r.id);
    return { code, known: new Set((before?.items ?? []).map((d) => d.id)) };
  }, [api, r.id]);
  const [now, setNow] = useState(() => Date.now());
  const open = pairing.status === 'success' ? pairing.data : null;
  const expired = !!open && Date.parse(open.code.expiresAt) <= now;
  useEffect(() => {
    if (!open || expired) return;
    const id = window.setInterval(() => {
      setNow(Date.now());
      void api.listAppDevices().then((list) => {
        const joined = list.items.find((d) => d.recipientId === r.id && !open.known.has(d.id));
        if (!joined) return;
        toast(fill(P.joined, { name: joined.label ?? r.name }));
        onJoined();
      }, () => undefined);
    }, 5000);
    return () => window.clearInterval(id);
  }, [api, open, expired, r.id, r.name, P.joined, toast, onJoined]);
  const cancel = () => run(async () => {
    await api.cancelAppPairing(r.id);
    onClose();
  });
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(P.copied);
    } catch { /* no clipboard: the code is on screen */ }
  }
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const live = open && !expired ? open.code : null;

  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-surface2 p-4" data-testid="alerts-pair">
      <b className="text-[0.9rem]">{fill(P.h, { name: r.name })}</b>
      <p className="m-0 text-[0.8rem] text-muted">{P.lead}</p>
      <ol className="m-0 flex flex-col gap-1 pl-5 text-[0.85rem]">
        <li>{P.step1}</li>
        <li>{P.step2}</li>
        <li>{P.step3}</li>
      </ol>
      {live ? (
        <>
          <p className="m-0 text-center font-mono text-[1.6rem] font-bold tracking-[0.12em]" data-testid="alerts-pair-code">{live.code}</p>
          <p className="m-0 text-[0.8rem] text-muted">{fill(P.valid, { time: clockHm(time, live.expiresAt) })}</p>
          <span className="text-[0.75rem] text-muted" role="status">{P.waiting}</span>
        </>
      ) : expired ? <p className="m-0 text-[0.8rem] font-semibold text-warn" role="status" data-testid="alerts-pair-expired">{P.expired}</p> : null}
      {pairing.status === 'error' ? <ProblemAlert problem={pairing.error} className="mb-0!" /> : problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      <div className="flex flex-wrap gap-2">
        {live ? <button type="button" onClick={() => void copy(live.code)} className="inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-border bg-surface px-3 text-[0.8rem] font-semibold"><Copy aria-hidden="true" className="h-4 w-4" />{P.copy}</button> : null}
        <Button size="sm" variant="secondary" disabled={busy || pairing.status === 'loading'} onClick={() => { setNow(Date.now()); pairing.reload(); }} data-testid="alerts-pair-renew">{P.renew}</Button>
        {live ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void cancel()} data-testid="alerts-pair-cancel">{P.cancel}</Button> : null}
        <Button size="sm" variant="ghost" onClick={onClose} data-testid="alerts-pair-close">{P.close}</Button>
      </div>
    </div>
  );
}

type Phones = AppDevicesDto & { offset: number };

/** what the panel says about the last test of a phone (none when it was not asked for) */
function testLine(P: AlertsText['phones'], t: PhoneTest, d: AppDeviceStatusDto, hm: (ms: number) => string): { text: string; tone: 'ok' | 'warn' | 'muted'; hint?: string } | null {
  switch (t.kind) {
    case 'none': return null;
    case 'sending': return { text: P.sending, tone: 'muted' };
    case 'waiting': return { text: fill(P.waiting, { time: hm(t.at) }), tone: 'muted' };
    case 'delivered': return { text: fill(d.notifications === false ? P.deliveredQuiet : P.delivered, { time: hm(t.at) }), tone: 'ok' };
    case 'noAnswer': return { text: fill(P.noAnswer, { time: hm(t.at) }), tone: 'warn', hint: P.noAnswerHint };
    case 'notSent': return { text: fill(P.notSent, { time: hm(t.at) }), tone: 'warn' };
    case 'oldApp': return { text: fill(P.oldApp, { time: hm(t.at), min: RECEIPTS_FROM }), tone: 'warn' };
    case 'unconfirmed': return { text: fill(P.unconfirmed, { time: hm(t.at) }), tone: 'muted' };
  }
}

/**
 * phones with the GlucareHub app (owner's request 10.10.2026: what runs on the phone must show on the account): what the server sees of each phone,
 * a test push the phone confirms, disconnecting. A server without GET /v1/me/devices (404, e.g. during a rollback) hides the card.
 */
function AppPhones({ A, lang, appEdit, onChanged }: { A: AlertsText; lang: string; appEdit: boolean; onChanged: () => void }) {
  const P = A.phones;
  const api = useApi();
  const { toast } = useLive();
  const { busy, problem, run } = useRun();
  const list = useAsync<Phones>(async (signal) => {
    const r = await api.listAppDevices({ signal });
    return { ...r, offset: Date.parse(r.serverTime) - Date.now() };
  }, [api]);
  const [clock, setClock] = useState(() => Date.now());
  const [wait, setWait] = useState<{ id: string; n: number } | null>(null);
  const [removing, setRemoving] = useState<AppDeviceStatusDto | null>(null);
  const { data, reload, setData } = list;
  const now = clock + (data?.offset ?? 0);
  const running = !!data?.items.some((d) => phoneTestRunning(phoneTest(d, now)));
  // a test under way: every 3 s until the phone answers; otherwise every 30 s (the "connected" line, a phone that just signed in)
  useEffect(() => {
    const id = window.setInterval(() => {
      setClock(Date.now());
      reload();
    }, running ? 3000 : 30_000);
    return () => window.clearInterval(id);
  }, [running, reload]);

  if (list.status === 'error' && list.error.status === 404) return null;
  if (!data) return list.status === 'error' ? <ProblemAlert problem={list.error} onRetry={reload} className="mb-0!" /> : null;

  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const hm = (ms: number) => clockHm(time, new Date(ms).toISOString());
  const since = (ms: number) => agoText(new Date(ms).toISOString(), now, P.ago);
  const nameOf = (d: AppDeviceStatusDto) => d.label ?? (d.platform === 'ios' ? P.ios : P.android);
  const test = (d: AppDeviceStatusDto) => run(async () => {
    setWait(null);
    try {
      const r = await api.testAppDevice(d.id);
      setClock(Date.now());
      setData({ ...data, items: data.items.map((x) => (x.id === r.id ? r : x)) });
    } catch (e) {
      const p = toProblem(e);
      if (p.code !== 'test_throttled') {
        if (p.code === 'device_not_found') reload();
        throw e;
      }
      setWait({ id: d.id, n: p.retryAfterSeconds ?? 30 });
    }
  });
  const setEdit = (enabled: boolean) => run(async () => {
    await api.setAlertsAppEdit(enabled);
    toast(enabled ? P.editOnDone : P.editOffDone);
    onChanged();
  });
  const remove = (d: AppDeviceStatusDto) => {
    setRemoving(null);
    void run(async () => {
      await api.revokeAppDevice(d.id);
      toast(P.removed);
      reload();
    });
  };
  const state = (ok: boolean | null, on: string, off: string) => (ok === null
    ? <span className="text-muted">{P.unknown}</span>
    : <span className={ok ? 'text-ok' : 'font-semibold text-warn'}>{ok ? `✓ ${on}` : `! ${off}`}</span>);

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3" data-testid="alerts-phones">
      <span className="flex items-center gap-2 text-[0.9rem] font-bold"><Smartphone aria-hidden="true" className="h-4 w-4 text-primary" />{P.h}</span>
      {data.items.length === 0 ? <p className="m-0 text-[0.85rem] text-muted" data-testid="alerts-phones-none">{P.none}</p> : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {data.items.map((d) => {
            const os = `${d.platform === 'ios' ? P.ios : P.android}${d.osVersion ? ` ${d.osVersion}` : ''}`;
            const meta = [os, d.appVersion ? fill(P.app, { v: d.appVersion }) : null, d.role === 'caregiver' ? (d.recipientName ? fill(P.caregiverOf, { name: d.recipientName }) : P.caregiver) : null].filter(Boolean).join(' · ');
            const link = phoneLink(d, now);
            const t = phoneTest(d, now);
            // a test result is news for an hour, then the rows above tell the story
            const line = d.test.requestedAt && now - Date.parse(d.test.requestedAt) < 60 * 60_000 ? testLine(P, t, d, hm) : null;
            const got = d.lastPushReceivedAt ? Date.parse(d.lastPushReceivedAt) : null;
            return (
              <li key={d.id} className="flex flex-col gap-2 rounded-xl bg-surface2 p-3" data-testid="alerts-phone">
                <div className="flex min-w-0 flex-col">
                  <b className="text-[0.9rem]">{nameOf(d)}</b>
                  <span className="text-[0.75rem] text-muted">{meta}</span>
                </div>
                <p className={cn('m-0 text-[0.8rem]', link.kind === 'live' ? 'text-ok' : link.kind === 'silent' ? 'font-semibold text-warn' : 'text-muted')} data-testid="alerts-phone-link">
                  {link.kind === 'live' ? fill(P.linkLive, { ago: since(link.at) })
                    : link.kind === 'app' ? fill(P.linkApp, { ago: since(link.at) })
                      : link.at === null ? P.linkNever : fill(P.linkSilent, { ago: since(link.at) })}
                </p>
                <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[0.8rem]">
                  <dt className="text-muted">{P.alarmsH}</dt>
                  <dd className="m-0" data-testid="alerts-phone-alarms">{d.alarms ? <span className="text-ok">✓ {P.alarmsOn}</span> : <span className="text-muted">{P.alarmsOff}</span>}</dd>
                  <dt className="text-muted">{P.liveH}</dt>
                  <dd className="m-0" data-testid="alerts-phone-live">{d.liveView ? <span className="text-ok">✓ {P.liveOn}</span> : <span className="text-muted">{P.liveOff}</span>}</dd>
                  <dt className="text-muted">{P.pushH}</dt>
                  <dd className="m-0" data-testid="alerts-phone-push">
                    {!d.push ? <span className="font-semibold text-warn">! {P.pushNone}</span>
                      : got !== null ? <span className="text-ok">✓ {fill(P.pushOk, { ago: since(got) })}</span>
                        : <span className="text-muted">{P.pushRegistered}</span>}
                  </dd>
                  <dt className="text-muted">{P.notifH}</dt>
                  <dd className="m-0" data-testid="alerts-phone-notif">{state(d.notifications, P.notifOn, P.notifOff)}</dd>
                  <dt className="text-muted">{P.batteryH}</dt>
                  <dd className="m-0" data-testid="alerts-phone-battery">{state(d.batteryUnrestricted, P.batteryOn, P.batteryOff)}</dd>
                  <dt className="text-muted">{P.pauseH}</dt>
                  <dd className="m-0" data-testid="alerts-phone-pause">{state(d.pauseWhenUnused === null ? null : !d.pauseWhenUnused, P.pauseOff, P.pauseOn)}</dd>
                  <dt className="text-muted">{P.widgetH}</dt>
                  <dd className="m-0" data-testid="alerts-phone-widget">
                    {d.widgets === null ? <span className="text-muted">{P.unknown}</span>
                      : d.widgets > 0 ? <span className="text-ok">✓ {d.widgets > 1 ? fill(P.widgetsOn, { n: d.widgets }) : P.widgetOn}</span>
                        : <span className="text-muted">{P.widgetNone}</span>}
                  </dd>
                </dl>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" disabled={busy || !d.push || phoneTestRunning(t)} onClick={() => void test(d)} data-testid="alerts-phone-test"><BellRing aria-hidden="true" className="h-4 w-4" />{P.test}</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRemoving(d)} data-testid="alerts-phone-remove"><Trash2 aria-hidden="true" className="h-4 w-4" />{P.remove}</Button>
                </div>
                {wait?.id === d.id ? <p className="m-0 text-[0.8rem] text-muted" role="status" data-testid="alerts-phone-wait">{fill(P.throttled, { n: wait.n })}</p> : null}
                {line ? (
                  <div className="flex flex-col gap-1" role="status" data-testid="alerts-phone-result">
                    <p className={cn('m-0 text-[0.8rem]', line.tone === 'ok' ? 'font-semibold text-ok' : line.tone === 'warn' ? 'font-semibold text-warn' : 'text-muted')}>{line.tone === 'ok' ? `✓ ${line.text}` : line.text}</p>
                    {line.hint ? <p className="m-0 text-[0.75rem] text-muted">{line.hint}</p> : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex items-start gap-3 rounded-xl border border-border p-3" data-testid="alerts-app-edit">
        <div className="flex min-w-0 flex-1 flex-col">
          <b className="text-[0.85rem]">{P.editH}</b>
          <span className="text-[0.75rem] text-muted" data-testid="alerts-app-edit-state">{appEdit ? P.editOn : P.editOff}</span>
        </div>
        <Switch on={appEdit} label={P.editLabel} disabled={busy} onChange={(v) => void setEdit(v)} testId="alerts-app-edit-switch" />
      </div>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      {removing ? <RemoveConfirm A={A} title={fill(P.removeH, { name: nameOf(removing) })} body={P.removeP} go={P.remove} onCancel={() => setRemoving(null)} onGo={() => remove(removing)} /> : null}
    </div>
  );
}

const SMS_FALLBACK_CHOICES = [0, 2, 3, 5, 10, 15];

/** backup for people with the phone app (B11): how long Telegram and SMS wait for the phone to confirm the alarm; the same setting is in the phone app */
function SmsFallback({ minutes, A, onChanged }: { minutes: number; A: AlertsText; onChanged: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const { busy, problem, run } = useRun();
  const label = (n: number) => (n === 0 ? A.smsFallbackNow : fill(A.smsFallbackAfter, { n }));
  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-3" data-testid="alerts-sms-fallback">
      <span className="flex items-center gap-2 text-[0.9rem] font-bold"><Smartphone aria-hidden="true" className="h-4 w-4 text-primary" />{A.smsFallbackH}</span>
      <label className="flex flex-wrap items-center gap-2 text-[0.85rem] font-semibold">
        {A.smsFallbackLabel}
        <Select
          value={String(minutes)}
          disabled={busy}
          onChange={(e) => {
            const n = Number(e.target.value);
            void run(async () => {
              await api.setSmsFallback(n);
              toast(fill(A.smsFallbackSaved, { when: label(n) }));
              onChanged();
            });
          }}
          className="h-8 w-auto py-0 text-[0.8rem]"
          data-testid="alerts-sms-fallback-select"
        >
          {[...new Set([...SMS_FALLBACK_CHOICES, minutes])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{label(n)}</option>)}
        </Select>
      </label>
      <span className="text-[0.75rem] text-muted">{A.smsFallbackP}</span>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </div>
  );
}

/** push of this browser (the owner’s device): on / off, with the iPhone caveat */
function PushCard({ d, A, onChanged }: { d: AlertsDto; A: AlertsText; onChanged: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const { busy, problem, run } = useRun();
  const [here, setHere] = useState<boolean | null>(null);
  const [denied, setDenied] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [failed, setFailed] = useState(false);
  const support = pushSupport();
  const push = d.channels.push;
  useEffect(() => {
    if (!support.ok) return;
    void currentPushSubscription().then((s) => setHere(!!s));
  }, [support.ok]);
  // this browser is "on" only while the account still has devices (the channel chip's trash can removes them all)
  const on = here === true && push.devices > 0;
  async function enable() {
    setFailed(false);
    await run(async () => {
      const outcome = await subscribePush(api, push.publicKey!);
      setDenied(outcome === 'denied');
      setDismissed(outcome === 'dismissed');
      if (outcome === 'failed' || outcome === 'unsupported') {
        setFailed(true);
        return;
      }
      if (outcome === 'ok') {
        setHere(true);
        toast(A.pushEnabled);
        onChanged();
      }
    });
  }
  async function disable() {
    await run(async () => {
      // the browser is unsubscribed even when the account side fails (unsubscribePush always tries both), so this card must show "off" either way
      try {
        await unsubscribePush(api);
        toast(A.pushDisabled);
      } finally {
        setHere(false);
        onChanged();
      }
    });
  }
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3" data-testid="alerts-push">
      <span className="flex items-center gap-2 text-[0.9rem] font-bold"><Smartphone aria-hidden="true" className="h-4 w-4 text-primary" />{A.pushH}{push.devices ? <span className="font-normal text-muted">· {fill(A.pushDevices, { n: push.devices })}</span> : null}</span>
      {!push.available ? (push.misconfigured
        ? <p className="m-0 rounded-lg border border-warn bg-warn-bg px-3 py-2 text-[0.8rem]" role="status" data-testid="alerts-push-misconfigured">{A.pushMisconfigured}</p>
        : <p className="m-0 text-[0.85rem] text-muted" data-testid="alerts-push-off">{A.pushOff}</p>) : !support.ok ? <p className="m-0 text-[0.85rem] text-muted" data-testid="alerts-push-unsupported">{A.pushUnsupported}</p> : (
        <>
          <p className="m-0 text-[0.85rem] text-muted">{A.pushP}</p>
          <div className="flex flex-wrap items-center gap-2">
            {on ? <><span className="text-[0.85rem] font-semibold text-primary" data-testid="alerts-push-on">{A.pushOn}</span><Button size="sm" variant="ghost" disabled={busy} onClick={() => void disable()} data-testid="alerts-push-disable">{A.pushDisable}</Button></>
              : <Button size="sm" variant="secondary" disabled={busy || here === null} onClick={() => void enable()} data-testid="alerts-push-enable">{A.pushEnable}</Button>}
          </div>
        </>
      )}
      {denied ? <p className="m-0 rounded-lg border border-warn bg-warn-bg px-3 py-2 text-[0.8rem]" role="alert" data-testid="alerts-push-denied">{A.pushDenied}</p> : null}
      {dismissed ? <p className="m-0 rounded-lg border border-warn bg-warn-bg px-3 py-2 text-[0.8rem]" role="alert" data-testid="alerts-push-dismissed">{A.pushDismissed}</p> : null}
      {failed ? <p className="m-0 rounded-lg border border-warn bg-warn-bg px-3 py-2 text-[0.8rem]" role="alert" data-testid="alerts-push-failed">{A.pushFailed}</p> : null}
      <p className="m-0 text-[0.75rem] text-muted" data-testid="alerts-push-iphone">{A.pushIphone}</p>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </div>
  );
}

function Channels({ d, A, lang, onChanged }: { d: AlertsDto; A: AlertsText; lang: string; onChanged: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const { busy, problem, run } = useRun();
  const [link, setLink] = useState<{ url: string; before: number; recipientId: string | null; name: string | null } | null>(null);
  const [adding, setAdding] = useState(false);
  const [addingChannelFor, setAddingChannelFor] = useState<string | null>(null);
  // the person whose phone gets a code (B8); a new phone remounts the phone list so it shows up at once
  const [pairingFor, setPairingFor] = useState<string | null>(null);
  const [phonesKey, setPhonesKey] = useState(0);
  // a person or a channel waiting for "Remove" in the question (AUD-153)
  const [removing, setRemoving] = useState<{ r: AlertRecipientDto; c?: AlertChannelDto } | null>(null);
  const tg = d.channels.telegram;
  const sms = d.channels.sms;
  const recipientCount = d.recipients.length;
  const joined = !!link && (link.recipientId ? d.recipients.find((r) => r.id === link.recipientId)?.channels.some((c) => c.kind === 'telegram') : recipientCount > link.before);
  // while the link is open: refresh until someone pressed Start in the bot
  useEffect(() => {
    if (!link || joined) return;
    const id = window.setInterval(onChanged, 5000);
    return () => window.clearInterval(id);
  }, [link, joined, onChanged]);
  const newest = link?.name ?? d.recipients.at(-1)?.name;
  useEffect(() => {
    if (joined && newest) toast(fill(A.joined, { name: newest }));
  }, [joined, newest, A.joined, toast]);

  const newLink = (r?: AlertRecipientDto) => run(async () => {
    const res = await api.createTelegramLink(r?.id);
    setLink({ url: res.url, before: recipientCount, recipientId: r?.id ?? null, name: r?.name ?? null });
    setAddingChannelFor(null);
  });
  const toggle = (r: AlertRecipientDto) => run(async () => { await api.updateAlertRecipient(r.id, { enabled: !r.enabled }); onChanged(); });
  const remove = (r: AlertRecipientDto) => run(async () => { await api.deleteAlertRecipient(r.id); toast(fill(A.removed, { name: r.name })); onChanged(); });
  const toggleChannel = (r: AlertRecipientDto, c: AlertChannelDto) => run(async () => { await api.updateAlertChannel(r.id, c.id, { enabled: !(c.enabled && !c.failed) }); onChanged(); });
  const removeChannel = (r: AlertRecipientDto, c: AlertChannelDto) => run(async () => { await api.deleteAlertChannel(r.id, c.id); toast(A.channelRemoved); onChanged(); });
  const devices = d.channels.push.devices;
  const ask = removing
    ? removing.c
      ? channelAsk(A, removing.r, removing.c, devices)
      : { title: fill(A.removeAsk.recipientH, { name: removing.r.name }), body: [fill(A.removeAsk.recipientP, { name: removing.r.name }), removing.r.isOwner && devices > 0 ? fill(A.removeAsk.ownerP, { n: devices }) : ''].filter(Boolean).join(' ') }
    : null;
  function confirmRemove() {
    if (!removing) return;
    const { r, c } = removing;
    setRemoving(null);
    void (c ? removeChannel(r, c) : remove(r));
  }
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast(A.copied);
    } catch { /* no clipboard: the link is on screen */ }
  }
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'long' });

  return (
    <section className={cn(card, 'gap-4 p-5 sm:p-6')} aria-labelledby="al-ch" data-testid="alerts-channels">
      <div>
        <h2 id="al-ch" className="m-0 text-[1.1rem] font-bold">{A.channelsH}</h2>
        <p className="m-0 mt-0.5 text-[0.85rem] text-muted">{A.channelsLead}</p>
      </div>
      {!tg.available ? <p className="m-0 text-[0.8rem] text-muted" data-testid="alerts-telegram-off">{A.telegramOff}</p> : null}
      {d.recipients.length ? (
        <ul className="m-0 grid list-none gap-0 p-0" data-testid="alerts-recipients">
          {d.recipients.map((r) => (
            <li key={r.id} className="flex flex-col gap-2 border-b border-border py-3 last:border-0" data-testid="alerts-recipient" data-recipient-id={r.id}>
              <div className="flex items-center gap-2">
                <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#E3ECF8] text-[0.8rem] font-bold text-[#2A5DA8]">{r.name.charAt(0)}</span>
                <span className="min-w-0 flex-1 truncate text-[0.9rem] font-semibold">
                  {r.name}{r.isOwner ? <span className="font-normal text-muted"> · {A.owner}</span> : null}
                  {!r.enabled ? <span className="font-normal text-muted" title={A.blockedHint}> · {A.muted}</span> : null}
                  {r.locale || r.units ? <span className="font-normal text-muted"> · {[r.locale ? LOCALE_NAMES[r.locale as Locale] ?? r.locale : null, r.units === 'mmol' ? 'mmol/L' : r.units === 'mg/dl' ? 'mg/dL' : null].filter(Boolean).join(', ')}</span> : null}
                </span>
                <button type="button" onClick={() => void toggle(r)} disabled={busy} className="h-8 rounded-[9px] border border-border px-2.5 text-[0.75rem] font-semibold hover:bg-surface2">{r.enabled ? A.mute : A.unmute}<span className="sr-only">: {r.name}</span></button>
                <button type="button" onClick={() => setRemoving({ r })} disabled={busy} aria-label={`${A.remove}: ${r.name}`} className="grid h-8 w-8 place-items-center rounded-[9px] border border-border text-muted hover:bg-surface2"><Trash2 aria-hidden="true" className="h-3.5 w-3.5" /></button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pl-10">
                {r.channels.length ? r.channels.map((c) => <ChannelChip key={c.id} A={A} r={r} c={c} busy={busy} onToggle={() => void toggleChannel(r, c)} onRemove={() => setRemoving({ r, c })} />) : <span className="text-[0.75rem] text-muted" data-testid="alerts-no-channels">{A.noChannels}</span>}
                {addingChannelFor === r.id ? null : (
                  <button type="button" disabled={busy} onClick={() => { setAddingChannelFor(r.id); setAdding(false); }} aria-label={fill(A.addChannelFor, { name: r.name })} className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-border px-2.5 text-[0.72rem] font-semibold text-muted hover:bg-surface2" data-testid="alerts-add-channel-open"><Plus aria-hidden="true" className="h-3 w-3" />{A.addChannel}</button>
                )}
                {r.isOwner || pairingFor === r.id ? null : (
                  <button type="button" disabled={busy} onClick={() => { setPairingFor(r.id); setAddingChannelFor(null); }} aria-label={fill(A.pairPhone.openFor, { name: r.name })} className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-border px-2.5 text-[0.72rem] font-semibold text-muted hover:bg-surface2" data-testid="alerts-pair-open"><Smartphone aria-hidden="true" className="h-3 w-3" />{A.pairPhone.open}</button>
                )}
              </div>
              {r.channels.filter((c) => (c.kind === 'sms' || c.kind === 'email') && c.verifyStatus !== 'verified').map((c) => (
                <div key={`verify-${c.id}`} className="pl-10"><ChannelVerify A={A} r={r} c={c} lang={lang} onChanged={onChanged} /></div>
              ))}
              {r.channels.some((c) => c.kind === 'push' && c.noDevices && c.enabled && !c.failed) ? (
                <div className="pl-10"><p className="m-0 rounded-xl border border-warn bg-warn-bg px-3 py-2 text-[0.8rem]" role="status" data-testid="alerts-push-no-devices">{A.pushNoDevices}</p></div>
              ) : null}
              {addingChannelFor === r.id ? <div className="pl-10"><AddChannel A={A} r={r} channels={d.channels} onDone={() => { setAddingChannelFor(null); toast(A.channelAdded); onChanged(); }} onCancel={() => setAddingChannelFor(null)} onTelegram={() => void newLink(r)} /></div> : null}
              {pairingFor === r.id ? <div className="pl-10"><PhonePairing A={A} r={r} lang={lang} onClose={() => setPairingFor(null)} onJoined={() => { setPairingFor(null); setPhonesKey((k) => k + 1); onChanged(); }} /></div> : null}
            </li>
          ))}
        </ul>
      ) : <p className="m-0 text-[0.85rem] text-muted">{A.recipientsEmpty}</p>}
      {link && !joined ? (
        <div className="flex flex-col gap-3 rounded-2xl bg-surface2 p-4" data-testid="alerts-link">
          <b className="text-[0.9rem]">{link.name ? fill(A.linkFor, { name: link.name }) : A.linkH}</b>
          <div className="mx-auto h-36 w-36 overflow-hidden rounded-lg"><Qr text={link.url} label={A.linkH} testId="alerts-qr" /></div>
          <p className="m-0 text-[0.8rem] text-muted">{A.linkHint}</p>
          <div className="flex flex-wrap gap-2">
            <a href={link.url} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-[#229ED9] px-3 text-[0.8rem] font-bold text-white hover:opacity-90"><Send aria-hidden="true" className="h-4 w-4" />{A.openTelegram}</a>
            <button type="button" onClick={() => void copy(link.url)} className="inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-border bg-surface px-3 text-[0.8rem] font-semibold"><Copy aria-hidden="true" className="h-4 w-4" />{A.copy}</button>
            <Button size="sm" variant="ghost" onClick={() => setLink(null)}>{A.cancel}</Button>
          </div>
          <span className="text-[0.75rem] text-muted" role="status">{A.waiting}</span>
        </div>
      ) : adding ? (
        <AddRecipient A={A} channels={d.channels} onDone={(r) => { setAdding(false); toast(fill(A.added, { name: r.name })); onChanged(); }} onCancel={() => setAdding(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => { setAdding(true); setAddingChannelFor(null); }} disabled={busy} data-testid="alerts-add-recipient-open"><Plus aria-hidden="true" className="h-4 w-4" />{A.addPerson}</Button>
          {tg.available ? <Button variant="ghost" size="sm" onClick={() => void newLink()} disabled={busy} data-testid="alerts-add-telegram"><MessageCircle aria-hidden="true" className="h-4 w-4 text-[#229ED9]" />{A.addTelegram}</Button> : null}
        </div>
      )}
      <AppPhones key={phonesKey} A={A} lang={lang} appEdit={d.appEdit !== false} onChanged={onChanged} />
      <PushCard d={d} A={A} onChanged={onChanged} />
      <div className="flex flex-col gap-1 border-t border-border pt-3" data-testid="alerts-sms">
        <span className="flex items-center gap-2 text-[0.9rem] font-bold"><MessageSquare aria-hidden="true" className="h-4 w-4 text-primary" />{A.smsH}</span>
        {!sms?.available ? (sms?.misconfigured
          ? <span className="rounded-lg border border-warn bg-warn-bg px-3 py-2 text-[0.8rem]" role="status" data-testid="alerts-sms-misconfigured">{A.smsMisconfigured}</span>
          : <span className="text-[0.8rem] text-muted" data-testid="alerts-sms-off">{A.smsOff}</span>) : (
          <>
            <span className={cn('text-[0.8rem]', sms.exhausted ? 'font-semibold text-warn' : 'text-muted')} data-testid="alerts-sms-usage">{sms.exhausted && sms.resetsAt ? fill(A.smsExhausted, { date: date.format(new Date(sms.resetsAt)) }) : fill(A.smsUsage, { used: sms.used, limit: sms.limit })}</span>
            <span className="text-[0.75rem] text-muted">{A.smsNoValue}</span>
          </>
        )}
      </div>
      {/* Telegram i SMS osób z telefonem czekają na telefon: ustawienie widać także bez SMS-ów na serwerze */}
      {d.smsFallbackMin !== undefined ? <SmsFallback minutes={d.smsFallbackMin} A={A} onChanged={onChanged} /> : null}
      <div className="flex flex-col gap-1 border-t border-border pt-3">
        <span className="flex items-center gap-2 text-[0.9rem] font-bold"><Mail aria-hidden="true" className="h-4 w-4 text-primary" />{d.channels.email ? fill(A.emailTo, { email: d.channels.email }) : A.ch.email}</span>
        <span className="text-[0.8rem] text-muted">{A.emailHint}</span>
      </div>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      {ask ? <RemoveConfirm A={A} title={ask.title} body={ask.body} onCancel={() => setRemoving(null)} onGo={confirmRemove} /> : null}
    </section>
  );
}

/* ------------------------------------------------------------------ Telegram preview + test */

function Preview({ p, A, onSent }: { p: AlertPersonDto; A: AlertsText; onSent: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  async function test() {
    setBusy(true);
    setProblem(null);
    try {
      await api.sendAlertTest(p.subscriptionId);
      toast(A.testSent);
      onSent();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={cn(card, 'gap-3 p-5 sm:p-6')} aria-labelledby="al-prev" data-testid="alerts-preview">
      <h2 id="al-prev" className="m-0 text-[1.1rem] font-bold">{A.previewH}</h2>
      <div className="rounded-2xl bg-[#EAF4FB] p-4 text-[#14201E] dark:bg-[#15293A] dark:text-[#E8F1F8]" data-testid="alerts-preview-msg">
        <b className="block text-[0.95rem]">🟠 {fill(A.previewMsg, { name: personName(p.subdomain) })}</b>
        <span className="block text-[1.25rem] font-extrabold tracking-[-0.01em]">{A.previewValue} <span className="text-[0.85rem] font-normal opacity-80">{A.previewSub}</span></span>
        <span className="block text-[0.8rem] opacity-70">{A.previewTime}</span>
        <div className="mt-3 grid grid-cols-2 gap-2">{A.previewButtons.map((b) => <span key={b} className="rounded-lg bg-white/80 py-2 text-center text-[0.8rem] font-bold text-[#1F6FA3] dark:bg-white/10 dark:text-[#8CC8F0]">{b}</span>)}</div>
        <span className="mt-2 block rounded-lg bg-white/80 py-2 text-center text-[0.8rem] font-bold text-[#1F6FA3] dark:bg-white/10 dark:text-[#8CC8F0]">{A.previewOpen}</span>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-[0.8rem] font-semibold">{A.previewAfterH}</span>
        {A.previewAfter.map((x) => <span key={x} className="rounded-xl bg-[#EAF4FB] px-3 py-2 text-[0.8rem] text-[#14201E] dark:bg-[#15293A] dark:text-[#E8F1F8]">{fill(x, { name: personName(p.subdomain) })}</span>)}
      </div>
      <p className="m-0 text-[0.8rem] text-muted">{A.previewNote}</p>
      <Button variant="secondary" size="sm" onClick={() => void test()} disabled={busy} data-testid="alerts-test">{A.test}</Button>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </section>
  );
}

/* ------------------------------------------------------------------ history */

function timelineOf(h: AlertHistoryDto): AlertEventDto[] {
  return [...(h.events ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Last ack/undo on the timeline. Delivery and snooze are not an acknowledgement. No clicks → the row’s ackedBy. */
function confirmedName(h: AlertHistoryDto): string | null {
  const clicks = timelineOf(h).filter((e) => e.action === 'ack' || e.action === 'undo');
  const last = clicks.at(-1);
  if (!last) return h.ackedBy;
  return last.action === 'ack' ? last.by : null;
}

function eventLine(e: AlertEventDto, A: AlertsText, time: string): string {
  const tpl = e.action === 'ack' ? A.eventAck : e.action === 'undo' ? A.eventUndo : e.action === 'mute' ? A.eventMute : A.eventSnooze;
  const line = fill(tpl, { name: e.by, time });
  return e.via && e.via !== 'telegram' ? `${line} (${fill(A.via, { channel: channelName(e.via, A) })})` : line;
}

function channelName(ch: AlertChannelKind | 'panel' | undefined, A: AlertsText): string {
  return ch === 'email' ? A.channelEmail : ch === 'telegram' ? A.channelTelegram : ch === 'sms' ? A.channelSms : ch === 'push' ? A.channelPush : '—';
}

function deliveredLine(e: AlertEventDto, A: AlertsText, time: string): string {
  return fill(A.deliveredLine, { name: e.by, channel: channelName(e.channel, A), time });
}

function deliveryLine(d: AlertDeliveryDto, A: AlertsText, hm: (iso: string) => string): string {
  // zapas za telefonem (B11: Telegram, SMS): czeka do godziny albo wyszedł / odpadł jako zapas
  const fallback = d.dueAt ? (d.status === 'waiting' ? fill(A.deliveryFallbackAt, { time: hm(d.dueAt) }) : A.deliveryFallback) : null;
  const notes = [fallback, d.error ? (A.deliveryError[d.error] ?? d.error) : null].filter(Boolean).join(', ');
  const status = `${A.deliveryStatus[d.status] ?? d.status}${notes ? ` (${notes})` : ''}`;
  return fill(A.deliveryLine, { name: d.recipient, channel: channelName(d.channel, A), status });
}

/** Godzina lokalna zawsze z dwukropkiem (`14:08`), niezależnie od separatora locale. */
function clockHm(fmt: Intl.DateTimeFormat, iso: string): string {
  const parts = fmt.formatToParts(new Date(iso));
  const h = parts.find((p) => p.type === 'hour')?.value ?? '';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '';
  return `${h}:${m}`;
}

function History({ items, lang, A }: { items: AlertHistoryDto[]; lang: string; A: AlertsText }) {
  const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const date = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });
  const [now] = useState(() => Date.now());
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const when = (iso: string) => {
    const t = Date.parse(iso);
    const day = (x: number) => new Date(x).toDateString();
    if (day(t) === day(now)) return fill(A.today, { time: time.format(t) });
    if (day(t) === day(now - 86_400_000)) return fill(A.yesterday, { time: time.format(t) });
    return `${date.format(t)} ${time.format(t)}`;
  };
  const what = (h: AlertHistoryDto) => {
    if (h.rule === 'resolved') return `${A.names.resolved}: ${(A.names[h.ofRule ?? ''] ?? '').toLowerCase()}`;
    const n = A.names[h.rule] ?? h.rule;
    if (h.value === null) return n;
    const v = h.rule === 'no_data' || h.rule === 'loop_stale' ? fill(A.min, { n: h.value }) : h.rule === 'sensor_ending' ? fill(A.hours, { n: h.value }) : h.rule === 'phone_battery' ? `${h.value}%` : h.rule === 'fast_drop' ? `${h.value} mg/dL / 5 min` : `${h.value} mg/dL`;
    return `${n} ${v}`;
  };
  return (
    <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="al-hist" data-testid="alerts-history">
      <h2 id="al-hist" className="m-0 mb-3 text-[1.1rem] font-bold">{A.historyH}</h2>
      {items.length ? (
        <ul className="m-0 grid list-none p-0">
          {items.map((h) => {
            const events = timelineOf(h);
            const got = events.filter((e) => e.action === 'delivered');
            const clicks = events.filter((e) => e.action !== 'delivered');
            const who = confirmedName(h);
            const expanded = !!open[h.id];
            const listId = `alert-events-${h.id}`;
            return (
              <li key={h.id} className="flex flex-col gap-1 border-b border-border py-2.5 text-[0.9rem] last:border-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                  <span className="min-w-0"><span className="text-muted">{when(h.at)}</span> · <b>{personName(h.subdomain)} · {what(h)}</b></span>
                  <span className="text-[0.8rem] text-muted">{[h.delivered, A.status[h.status], who ? fill(A.ackedBy, { name: who }) : null].filter(Boolean).join(' · ')}</span>
                </div>
                {events.length || h.deliveries?.length ? (
                  <div className="min-w-0">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={listId}
                      data-testid="alert-events-toggle"
                      onClick={() => setOpen((s) => ({ ...s, [h.id]: !s[h.id] }))}
                      className="inline-flex min-h-11 w-full items-center justify-start rounded-lg border border-border bg-surface px-3 text-left text-[0.85rem] font-semibold text-foreground hover:bg-surface2 focus-visible:outline-solid focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-primary sm:w-auto"
                    >
                      {expanded ? A.eventsHide : A.eventsShow}
                    </button>
                    {expanded ? (
                      <div id={listId} className="mt-1 space-y-2" data-testid="alert-events">
                        {h.deliveries?.length ? (
                          <div>
                            <h3 className="m-0 text-[0.8rem] font-semibold text-muted">{A.deliveriesH}</h3>
                            <ul className="m-0 mt-1 list-disc space-y-1 rounded-lg border border-border bg-surface2 py-2 pl-8 pr-3 text-[0.85rem] text-foreground" data-testid="alert-deliveries">
                              {h.deliveries.map((x, i) => <li key={`${x.recipient}-${x.channel}-${i}`} data-status={x.status}>{deliveryLine(x, A, (iso) => clockHm(time, iso))}</li>)}
                            </ul>
                          </div>
                        ) : null}
                        {got.length ? (
                          <div>
                            <h3 className="m-0 text-[0.8rem] font-semibold text-muted">{A.gotH}</h3>
                            <ul className="m-0 mt-1 list-disc space-y-1 rounded-lg border border-border bg-surface2 py-2 pl-8 pr-3 text-[0.85rem] text-foreground" data-testid="alert-delivered">
                              {got.map((e, i) => <li key={`${e.by}-${e.channel}-${e.at}-${i}`}>{deliveredLine(e, A, clockHm(time, e.at))}</li>)}
                            </ul>
                          </div>
                        ) : null}
                        {clicks.length ? (
                          <div>
                            <h3 className="m-0 text-[0.8rem] font-semibold text-muted">{A.clicksH}</h3>
                            <ul className="m-0 mt-1 list-disc space-y-1 rounded-lg border border-border bg-surface2 py-2 pl-8 pr-3 text-[0.85rem] text-foreground" data-testid="alert-clicks">
                              {clicks.map((e, i) => <li key={`${e.action}-${e.at}-${i}`}>{eventLine(e, A, clockHm(time, e.at))}</li>)}
                            </ul>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : <p className="m-0 text-[0.9rem] text-muted">{A.historyEmpty}</p>}
    </section>
  );
}
