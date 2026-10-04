import { BellRing, Copy, Mail, MessageCircle, Send, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AlertEventDto, AlertHistoryDto, AlertPersonDto, AlertRecipientDto, AlertRuleDto, AlertsDto, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { alertsText, type AlertsText } from './alertsText';
import { useAccountMe } from './hooks';
import { personName } from './model';
import { PersonPicker, usePerson } from './PersonPicker';
import { Qr } from './SourcesPage';
import { fill } from './text';

/*
 * Opieka › Powiadomienia – GET/PUT /v1/me/alerts, POST /v1/me/alerts/test, POST /v1/me/alerts/telegram/link,
 * PATCH/DELETE /v1/me/alerts/recipients/:id. Rules of the person (safety rules free and through quiet hours), each with
 * its threshold and channels; the Telegram recipients of the account (joined by a one-off link to the bot), the e-mail,
 * quiet hours, a test and the history. The orchestrator evaluates and sends – an extra to the CGM app alarms.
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
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const A = alertsText(lang);
  const api = useApi();
  const me = useAccountMe();
  const { rows, picked, pick } = usePerson(me.data);
  const data = useAsync<AlertsDto>((signal) => api.getAlerts({ signal }), [api]);
  const [override, setOverride] = useState<AlertPersonDto | null>(null);
  const d = data.data;
  const fromList = d?.items.find((x) => x.subscriptionId === picked?.sub.id) ?? d?.items[0] ?? null;
  const p = override && override.subscriptionId === fromList?.subscriptionId ? override : fromList;
  const saved = (x: AlertPersonDto) => setOverride(x);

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
              {GROUPS.map((g) => (
                <section key={g.key} className={cn(card, 'p-5 sm:p-6')} aria-labelledby={`al-${g.key}`} data-testid={`alerts-group-${g.key}`}>
                  <h2 id={`al-${g.key}`} className="m-0 mb-2 text-[1.1rem] font-bold">{A.groups[g.key]}</h2>
                  <ul className="m-0 grid list-none p-0">
                    {g.rules.map((k) => {
                      const r = p.rules.find((x) => x.rule === k);
                      return r ? <RuleRow key={k} p={p} r={r} lang={lang} A={A} telegramOn={d.channels.telegram.available} onSaved={saved} /> : null;
                    })}
                  </ul>
                </section>
              ))}
              <Quiet p={p} A={A} onSaved={saved} />
              <History items={d.history} lang={lang} A={A} />
            </div>
            <div className="flex min-w-0 flex-col gap-5">
              <Channels d={d} A={A} onChanged={data.reload} />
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

function RuleRow({ p, r, lang, A, telegramOn, onSaved }: { p: AlertPersonDto; r: AlertRuleDto; lang: string; A: AlertsText; telegramOn: boolean; onSaved: (x: AlertPersonDto) => void }) {
  const { busy, problem, save } = useSave(onSaved, p.subscriptionId, A);
  const name = A.names[r.rule]!;
  const put = (x: Partial<Pick<AlertRuleDto, 'enabled' | 'threshold' | 'telegram' | 'email'>>) =>
    void save({ rules: [{ rule: r.rule, enabled: r.enabled, threshold: r.threshold, telegram: r.telegram, email: r.email, ...x }] });
  const chip = (ch: 'telegram' | 'email', Icon: typeof Mail) => (
    <button type="button" aria-pressed={r[ch]} aria-label={fill(A.chLabel, { ch: A.ch[ch], rule: name })} disabled={busy || !r.enabled || (ch === 'telegram' && !telegramOn)} onClick={() => put({ [ch]: !r[ch] })}
      className={cn('inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[0.75rem] font-semibold disabled:opacity-50', r[ch] && r.enabled ? 'border-primary bg-primary-soft text-primary' : 'border-border bg-surface text-muted hover:bg-surface2')}>
      <Icon aria-hidden="true" className="h-3.5 w-3.5" />{A.ch[ch]}
    </button>
  );
  return (
    <li className="flex flex-col gap-2.5 border-b border-border py-4 first:pt-2 last:border-0 last:pb-0" data-testid={`alert-rule-${r.rule}`}>
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <b className="text-[1rem]">{name}</b>
            {r.free ? <span className="rounded-full bg-[#E4F4EC] px-2 py-0.5 text-[0.7rem] font-bold text-[#0B6B47] dark:bg-[#123A2C] dark:text-[#7FDCB5]">{A.free}</span> : null}
            {r.active && r.enabled ? <span className="inline-flex items-center gap-1 rounded-full bg-[#FBF0DE] px-2 py-0.5 text-[0.7rem] font-bold text-[#8A4F06] dark:bg-[#3A2E14] dark:text-[#F2B45A]" data-testid="alert-active"><BellRing aria-hidden="true" className="h-3 w-3" />{A.activeNow}</span> : null}
          </div>
          <p className="m-0 mt-0.5 text-[0.9rem] text-muted">{fill(A.desc[r.rule]!, { t: fmtThreshold(r, r.threshold, p.units, lang, A) })}{r.breaksQuiet ? ` ${A.breaksQuiet}.` : ''}</p>
        </div>
        <Switch on={r.enabled} label={fill(A.switchLabel, { rule: name })} disabled={busy} onChange={(v) => put({ enabled: v })} testId="alert-switch" />
      </div>
      {r.enabled ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-[0.8rem] font-semibold text-muted">
            {A.threshold}
            <Select value={String(r.threshold)} disabled={busy} onChange={(e) => put({ threshold: Number(e.target.value) })} className="h-8 w-auto py-0 text-[0.8rem]" aria-label={`${A.threshold}: ${name}`} data-testid="alert-threshold">
              {options(r).map((n) => <option key={n} value={n}>{fmtThreshold(r, n, p.units, lang, A)}</option>)}
            </Select>
          </label>
          <span className="ml-auto flex flex-wrap gap-1.5">{chip('telegram', MessageCircle)}{chip('email', Mail)}</span>
        </div>
      ) : null}
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </li>
  );
}

/* ------------------------------------------------------------------ quiet hours */

function Quiet({ p, A, onSaved }: { p: AlertPersonDto; A: AlertsText; onSaved: (x: AlertPersonDto) => void }) {
  const { busy, problem, save } = useSave(onSaved, p.subscriptionId, A);
  const q = p.quiet;
  const put = (x: Partial<AlertPersonDto['quiet']>) => void save({ quiet: { ...q, ...x } });
  return (
    <section className={cn(card, 'gap-3 p-5 sm:p-6')} aria-labelledby="al-quiet" data-testid="alerts-quiet">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 id="al-quiet" className="m-0 text-[1.1rem] font-bold">{A.quietH}</h2>
          <p className="m-0 mt-0.5 text-[0.9rem] text-muted" data-testid="alerts-quiet-text">{q.muteLow ? A.quietTextMuted : A.quietText}</p>
        </div>
        <Switch on={q.enabled} label={A.quietLabel} disabled={busy} onChange={(v) => put({ enabled: v })} testId="alerts-quiet-switch" />
      </div>
      {q.enabled ? (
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

/* ------------------------------------------------------------------ channels: Telegram recipients + e-mail */

function Channels({ d, A, onChanged }: { d: AlertsDto; A: AlertsText; onChanged: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [link, setLink] = useState<{ url: string; before: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const tg = d.channels.telegram;
  const joined = link && d.recipients.length > link.before;
  // while the link is open: refresh until someone pressed Start in the bot
  useEffect(() => {
    if (!link || joined) return;
    const id = window.setInterval(onChanged, 5000);
    return () => window.clearInterval(id);
  }, [link, joined, onChanged]);
  const newest = d.recipients.at(-1)?.name;
  useEffect(() => {
    if (joined && newest) toast(fill(A.joined, { name: newest }));
  }, [joined, newest, A.joined, toast]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  const newLink = () => run(async () => {
    const r = await api.createTelegramLink();
    setLink({ url: r.url, before: d.recipients.length });
  });
  const toggle = (r: AlertRecipientDto) => run(async () => { await api.updateAlertRecipient(r.id, { enabled: !r.enabled }); onChanged(); });
  const remove = (r: AlertRecipientDto) => run(async () => { await api.deleteAlertRecipient(r.id); toast(fill(A.removed, { name: r.name })); onChanged(); });
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast(A.copied);
    } catch { /* no clipboard: the link is on screen */ }
  }

  return (
    <section className={cn(card, 'gap-4 p-5 sm:p-6')} aria-labelledby="al-ch" data-testid="alerts-channels">
      <h2 id="al-ch" className="m-0 text-[1.1rem] font-bold">{A.channelsH}</h2>
      <div className="flex flex-col gap-2.5">
        <span className="flex items-center gap-2 text-[0.9rem] font-bold"><MessageCircle aria-hidden="true" className="h-4 w-4 text-[#229ED9]" />Telegram{tg.bot ? <span className="font-normal text-muted">@{tg.bot}</span> : null}</span>
        {!tg.available ? <p className="m-0 text-[0.85rem] text-muted" data-testid="alerts-telegram-off">{A.telegramOff}</p> : (
          <>
            {d.recipients.length ? (
              <ul className="m-0 grid list-none gap-0 p-0" data-testid="alerts-recipients">
                {d.recipients.map((r) => (
                  <li key={r.id} className="flex items-center gap-2 border-b border-border py-2 last:border-0">
                    <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#E3ECF8] text-[0.8rem] font-bold text-[#2A5DA8]">{r.name.charAt(0)}</span>
                    <span className="min-w-0 flex-1 truncate text-[0.9rem] font-semibold">{r.name}{!r.enabled ? <span className="font-normal text-muted" title={A.blockedHint}> · {A.muted}</span> : null}</span>
                    <button type="button" onClick={() => void toggle(r)} disabled={busy} className="h-8 rounded-[9px] border border-border px-2.5 text-[0.75rem] font-semibold hover:bg-surface2">{r.enabled ? A.mute : A.unmute}<span className="sr-only">: {r.name}</span></button>
                    <button type="button" onClick={() => void remove(r)} disabled={busy} aria-label={`${A.remove}: ${r.name}`} className="grid h-8 w-8 place-items-center rounded-[9px] border border-border text-muted hover:bg-surface2"><Trash2 aria-hidden="true" className="h-3.5 w-3.5" /></button>
                  </li>
                ))}
              </ul>
            ) : <p className="m-0 text-[0.85rem] text-muted">{A.recipientsEmpty}</p>}
            {link && !joined ? (
              <div className="flex flex-col gap-3 rounded-2xl bg-surface2 p-4" data-testid="alerts-link">
                <b className="text-[0.9rem]">{A.linkH}</b>
                <div className="mx-auto h-36 w-36 overflow-hidden rounded-lg"><Qr text={link.url} label={A.linkH} testId="alerts-qr" /></div>
                <p className="m-0 text-[0.8rem] text-muted">{A.linkHint}</p>
                <div className="flex flex-wrap gap-2">
                  <a href={link.url} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-[#229ED9] px-3 text-[0.8rem] font-bold text-white hover:opacity-90"><Send aria-hidden="true" className="h-4 w-4" />{A.openTelegram}</a>
                  <button type="button" onClick={() => void copy(link.url)} className="inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-border bg-surface px-3 text-[0.8rem] font-semibold"><Copy aria-hidden="true" className="h-4 w-4" />{A.copy}</button>
                </div>
                <span className="text-[0.75rem] text-muted" role="status">{A.waiting}</span>
              </div>
            ) : (
              <Button variant="secondary" size="sm" onClick={() => void newLink()} disabled={busy} data-testid="alerts-add-telegram">{A.addPerson}</Button>
            )}
          </>
        )}
      </div>
      <div className="flex flex-col gap-1 border-t border-border pt-3">
        <span className="flex items-center gap-2 text-[0.9rem] font-bold"><Mail aria-hidden="true" className="h-4 w-4 text-primary" />{d.channels.email ? fill(A.emailTo, { email: d.channels.email }) : A.ch.email}</span>
        <span className="text-[0.8rem] text-muted">{A.emailHint}</span>
      </div>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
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
  const tpl = e.action === 'ack' ? A.eventAck : e.action === 'undo' ? A.eventUndo : A.eventSnooze;
  return fill(tpl, { name: e.by, time });
}

function deliveredLine(e: AlertEventDto, A: AlertsText, time: string): string {
  const channel = e.channel === 'email' ? A.channelEmail : e.channel === 'telegram' ? A.channelTelegram : '—';
  return fill(A.deliveredLine, { name: e.by, channel, time });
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
                {events.length ? (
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
