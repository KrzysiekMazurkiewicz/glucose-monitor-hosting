import { Copy, ExternalLink, Lock, QrCode, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ProblemDetails, ShareCreatedDto, ShareDays, ShareLinkDto, ShareListDto, ShareScope } from '@/api/types';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Select } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useScreenPeople } from '@/features/entitlements/screenPeople';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { useAccountMe } from './hooks';
import { personName } from './model';
import { shareText, type ShareText } from './shareText';
import { Qr } from './SourcesPage';
import { fill } from './text';

/*
 * Opieka › Udostępnianie – GET/POST /v1/me/share, DELETE /v1/me/share/:id, POST /v1/me/share/:id/unlock. Read-only links for one person (current
 * glucose or the 14-day report for the doctor), with an expiry and an optional PIN (6 digits, shown once). A link whose PIN was guessed wrong too often
 * (the third lock) is off until the owner unlocks it here; a link with an old 4-digit PIN gets a hint to make a new one (AUD-078). Below: who else sees
 * the data (Telegram recipients, the school link) with links to where it is managed.
 */

const card = 'flex min-w-0 flex-col rounded-xl border border-border bg-surface';
const label = 'grid gap-1.5 text-[0.8rem] font-semibold';
const btn = 'inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-border bg-surface px-3 text-[0.8rem] font-semibold text-foreground no-underline hover:bg-surface2 disabled:opacity-50';
const DAYS: ShareDays[] = [1, 7, 30, 90, 365, null];

export function SharePage() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const S = shareText(lang);
  const api = useApi();
  const me = useAccountMe();
  const list = useAsync<ShareListDto>((signal) => api.listShare({ signal }), [api]);
  const [created, setCreated] = useState<ShareCreatedDto | null>(null);
  const d = list.data;

  return (
    <AccountShell current="share" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="share">
        <div className="flex flex-col gap-1">
          <span className="text-[0.8rem] text-muted">{S.kicker}</span>
          <PageHeading title={S.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
          <p className="m-0 max-w-[720px] text-[0.9rem] leading-relaxed text-muted">{S.lead}</p>
        </div>
        {list.status === 'error' && !d ? <ProblemAlert problem={list.error} onRetry={list.reload} /> : null}
        {!d && list.status === 'loading' ? <Skeleton className="h-96 w-full rounded-xl" /> : null}
        {d && !d.people.length ? <section className={cn(card, 'gap-2 p-6')} data-testid="share-empty"><h2 className="m-0 text-[1.05rem] font-bold">{S.emptyH}</h2><p className="m-0 text-muted">{S.emptyP}</p></section> : null}
        {d && d.people.length ? (
          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
            <div className="flex min-w-0 flex-col gap-5">
              {created ? <Created c={created} S={S} onClose={() => setCreated(null)} /> : <NewLink d={d} S={S} onCreated={(c) => { setCreated(c); list.reload(); }} />}
              <Links d={d} S={S} lang={lang} onChanged={list.reload} />
            </div>
            <Others d={d} S={S} lang={lang} />
          </div>
        ) : null}
      </div>
    </AccountShell>
  );
}

/* ------------------------------------------------------------------ new link */

function NewLink({ d, S, onCreated }: { d: ShareListDto; S: ShareText; onCreated: (c: ShareCreatedDto) => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [forWhom, setForWhom] = useState('');
  // a new link only for the people whose plan has Sharing (AUD-025); the links of every person stay listed below, to revoke
  const screenPeople = useScreenPeople();
  const people = d.people.filter((p) => !screenPeople || screenPeople(p.subscriptionId));
  const [sub, setSub] = useState((people[0] ?? d.people[0])!.subscriptionId);
  const [scope, setScope] = useState<ShareScope>('now');
  const [days, setDays] = useState<ShareDays>(30);
  const [pin, setPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  async function create() {
    setBusy(true);
    setProblem(null);
    try {
      onCreated(await api.createShare({ label: forWhom.trim(), scope, days, pin }, sub));
      toast(S.created);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="share-new-h" data-testid="share-new">
      <h2 id="share-new-h" className="m-0 mb-4 text-[1.1rem] font-bold">{S.newH}</h2>
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={label}>{S.forWhom}<Input value={forWhom} maxLength={40} placeholder={S.forWhomPh} onChange={(e) => setForWhom(e.target.value)} data-testid="share-label" required /></label>
          <label className={label}>{S.person}
            <Select value={sub} onChange={(e) => setSub(e.target.value)} data-testid="share-person">
              {people.map((p) => <option key={p.subscriptionId} value={p.subscriptionId}>{personName(p.subdomain)}</option>)}
            </Select>
          </label>
          <label className={label}>{S.valid}
            <Select value={days === null ? 'none' : String(days)} onChange={(e) => setDays(e.target.value === 'none' ? null : (Number(e.target.value) as ShareDays))} data-testid="share-days">
              {DAYS.map((x) => <option key={String(x)} value={x === null ? 'none' : String(x)}>{S.days[x === null ? 'none' : String(x)]}</option>)}
            </Select>
          </label>
        </div>
        <fieldset className="m-0 grid gap-2 border-0 p-0">
          <legend className="mb-1.5 text-[0.8rem] font-semibold">{S.scope}</legend>
          <RadioGroup value={scope} onValueChange={(v) => setScope(v as ShareScope)} aria-label={S.scope} className="sm:grid-cols-2">
            {(['now', 'report'] as const).map((k) => (
              <label key={k} htmlFor={`share-scope-${k}`} className={cn('flex cursor-pointer items-start gap-3 rounded-xl border-2 border-border bg-surface px-3.5 py-3 has-focus-visible:outline-solid has-focus-visible:outline-[3px] has-focus-visible:outline-offset-2 has-focus-visible:outline-primary', scope === k && 'border-primary bg-primary-soft')}>
                <RadioGroupItem id={`share-scope-${k}`} value={k} data-testid={`share-scope-${k}`} />
                <span className="min-w-0">
                  <b className="block text-[0.9rem]">{k === 'now' ? S.scopeNow : S.scopeReport}</b>
                  <span className="block text-[0.8rem] font-normal text-muted">{k === 'now' ? S.scopeNowHint : S.scopeReportHint}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>
        <label htmlFor="share-pin" className="flex cursor-pointer items-start gap-3">
          <Checkbox id="share-pin" checked={pin} onCheckedChange={(v) => setPin(v === true)} data-testid="share-pin" />
          <span className="text-[0.9rem]"><b className="block">{S.pin}</b><span className="text-[0.8rem] text-muted">{S.pinHint}</span></span>
        </label>
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        <Button type="submit" disabled={busy || !forWhom.trim()} className="justify-self-start" data-testid="share-create">{busy ? S.creating : S.create}</Button>
      </form>
    </section>
  );
}

function Created({ c, S, onClose }: { c: ShareCreatedDto; S: ShareText; onClose: () => void }) {
  const { toast } = useLive();
  return (
    <section className={cn(card, 'gap-3 border-2 border-primary p-5 sm:p-6')} aria-labelledby="share-created-h" data-testid="share-created" role="status">
      <h2 id="share-created-h" className="m-0 text-[1.1rem] font-bold">{fill(S.createdH, { label: c.link.label })}</h2>
      <div className="flex flex-wrap items-start gap-4">
        <div className="h-36 w-36 shrink-0 overflow-hidden rounded-lg"><Qr text={c.link.url} label={c.link.label} testId="share-created-qr" /></div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <code className="break-all rounded-lg bg-surface2 px-3 py-2 font-mono text-[0.8rem]" data-testid="share-created-url">{c.link.url}</code>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} onClick={() => void navigator.clipboard?.writeText(c.link.url).then(() => toast(S.copied), () => undefined)}><Copy aria-hidden="true" className="h-4 w-4" />{S.copy}</button>
            <a className={btn} href={c.link.url} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" className="h-4 w-4" />{S.open}</a>
          </div>
          {c.pin ? (
            <div className="rounded-xl bg-[#FBEFD9] p-3 text-[#7A4508] dark:bg-[#3A2E14] dark:text-[#F7CB84]" data-testid="share-created-pin">
              <b className="block font-mono text-[1.6rem] tracking-[0.3em]">{fill(S.pinShown, { pin: c.pin })}</b>
              <span className="text-[0.85rem]">{S.pinOnce}</span>
            </div>
          ) : null}
        </div>
      </div>
      <Button variant="secondary" className="self-start" onClick={onClose} data-testid="share-created-close">{S.close}</Button>
    </section>
  );
}

/* ------------------------------------------------------------------ the links */

function Links({ d, S, lang, onChanged }: { d: ShareListDto; S: ShareText; lang: string; onChanged: () => void }) {
  const live = d.links.filter((l) => !l.expired).length;
  return (
    <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="share-links-h" data-testid="share-links">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="share-links-h" className="m-0 text-[1.1rem] font-bold">{S.linksH}</h2>
        <span className="text-[0.8rem] text-muted">{fill(S.limit, { n: live, max: d.maxLinks })}</span>
      </div>
      {d.links.length ? (
        <ul className="m-0 grid list-none p-0">
          {d.links.map((l) => <LinkRow key={l.id} l={l} S={S} lang={lang} onChanged={onChanged} />)}
        </ul>
      ) : <p className="m-0 text-[0.9rem] text-muted">{S.linksEmpty}</p>}
      <p className="m-0 mt-3 text-[0.75rem] text-muted">{S.privacy}</p>
    </section>
  );
}

function LinkRow({ l, S, lang, onChanged }: { l: ShareLinkDto; S: ShareText; lang: string; onChanged: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [qr, setQr] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const day = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' });
  const when = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const valid = l.expiresAt ? fill(S.until, { date: day.format(Date.parse(l.expiresAt)) }) : S.noExpiry;
  async function revoke() {
    setBusy(true);
    setProblem(null);
    try {
      await api.revokeShare(l.id);
      toast(S.revoked);
      onChanged();
    } catch (e) {
      setProblem(toProblem(e));
      setBusy(false);
    }
  }
  async function unlock() {
    setBusy(true);
    setProblem(null);
    try {
      await api.unlockShare(l.id);
      toast(S.unlocked);
      onChanged();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="flex flex-col gap-2 border-b border-border py-3 last:border-0" data-testid="share-link" data-expired={l.expired || undefined}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <b>{l.label}</b>{' '}
          <span className={cn('ml-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.7rem] font-bold uppercase', l.hasPin ? 'bg-primary-soft text-primary' : 'bg-surface2 text-muted')}>{l.hasPin ? <><Lock aria-hidden="true" className="h-3 w-3" />{S.withPin}</> : S.noPin}</span>
          {l.expired ? <span className="ml-1 rounded-full bg-[#FBEFD9] px-2 py-0.5 text-[0.7rem] font-bold uppercase text-[#7A4508] dark:bg-[#3A2E14] dark:text-[#F7CB84]" data-testid="share-expired">{S.expired}</span> : null}
          <span className="block text-[0.85rem] text-muted">{fill(S.meta, { person: personName(l.subdomain), scope: l.scope === 'now' ? S.scopeNow : S.scopeReport, valid })}</span>
          <span className="block text-[0.8rem] text-muted">{l.viewedAt ? fill(S.views, { n: l.views, when: when.format(Date.parse(l.viewedAt)) }) : S.notViewed}</span>
          {l.hasPin && (l.pinFailed > 0 || l.pinLocks > 0) ? (
            <span className="block text-[0.8rem] text-muted" data-testid="share-pin-failed">
              {[l.pinFailed > 0 ? fill(S.pinFailed, { n: l.pinFailed }) : '', l.pinLocks > 0 ? fill(S.pinLocks, { n: l.pinLocks }) : ''].filter(Boolean).join(' · ')}
            </span>
          ) : null}
          {!l.expired ? <code className="mt-1 block truncate font-mono text-[0.75rem]">{l.url}</code> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {!l.expired ? (
            <>
              <button type="button" className={btn} onClick={() => void navigator.clipboard?.writeText(l.url).then(() => toast(S.copied), () => undefined)}><Copy aria-hidden="true" className="h-4 w-4" />{S.copy}</button>
              <button type="button" className={btn} aria-expanded={qr} onClick={() => setQr((x) => !x)}><QrCode aria-hidden="true" className="h-4 w-4" />{qr ? S.hideQr : S.qr}</button>
              <a className={btn} href={l.url} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" className="h-4 w-4" />{S.open}</a>
            </>
          ) : null}
          <button type="button" className={cn(btn, 'text-[#B42A2A]')} disabled={busy} onClick={() => setConfirm(true)} data-testid="share-revoke"><Trash2 aria-hidden="true" className="h-4 w-4" />{S.revoke}</button>
        </div>
      </div>
      {qr ? <div className="h-36 w-36 overflow-hidden rounded-lg"><Qr text={l.url} label={l.label} testId="share-qr" /></div> : null}
      {l.pinBlocked && !l.expired ? (
        <div className="flex flex-wrap items-center gap-2 rounded-[10px] bg-[#FBEFD9] px-3 py-2 text-[0.85rem] text-[#7A4508] dark:bg-[#3A2E14] dark:text-[#F7CB84]" role="alert" data-testid="share-blocked">
          <span className="min-w-0 flex-1"><b>{S.blockedBadge}.</b> {S.blockedP}</span>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void unlock()} data-testid="share-unlock">{S.unlock}</Button>
        </div>
      ) : l.hasPin && l.pinLength === 4 && !l.expired ? (
        <p className="m-0 text-[0.8rem] text-muted" data-testid="share-pin-short">{S.pinShortP}</p>
      ) : null}
      {confirm ? (
        <div className="flex flex-wrap items-center gap-2 rounded-[10px] bg-surface2 px-3 py-2 text-[0.85rem]" role="alert">
          <span className="flex-1">{S.revokeConfirm}</span>
          <Button size="sm" variant="outlineDanger" disabled={busy} onClick={() => void revoke()} data-testid="share-revoke-yes">{S.revokeYes}</Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirm(false)}>{S.cancel}</Button>
        </div>
      ) : null}
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </li>
  );
}

/* ------------------------------------------------------------------ who else */

function Others({ d, S, lang }: { d: ShareListDto; S: ShareText; lang: string }) {
  const day = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' });
  const names = d.others.telegram.filter((r) => r.enabled).map((r) => r.name);
  const ice = d.others.ice ?? []; // an older server does not send it
  return (
    <section className={cn(card, 'gap-3 p-5 sm:p-6')} aria-labelledby="share-others-h" data-testid="share-others">
      <h2 id="share-others-h" className="m-0 text-[1.1rem] font-bold">{S.othersH}</h2>
      <div className="flex flex-col gap-1">
        <p className="m-0 text-[0.9rem]">{names.length ? fill(S.othersRecipients, { names: names.join(', ') }) : S.othersRecipientsNone}</p>
        <Link to="/dashboard/alerts" className="text-[0.85rem] font-semibold text-primary">{S.manageAlerts}</Link>
      </div>
      <div className="flex flex-col gap-1 border-t border-border pt-3">
        {d.others.school.length
          ? d.others.school.map((x) => <p key={x.subscriptionId} className="m-0 text-[0.9rem]">{fill(S.othersSchool, { person: personName(x.subdomain), date: day.format(Date.parse(x.expiresAt)) })}</p>)
          : <p className="m-0 text-[0.9rem]">{S.othersSchoolNone}</p>}
        <Link to="/dashboard/school" className="text-[0.85rem] font-semibold text-primary">{S.manageSchool}</Link>
      </div>
      <div className="flex flex-col gap-1 border-t border-border pt-3" data-testid="share-others-ice">
        {ice.length
          ? ice.map((x) => <p key={x.subscriptionId} className="m-0 text-[0.9rem]">{fill(S.othersIce, { person: personName(x.subdomain), date: x.createdAt ? day.format(Date.parse(x.createdAt)) : '–' })}</p>)
          : <p className="m-0 text-[0.9rem]">{S.othersIceNone}</p>}
        <Link to="/dashboard/ice" className="text-[0.85rem] font-semibold text-primary">{S.manageIce}</Link>
      </div>
    </section>
  );
}
