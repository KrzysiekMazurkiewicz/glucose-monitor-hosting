import { AlertTriangle, Check, Cloud, Copy, Eye, EyeOff, RefreshCw, Smartphone } from 'lucide-react';
import qrcode from 'qrcode-generator';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { DataSourceDto, DataSourceKind, DataSourcesDto, MeDto, ProblemDetails, UploaderConfigDto } from '@/api/types';
import { LegacyHostNote } from '@/components/LegacyHostNote';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { useAccountMe, useNow } from './hooks';
import { personName } from './model';
import { sourcesText, type SourcesText } from './sourcesText';
import { fill } from './text';

/*
 * Konfiguracja › Źródła danych – GET /v1/me/data-sources, PUT /v1/me/data-source, POST /v1/me/data-source/check,
 * GET /v1/me/data-source/uploader. Where the Nightscout of every person gets readings: the phone uploads (xDrip+, AAPS,
 * Loop, Juggluco) or Nightscout pulls from LibreLinkUp / Dexcom Share (its `connect` plugin). A failing source is on top
 * with what to do (new Abbott terms, changed password…), then every person with the status and "Change", then the
 * address, API secret and QR for the phone apps.
 */

const card = 'flex min-w-0 flex-col rounded-xl border border-border bg-surface';
const AVATAR = ['bg-[#DCEBE6] text-[#0E6B5E]', 'bg-[#EEEAF6] text-[#5B4A8A]', 'bg-[#FBF0DE] text-[#9A5B10]', 'bg-[#E3ECF8] text-[#2A5DA8]'];
const PILL = {
  ok: 'bg-[#E4F4EC] text-[#0B7A52] dark:bg-[#123A2C] dark:text-[#7FDCB5]',
  stale: 'bg-[#FBF0DE] text-[#9A5B10] dark:bg-[#3A2E14] dark:text-[#F2B45A]',
  waiting: 'bg-surface2 text-muted',
  error: 'bg-[#FBE4E4] text-[#B42A2A] dark:bg-[#3A1414] dark:text-[#FF8A7A]',
} as const;
const DOT = { ok: 'bg-[#16A36E]', stale: 'bg-[#E39A2E]', waiting: 'bg-[#A9B3B1]', error: 'bg-[#D64545]' } as const;

function agoText(iso: string | null, now: number, S: SourcesText): string {
  if (!iso) return '';
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 1) return S.ago.now;
  if (m < 60) return fill(S.ago.min, { n: m });
  if (m < 48 * 60) return fill(S.ago.h, { n: Math.round(m / 60) });
  return fill(S.ago.d, { n: Math.round(m / 1440) });
}

const nameOf = (s: DataSourceDto) => personName(s.subdomain || s.subscriptionId.slice(0, 6));

export function SourcesPage() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const S = sourcesText(lang);
  const api = useApi();
  const me = useAccountMe();
  const now = useNow(30_000);
  const list = useAsync<DataSourcesDto>((signal) => api.listDataSources({ signal }), [api]);
  const [edit, setEdit] = useState<DataSourceDto | null>(null);
  const items = list.data?.items ?? [];
  const problems = items.filter((s) => !s.verifying && (s.health === 'error' || s.health === 'stale'));
  const verifying = items.some((s) => s.verifying);
  // the orchestrator checks the vendor login in the background: refresh until it answered (usually well under a minute)
  useEffect(() => {
    if (!verifying) return;
    const id = window.setInterval(() => list.reload(), 4000);
    return () => window.clearInterval(id);
  }, [verifying, list]);
  const heading = (
    <div className="flex flex-col gap-1">
      <span className="text-[0.8rem] text-muted">{S.kicker}</span>
      <PageHeading title={S.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
      <p className="m-0 max-w-[720px] text-[0.9rem] leading-relaxed text-muted">{S.lead}</p>
    </div>
  );
  if (me.status === 'error' && !me.data) {
    return (
      <AccountShell current="sources">
        <div className="flex flex-col gap-5" data-testid="sources">{heading}<ProblemAlert problem={me.error} onRetry={me.reload} /></div>
      </AccountShell>
    );
  }

  return (
    <AccountShell current="sources" me={me.data}>
      <div className="flex flex-col gap-5" data-testid="sources">
        {heading}
        {list.status === 'error' && !list.data ? <ProblemAlert problem={list.error} onRetry={list.reload} /> : null}
        {!list.data && list.status === 'loading' ? <><Skeleton className="h-28 w-full rounded-xl" /><Skeleton className="h-48 w-full rounded-xl" /></> : null}
        {list.data && !items.length ? (
          <section className={cn(card, 'gap-2 p-6')} data-testid="sources-empty"><h2 className="m-0 text-[1.05rem] font-bold">{S.emptyH}</h2><p className="m-0 text-muted">{S.emptyP}</p></section>
        ) : null}
        {problems.map((s) => <SourceAlert key={s.subscriptionId} s={s} now={now} S={S} onChanged={list.reload} onEdit={() => setEdit(s)} />)}
        {items.length ? (
          <section className={card} aria-labelledby="src-list-h" data-testid="sources-list">
            <h2 id="src-list-h" className="sr-only">{S.listH}</h2>
            <ul className="m-0 list-none p-0">
              {items.map((s, i) => (
                <li key={s.subscriptionId} className="flex flex-wrap items-center gap-3.5 border-b border-border px-5 py-4 last:border-b-0" data-testid={`source-${s.subdomain}`}>
                  <span aria-hidden="true" className={cn('grid h-[38px] w-[38px] shrink-0 place-items-center rounded-full font-bold', AVATAR[i % AVATAR.length])}>{nameOf(s).charAt(0)}</span>
                  <span className="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5">
                    <span className="text-[0.95rem] font-bold">{nameOf(s)} <span className="font-normal text-muted">· {S.kinds[s.kind]}</span></span>
                    <span className="truncate text-[0.8rem] text-muted">
                      {s.kind !== 'uploader' && s.username ? `${s.username}${s.region ? ` · ${S.regions[s.region] ?? s.region}` : ''}` : s.chosenAtSignup && s.chosenAtSignup !== 'uploader' ? fill(S.signupHint, { src: S.kinds[s.chosenAtSignup] }) : S.kindHint[s.kind].split('.')[0]}
                    </span>
                  </span>
                  {s.verifying ? (
                    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[0.75rem] font-semibold', PILL.waiting)} data-testid="source-health" role="status">
                      <RefreshCw aria-hidden="true" className="h-3 w-3 animate-spin" />{S.verifying}
                    </span>
                  ) : (
                    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[0.75rem] font-semibold', PILL[s.health])} data-testid="source-health">
                      <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', DOT[s.health])} />
                      {s.health === 'error' ? fill(S.health.error, { err: S.errShort[s.errorCode ?? 'bad_credentials'] }) : fill(S.health[s.health], { ago: agoText(s.lastReadingAt, now, S) })}
                    </span>
                  )}
                  <button type="button" onClick={() => setEdit(s)} disabled={!s.running} title={s.running ? undefined : S.notRunning} className="h-10 rounded-[11px] border border-border bg-surface px-4 text-[0.85rem] font-semibold hover:bg-surface2 disabled:opacity-50" data-testid="source-change">
                    {S.change}<span className="sr-only">: {nameOf(s)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {items.length ? <UploaderCard items={items} S={S} me={me.data} lang={lang} /> : null}
      </div>
      {edit && list.data ? <SourceDialog s={edit} regions={list.data.regions} S={S} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); list.reload(); }} /> : null}
    </AccountShell>
  );
}

/* ------------------------------------------------------------------ failing source: why + what to do + "Check again" */

function SourceAlert({ s, now, S, onChanged, onEdit }: { s: DataSourceDto; now: number; S: SourcesText; onChanged: () => void; onEdit: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const name = nameOf(s);
  const src = S.kinds[s.kind];
  const key = s.health === 'error' && s.errorCode ? s.errorCode : s.kind === 'uploader' ? 'staleUploader' : 'stalePull';
  const vars = { name, src, region: s.errorRegion ? (S.regions[s.errorRegion] ?? s.errorRegion) : '' };
  const editFirst = key === 'bad_credentials' || key === 'wrong_region';

  async function check() {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.checkDataSource(s.subscriptionId);
      toast(r.kind === 'uploader' ? S.checkedUploader : r.verifying ? S.checkQueued : r.health === 'error' ? fill(S.checkedErr, { err: S.errShort[r.errorCode ?? 'bad_credentials'] }) : S.checkedOk);
      onChanged();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-xl border-2 border-[#E05A5A] bg-surface p-[22px]" aria-labelledby={`src-alert-${s.subscriptionId}`} data-testid="source-alert">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={`src-alert-${s.subscriptionId}`} className="m-0 flex items-center gap-2 text-[1rem] font-bold text-[#8E1F1F] dark:text-[#FF8A7A]">
          <AlertTriangle aria-hidden="true" className="h-[18px] w-[18px] shrink-0" />
          {s.lastReadingAt ? fill(S.alertTitle, { name, src, ago: agoText(s.lastReadingAt, now, S) }) : fill(S.alertTitleNever, { name, src })}
        </h2>
        <div className="flex flex-wrap gap-2">
          {editFirst ? <button type="button" onClick={onEdit} className="h-[38px] rounded-[10px] border border-border bg-surface px-3.5 text-[0.8rem] font-bold hover:bg-surface2">{S.change}</button> : null}
          <button type="button" onClick={() => void check()} disabled={busy} className="inline-flex h-[38px] items-center gap-2 rounded-[10px] bg-[#14201E] px-3.5 text-[0.8rem] font-bold text-white hover:bg-[#24332F] disabled:opacity-60 dark:border dark:border-white/15" data-testid="source-check">
            <RefreshCw aria-hidden="true" className={cn('h-4 w-4', busy && 'animate-spin')} />{busy ? S.checking : S.check}
          </button>
        </div>
      </div>
      <p className="m-0 text-[0.9rem] leading-relaxed text-muted" data-testid="source-why">{fill(S.why[key as keyof SourcesText['why']], vars)}</p>
      <ol className="m-0 flex list-none flex-wrap gap-2.5 p-0 text-[0.8rem]">
        {S.steps[key as keyof SourcesText['steps']].map((step, i) => (
          <li key={step} className="rounded-[10px] bg-surface2 px-3 py-2.5"><b>{i + 1}.</b> {fill(step, vars)}</li>
        ))}
      </ol>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </section>
  );
}

/* ------------------------------------------------------------------ "Change": phone / LibreLinkUp / Dexcom Share */

const KIND_ICON = { uploader: Smartphone, linkup: Cloud, dexcomshare: Cloud } as const;

function SourceDialog({ s, regions, S, onClose, onSaved }: { s: DataSourceDto; regions: DataSourcesDto['regions']; S: SourcesText; onClose: () => void; onSaved: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const initial: DataSourceKind = s.configured ? s.kind : (s.chosenAtSignup ?? s.kind);
  const [kind, setKind] = useState<DataSourceKind>(initial);
  const [username, setUsername] = useState(s.username ?? '');
  const [password, setPassword] = useState('');
  const [region, setRegion] = useState(s.region ?? 'EU');
  const [busy, setBusy] = useState(false);
  const [fieldErr, setFieldErr] = useState<{ field: string; code: string; region?: string } | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const name = nameOf(s);
  const regionList = kind === 'dexcomshare' ? regions.dexcomshare : regions.linkup;
  const regionValue = regionList.includes(region) ? region : (kind === 'dexcomshare' ? 'ous' : 'EU');
  const keepPassword = s.hasPassword && s.kind === kind && s.username === username.trim();

  async function save() {
    setBusy(true);
    setFieldErr(null);
    setProblem(null);
    try {
      const body = kind === 'uploader' ? { kind } as const : { kind, region: regionValue, username: username.trim(), ...(password ? { password } : {}) };
      await api.setDataSource(body, s.subscriptionId);
      toast(fill(S.saved, { name }));
      onSaved();
    } catch (e) {
      const p = toProblem(e);
      const first = p.errors?.[0];
      if ((p.code === 'data_source_rejected' || p.code === 'validation_error') && first) {
        setFieldErr({ field: first.field, code: first.code === 'required' ? 'required' : S.fieldErr[first.code] ? first.code : 'invalid', region: (p as { region?: string }).region });
      } else setProblem(p);
    } finally {
      setBusy(false);
    }
  }

  const err = (field: string) => (fieldErr?.field === field ? fill(S.fieldErr[fieldErr.code] ?? S.fieldErr.invalid!, { region: fieldErr.region ? (S.regions[fieldErr.region] ?? fieldErr.region) : '' }) : null);
  const label = 'text-[0.8rem] font-semibold';
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent title={fill(S.dlgTitle, { name })} description={S.dlgLead} className="max-w-[600px]" data-testid="source-dialog">
        <div role="radiogroup" aria-label={S.title} className="grid gap-2 sm:grid-cols-3">
          {(['uploader', 'linkup', 'dexcomshare'] as const).map((k) => {
            const Icon = KIND_ICON[k];
            return (
              <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => { setKind(k); setFieldErr(null); }} className={cn('flex flex-col items-start gap-1.5 rounded-lg border-2 p-3 text-left', kind === k ? 'border-primary bg-primary-soft' : 'border-border bg-surface hover:border-[#C9C3B6]')} data-testid={`source-kind-${k}`}>
                <Icon aria-hidden="true" className="h-5 w-5 text-primary" />
                <span className="text-[0.875rem] font-bold">{S.kinds[k]}</span>
              </button>
            );
          })}
        </div>
        <p className="m-0 text-[0.85rem] leading-relaxed text-muted">{S.kindHint[kind]}</p>
        {kind !== 'uploader' ? (
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <label htmlFor="src-user" className={label}>{S.login[kind]}</label>
              <Input id="src-user" type={kind === 'linkup' ? 'email' : 'text'} autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} aria-invalid={!!err('username')} aria-describedby={err('username') ? 'src-user-err' : undefined} />
              {err('username') ? <span id="src-user-err" role="alert" className="text-[0.8rem] text-g-low">{err('username')}</span> : null}
            </div>
            <div className="grid gap-1.5">
              <label htmlFor="src-pass" className={label}>{S.password}</label>
              <Input id="src-pass" type="password" autoComplete="new-password" value={password} placeholder={keepPassword ? S.passwordKeep : ''} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!err('password')} aria-describedby={err('password') ? 'src-pass-err' : undefined} />
              {err('password') ? <span id="src-pass-err" role="alert" className="text-[0.8rem] text-g-low">{err('password')}</span> : null}
            </div>
            <div className="grid gap-1.5">
              <label htmlFor="src-region" className={label}>{S.region}</label>
              <Select id="src-region" value={regionValue} onChange={(e) => setRegion(e.target.value)} aria-invalid={!!err('region')} aria-describedby={err('region') ? 'src-region-err' : undefined}>
                {regionList.map((r) => <option key={r} value={r}>{S.regions[r] ?? r}</option>)}
              </Select>
              {err('region') ? (
                <span id="src-region-err" role="alert" className="flex flex-wrap items-center gap-2 text-[0.8rem] text-g-low">
                  {err('region')}
                  {fieldErr?.region && regionList.includes(fieldErr.region) ? <button type="button" className="font-bold text-primary underline" onClick={() => { setRegion(fieldErr.region!); setFieldErr(null); }}>{fill(S.useRegion, { region: S.regions[fieldErr.region] ?? fieldErr.region })}</button> : null}
                </span>
              ) : null}
            </div>
            <p className="m-0 rounded-xl bg-surface2 px-3.5 py-3 text-[0.8rem] leading-relaxed text-muted">{kind === 'linkup' ? S.helpLinkup : S.helpDexcom} {S.privacy}</p>
          </div>
        ) : <p className="m-0 rounded-xl bg-surface2 px-3.5 py-3 text-[0.8rem] leading-relaxed text-muted">{S.helpUploader}</p>}
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        <p className="m-0 text-[0.75rem] text-muted">{S.restartNote}</p>
        <div className="flex flex-wrap justify-end gap-2.5">
          <DialogClose asChild><Button variant="secondary" disabled={busy}>{S.cancel}</Button></DialogClose>
          <Button onClick={() => void save()} disabled={busy || (kind !== 'uploader' && !username.trim())} data-testid="source-save">{busy ? S.saving : S.save}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ the phone apps: address, API secret, QR */

/** QR of `text` (also used by Powiadomienia for the Telegram link) */
export function Qr({ text, label, testId = 'source-qr' }: { text: string; label: string; testId?: string }) {
  const cells = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c},${r}h1v1h-1z`;
    return { n, d };
  }, [text]);
  return (
    <svg viewBox={`-2 -2 ${cells.n + 4} ${cells.n + 4}`} role="img" aria-label={label} className="h-full w-full" shapeRendering="crispEdges" data-testid={testId}>
      <rect x="-2" y="-2" width={cells.n + 4} height={cells.n + 4} fill="#fff" />
      <path d={cells.d} fill="#14201E" />
    </svg>
  );
}

function CopyRow({ label, value, shown, S, testId }: { label: string; value: string; shown: string; S: SourcesText; testId: string }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
      window.setTimeout(() => setDone(false), 1500);
    } catch { /* no clipboard (http, old browser): the value is visible to copy by hand */ }
  }
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-border py-3 last:border-b-0">
      <span className="w-full shrink-0 text-[0.85rem] text-muted sm:w-[120px]">{label}</span>
      <code className="min-w-0 flex-1 break-all font-mono text-[0.85rem] font-semibold" data-testid={testId}>{shown}</code>
      <button type="button" onClick={() => void copy()} className="inline-flex h-8 items-center gap-1.5 rounded-[9px] border border-border px-2.5 text-[0.75rem] font-semibold hover:bg-surface2">
        {done ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : <Copy aria-hidden="true" className="h-3.5 w-3.5" />}{done ? S.copied : S.copy}<span className="sr-only">: {label}</span>
      </button>
    </div>
  );
}

function UploaderCard({ items, S, me, lang }: { items: DataSourceDto[]; S: SourcesText; me: MeDto | null | undefined; lang: string }) {
  const api = useApi();
  const [sub, setSub] = useState(items.find((s) => s.kind === 'uploader')?.subscriptionId ?? items[0]!.subscriptionId);
  const [app, setApp] = useState<keyof SourcesText['how']>('xdrip');
  const [revealed, setRevealed] = useState<{ sub: string; cfg: UploaderConfigDto } | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const current = items.find((s) => s.subscriptionId === sub) ?? items[0]!;
  const cfg = revealed?.sub === current.subscriptionId ? revealed.cfg : null;

  async function reveal() {
    setProblem(null);
    try {
      setRevealed({ sub: current.subscriptionId, cfg: await api.getUploaderConfig(current.subscriptionId) });
    } catch (e) {
      setProblem(toProblem(e));
    }
  }

  return (
    <section className={cn(card, 'gap-5 p-6')} aria-labelledby="src-up-h" data-testid="source-uploader">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1"><h2 id="src-up-h" className="m-0 text-[1.1rem] font-extrabold">{S.upH}</h2><span className="text-[0.85rem] text-muted">{S.upLead}</span></div>
        {items.length > 1 ? (
          <label className="flex items-center gap-2 text-[0.8rem] font-semibold">{S.person}
            <Select value={current.subscriptionId} onChange={(e) => setSub(e.target.value)} className="h-10 w-auto">{items.map((s) => <option key={s.subscriptionId} value={s.subscriptionId}>{nameOf(s)}</option>)}</Select>
          </label>
        ) : null}
      </div>
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex w-[170px] shrink-0 flex-col items-center gap-2 text-center">
          <div className="grid h-[170px] w-[170px] place-items-center overflow-hidden rounded-lg border border-dashed border-border bg-surface2 p-2">
            {cfg ? <Qr text={cfg.xdripUrl} label={S.qrAlt} /> : <span className="px-3 text-[0.75rem] leading-snug text-muted">{S.qrLocked}</span>}
          </div>
          <span className="text-[0.7rem] leading-snug text-muted">{cfg ? S.qrHint : S.qrH}</span>
        </div>
        <div className="flex min-w-0 flex-[1_1_320px] flex-col">
          <CopyRow label={S.url} value={current.url} shown={current.url} S={S} testId="source-url" />
          <LegacyHostNote host={me?.instances?.find((x) => x.subscription.id === current.subscriptionId)?.instance?.legacyHost} until={me?.instances?.find((x) => x.subscription.id === current.subscriptionId)?.instance?.legacyUntil} lang={lang} />
          {cfg ? (
            <>
              <CopyRow label={S.secret} value={cfg.apiSecret} shown={cfg.apiSecret} S={S} testId="source-secret" />
              <CopyRow label={S.xdrip} value={cfg.xdripUrl} shown={cfg.xdripUrl} S={S} testId="source-xdrip" />
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-3 border-b border-border py-3">
              <span className="w-full shrink-0 text-[0.85rem] text-muted sm:w-[120px]">{S.secret}</span>
              <code className="min-w-0 flex-1 font-mono text-[0.85rem] font-semibold">{'•'.repeat(12)}</code>
              <button type="button" onClick={() => void reveal()} className="inline-flex h-8 items-center gap-1.5 rounded-[9px] border border-border px-2.5 text-[0.75rem] font-semibold hover:bg-surface2" data-testid="source-reveal"><Eye aria-hidden="true" className="h-3.5 w-3.5" />{S.show}</button>
            </div>
          )}
          {cfg ? <button type="button" onClick={() => setRevealed(null)} className="mt-2 inline-flex items-center gap-1.5 self-start text-[0.75rem] font-semibold text-muted hover:text-foreground"><EyeOff aria-hidden="true" className="h-3.5 w-3.5" />{S.hide}</button> : null}
          {problem ? <ProblemAlert problem={problem} className="mb-0! mt-3" /> : null}
          <div className="mt-4 flex flex-col gap-2.5">
            <div role="tablist" aria-label={S.upH} className="flex flex-wrap gap-0.5 self-start rounded-[10px] bg-surface2 p-[3px]">
              {(Object.keys(S.apps) as (keyof SourcesText['how'])[]).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={app === k} onClick={() => setApp(k)} className={cn('rounded-lg px-3 py-1.5 text-[0.8rem] font-semibold', app === k ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted')}>{S.apps[k]}</button>
              ))}
            </div>
            <div role="tabpanel" aria-label={S.apps[app]}>
              <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-[0.85rem] leading-relaxed" data-testid="source-how">
                {S.how[app].map((step) => <li key={step}>{step}</li>)}
              </ol>
            </div>
            <p className="m-0 text-[0.75rem] text-muted">{S.secretNote}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
