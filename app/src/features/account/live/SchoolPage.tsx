import { Copy, ExternalLink, Printer, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ProblemDetails, SchoolCardDto, SchoolCardInput, TeacherViewDto } from '@/api/types';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { useAccountMe } from './hooks';
import { PersonPicker, usePerson } from './PersonPicker';
import { schoolText, type SchoolText } from './schoolText';
import { Qr } from './SourcesPage';
import { fmtValue, TeacherCard } from './TeacherPage';
import { fill } from './text';

/*
 * Opieka › Pakiet szkolny – GET/PUT /v1/me/school, POST/DELETE /v1/me/school/link. The parent fills in the card
 * (class, what to do when low / high in their own words, glucagon, phones, when the card turns red / amber) and gets
 * a link for the teacher (no login, /s/:token) with a QR code; "Print the card" prints it for the classroom.
 */

const card = 'flex min-w-0 flex-col rounded-xl border border-border bg-surface';
const label = 'grid gap-1.5 text-[0.8rem] font-semibold';
const area = 'min-h-[84px] w-full rounded-[10px] border border-border bg-surface px-3 py-2 text-[0.9rem] font-normal outline-hidden focus-visible:ring-2 focus-visible:ring-primary';
const LOWS = [60, 65, 70, 75, 80, 90, 100];
const HIGHS = [180, 200, 220, 250, 270, 300, 350];
const expired = (link: NonNullable<SchoolCardDto['link']>, now: number) => Date.parse(link.expiresAt) <= now;

export function SchoolPage() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const S = schoolText(lang);
  const api = useApi();
  const me = useAccountMe();
  const { rows, picked, pick } = usePerson(me.data);
  const list = useAsync<{ items: SchoolCardDto[] }>((signal) => api.listSchool({ signal }), [api]);
  const [override, setOverride] = useState<SchoolCardDto | null>(null);
  const items = list.data?.items ?? [];
  const fromList = items.find((x) => x.subscriptionId === picked?.sub.id) ?? items[0] ?? null;
  const d = override && override.subscriptionId === fromList?.subscriptionId ? override : fromList;
  const [now] = useState(() => Date.now());

  return (
    <AccountShell current="school" me={me.data}>
      <div className="flex flex-col gap-5 print:hidden" data-testid="school">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-[0.8rem] text-muted">{S.kicker}</span>
            <PageHeading title={S.title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
            <p className="m-0 max-w-[720px] text-[0.9rem] leading-relaxed text-muted">{S.lead}</p>
          </div>
          <PersonPicker label={S.person} rows={rows} picked={picked} pick={pick} />
        </div>
        {list.status === 'error' && !list.data ? <ProblemAlert problem={list.error} onRetry={list.reload} /> : null}
        {!list.data && list.status === 'loading' ? <Skeleton className="h-96 w-full rounded-xl" /> : null}
        {list.data && !d ? <section className={cn(card, 'gap-2 p-6')} data-testid="school-empty"><h2 className="m-0 text-[1.05rem] font-bold">{S.emptyH}</h2><p className="m-0 text-muted">{S.emptyP}</p></section> : null}
        {d ? (
          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
            <CardForm key={d.subscriptionId} d={d} S={S} onSaved={setOverride} />
            <div className="flex min-w-0 flex-col gap-5">
              <LinkCard d={d} S={S} lang={lang} now={now} onChanged={(x) => { setOverride(x); list.reload(); }} />
              <Preview d={d} S={S} lang={lang} />
            </div>
          </div>
        ) : null}
      </div>
      {d ? <PrintCard d={d} S={S} live={!!d.link && !expired(d.link, now)} /> : null}
    </AccountShell>
  );
}

/* ------------------------------------------------------------------ the card form */

function CardForm({ d, S, onSaved }: { d: SchoolCardDto; S: SchoolText; onSaved: (x: SchoolCardDto) => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [f, setF] = useState<SchoolCardInput>(d.card);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const set = <K extends keyof SchoolCardInput>(k: K, v: SchoolCardInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const setPhone = (i: number, k: 'name' | 'phone', v: string) => setF((x) => ({ ...x, contacts: x.contacts.map((c, j) => (j === i ? { ...c, [k]: v } : c)) }));
  const g = (n: number) => fmtValue(n, d.units, 'pl');

  async function save() {
    setBusy(true);
    setProblem(null);
    try {
      const contacts = f.contacts.filter((c) => c.name.trim() || c.phone.trim());
      onSaved(await api.saveSchool({ ...f, contacts }, d.subscriptionId));
      toast(S.saved);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="school-card-h" data-testid="school-form">
      <h2 id="school-card-h" className="m-0 mb-4 text-[1.1rem] font-bold">{S.cardH}</h2>
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_140px]">
          <label className={label}>{S.childName}<Input value={f.childName} maxLength={60} onChange={(e) => set('childName', e.target.value)} /></label>
          <label className={label}>{S.className}<Input value={f.className} maxLength={40} onChange={(e) => set('className', e.target.value)} /></label>
        </div>
        <label className={label}>{S.condition}<Input value={f.condition} maxLength={120} placeholder={S.conditionPh} onChange={(e) => set('condition', e.target.value)} /></label>
        <label className={label}>{S.lowText}<textarea className={area} value={f.lowText} maxLength={400} placeholder={S.lowPh} onChange={(e) => set('lowText', e.target.value)} /></label>
        <label className={label}>{S.highText}<textarea className={area} value={f.highText} maxLength={400} placeholder={S.highPh} onChange={(e) => set('highText', e.target.value)} /></label>
        <label className={label}>{S.glucagon}<Input value={f.glucagon} maxLength={120} placeholder={S.glucagonPh} onChange={(e) => set('glucagon', e.target.value)} /></label>
        <fieldset className="m-0 grid gap-2 border-0 p-0">
          <legend className="mb-1.5 text-[0.8rem] font-semibold">{S.phones}</legend>
          {f.contacts.map((c, i) => (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
              <Input aria-label={`${S.phoneName} ${i + 1}`} placeholder={S.phoneName} value={c.name} maxLength={40} onChange={(e) => setPhone(i, 'name', e.target.value)} />
              <Input aria-label={`${S.phoneNo} ${i + 1}`} placeholder={S.phoneNo} value={c.phone} maxLength={30} inputMode="tel" onChange={(e) => setPhone(i, 'phone', e.target.value)} />
              <button type="button" aria-label={S.removePhone} onClick={() => setF((x) => ({ ...x, contacts: x.contacts.filter((_, j) => j !== i) }))} className="grid h-10 w-10 place-items-center rounded-[10px] border border-border text-muted hover:bg-surface2"><Trash2 aria-hidden="true" className="h-4 w-4" /></button>
            </div>
          ))}
          {f.contacts.length < 4 ? <button type="button" onClick={() => setF((x) => ({ ...x, contacts: [...x.contacts, { name: '', phone: '' }] }))} className="self-start text-[0.85rem] font-semibold text-primary hover:underline" data-testid="school-add-phone">{S.addPhone}</button> : null}
        </fieldset>
        <fieldset className="m-0 grid gap-2 border-0 p-0">
          <legend className="mb-1.5 text-[0.8rem] font-semibold">{S.thresholds}</legend>
          <div className="flex flex-wrap gap-3">
            <label className="flex items-center gap-2 text-[0.85rem]">{S.lowBelow}<Select value={String(f.lowThreshold)} onChange={(e) => set('lowThreshold', Number(e.target.value))} className="h-9 w-auto">{[...new Set([...LOWS, f.lowThreshold])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{g(n)}</option>)}</Select></label>
            <label className="flex items-center gap-2 text-[0.85rem]">{S.highAbove}<Select value={String(f.highThreshold)} onChange={(e) => set('highThreshold', Number(e.target.value))} className="h-9 w-auto">{[...new Set([...HIGHS, f.highThreshold])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{g(n)}</option>)}</Select></label>
          </div>
        </fieldset>
        <fieldset className="m-0 grid gap-2 border-0 p-0" data-testid="school-show">
          <legend className="mb-1.5 text-[0.8rem] font-semibold">{S.showH}</legend>
          <RadioGroup value={f.showValue === false ? 'status' : 'value'} onValueChange={(v) => set('showValue', v !== 'status')} aria-label={S.showH} className="sm:grid-cols-2">
            {(['value', 'status'] as const).map((k) => (
              <label key={k} htmlFor={`school-show-${k}`} className={cn('flex cursor-pointer items-start gap-3 rounded-xl border-2 border-border bg-surface px-3.5 py-3 has-focus-visible:outline-solid has-focus-visible:outline-[3px] has-focus-visible:outline-offset-2 has-focus-visible:outline-primary', (f.showValue === false) === (k === 'status') && 'border-primary bg-primary-soft')}>
                <RadioGroupItem id={`school-show-${k}`} value={k} data-testid={`school-show-${k}`} />
                <span className="min-w-0">
                  <b className="block text-[0.9rem]">{k === 'value' ? S.showValue : S.showStatus}</b>
                  <span className="block text-[0.8rem] font-normal text-muted">{k === 'value' ? S.showValueHint : S.showStatusHint}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>
        <p className="m-0 text-[0.8rem] text-muted">{S.ownWords}</p>
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        <Button type="submit" disabled={busy} className="justify-self-start" data-testid="school-save">{busy ? S.saving : S.save}</Button>
      </form>
    </section>
  );
}

/* ------------------------------------------------------------------ the teacher link */

function LinkCard({ d, S, lang, now, onChanged }: { d: SchoolCardDto; S: SchoolText; lang: string; now: number; onChanged: (x: SchoolCardDto) => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const when = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const day = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'long', year: 'numeric' });
  const gone = !!d.link && expired(d.link, now);
  async function run(fn: () => Promise<SchoolCardDto>, msg: string) {
    setBusy(true);
    setProblem(null);
    try {
      onChanged(await fn());
      toast(msg);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast(S.copied);
    } catch { /* no clipboard: the link is on screen */ }
  }
  const btn = 'inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-border bg-surface px-3 text-[0.8rem] font-semibold hover:bg-surface2 disabled:opacity-50';
  return (
    <section className={cn(card, 'gap-3 p-5 sm:p-6')} aria-labelledby="school-link-h" data-testid="school-link">
      <h2 id="school-link-h" className="m-0 text-[1.1rem] font-bold">{S.linkH}</h2>
      {d.link ? (
        <>
          {gone ? (
            <p className="m-0 rounded-[10px] bg-[#FBEFD9] px-3 py-2 text-[0.9rem] text-[#7A4508] dark:bg-[#3A2E14] dark:text-[#F7CB84]" role="status" data-testid="school-expired">{fill(S.expired, { date: day.format(Date.parse(d.link.expiresAt)) })}</p>
          ) : (
            <>
              <div className="mx-auto h-40 w-40 overflow-hidden rounded-lg"><Qr text={d.link.url} label={S.linkH} testId="school-qr" /></div>
              <code className="break-all rounded-lg bg-surface2 px-3 py-2 font-mono text-[0.8rem]" data-testid="school-url">{d.link.url}</code>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btn} onClick={() => void copy(d.link!.url)}><Copy aria-hidden="true" className="h-4 w-4" />{S.copy}</button>
                <a className={cn(btn, 'text-foreground no-underline')} href={d.link.url} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" className="h-4 w-4" />{S.open}</a>
                <button type="button" className={btn} onClick={() => window.print()} data-testid="school-print"><Printer aria-hidden="true" className="h-4 w-4" />{S.print}</button>
              </div>
              <span className="text-[0.8rem] text-muted" data-testid="school-expires">{fill(S.expires, { date: day.format(Date.parse(d.link.expiresAt)) })}</span>
            </>
          )}
          <span className="text-[0.8rem] text-muted" data-testid="school-viewed">{d.link.viewedAt ? fill(S.viewed, { when: when.format(Date.parse(d.link.viewedAt)) }) : S.notViewed}</span>
          <div className="flex flex-wrap gap-2 border-t border-border pt-3">
            <button type="button" className={btn} disabled={busy} title={S.renewHint} onClick={() => void run(() => api.createSchoolLink(d.subscriptionId), S.renewed)} data-testid="school-renew"><RefreshCw aria-hidden="true" className="h-4 w-4" />{S.renew}</button>
            <button type="button" className={btn} disabled={busy} onClick={() => void run(() => api.revokeSchoolLink(d.subscriptionId), S.revoked)} data-testid="school-revoke">{S.revoke}</button>
          </div>
        </>
      ) : (
        <>
          <p className="m-0 text-[0.9rem] text-muted">{S.linkOff}</p>
          <Button onClick={() => void run(() => api.createSchoolLink(d.subscriptionId), S.created)} disabled={busy} className="justify-self-start" data-testid="school-create">{S.create}</Button>
        </>
      )}
      <p className="m-0 text-[0.75rem] text-muted" data-testid="school-privacy">{d.card.showValue ? S.privacy : S.privacyStatus}</p>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
    </section>
  );
}

/* ------------------------------------------------------------------ preview: what the teacher sees */

function Preview({ d, S, lang }: { d: SchoolCardDto; S: SchoolText; lang: string }) {
  const [now] = useState(() => Date.now());
  const shown = d.card.showValue;
  const base: TeacherViewDto = {
    childName: d.card.childName, className: d.card.className, units: d.units, status: 'ok', showValue: shown, value: shown ? 128 : null, direction: 'Flat', delta5: shown ? 2 : null, at: new Date(now - 3 * 60_000).toISOString(),
    instruction: '', glucagon: d.card.glucagon, contacts: d.card.contacts, lowThreshold: d.card.lowThreshold, highThreshold: d.card.highThreshold,
  };
  const low: TeacherViewDto = { ...base, status: 'low', value: shown ? d.card.lowThreshold - 8 : null, direction: 'FortyFiveDown', instruction: d.card.lowText };
  return (
    <section className={cn(card, 'gap-3 p-5 sm:p-6')} aria-labelledby="school-prev-h" data-testid="school-preview">
      <h2 id="school-prev-h" className="m-0 text-[1.1rem] font-bold">{S.previewH}</h2>
      <TeacherCard v={base} S={S} lang={lang} now={now} compact />
      {d.card.lowText ? <TeacherCard v={low} S={S} lang={lang} now={now} compact /> : null}
    </section>
  );
}

/* ------------------------------------------------------------------ the printed card (only when printing) */

function PrintCard({ d, S, live }: { d: SchoolCardDto; S: SchoolText; live: boolean }) {
  const c = d.card;
  const g = (n: number) => fmtValue(n, d.units, 'pl');
  return (
    <div className="hidden print:block" data-testid="school-printcard">
      <style>{'@media print { @page { margin: 14mm } header, footer, nav, [data-testid="account-nav"] { display: none !important } }'}</style>
      <div className="mx-auto max-w-[180mm] rounded-xl border-2 border-black p-6 text-black">
        <div className="flex items-start gap-5">
          {d.link && live ? <div className="h-32 w-32 shrink-0"><Qr text={d.link.url} label={S.printScan} testId="school-print-qr" /></div> : null}
          <div className="min-w-0 flex-1">
            <b className="block text-[1.6rem]">{c.childName}</b>
            <span className="block text-[1rem]">{[c.className, c.condition].filter(Boolean).join(' · ')}</span>
            {d.link && live ? <span className="mt-2 block text-[0.9rem]">{S.printScan}</span> : null}
          </div>
        </div>
        <dl className="mt-5 grid gap-3 text-[1rem]">
          {c.lowText ? <div><dt className="font-bold">{fill(S.printLow, { n: g(c.lowThreshold) })}</dt><dd className="m-0 whitespace-pre-line">{c.lowText}</dd></div> : null}
          {c.highText ? <div><dt className="font-bold">{fill(S.printHigh, { n: g(c.highThreshold) })}</dt><dd className="m-0 whitespace-pre-line">{c.highText}</dd></div> : null}
          {c.glucagon ? <div><dt className="font-bold">{S.t.glucagon}</dt><dd className="m-0">{c.glucagon}</dd></div> : null}
          {c.contacts.length ? <div><dt className="font-bold">{S.t.call}</dt><dd className="m-0">{c.contacts.map((x) => `${x.name} ${x.phone}`).join(' · ')}</dd></div> : null}
        </dl>
        <p className="mb-0 mt-4 text-[0.8rem]">{S.printFoot}</p>
      </div>
    </div>
  );
}
