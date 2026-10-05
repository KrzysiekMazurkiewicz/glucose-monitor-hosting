import { Copy, ExternalLink, Printer, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { makeProblem, toProblem } from '@/api/problem';
import type { IceCardDto, IceCardInput, IceDiabetesType, IcePublicFields, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useAsync } from '@/lib/async';
import { ICE_LIMITS, emptyIceContact, formatIcePhone, iceDay, normalizeIcePhone, type IcePublicKey } from '@/lib/ice';
import { cn } from '@/lib/utils';
import { IceCardView } from './IceCardView';
import { icePubText, iceText, type IceText } from './iceText';
import { useAccountMe } from './hooks';
import { PersonPicker, usePerson } from './PersonPicker';
import { Qr } from './SourcesPage';
import { fill } from './text';

/*
 * Opieka › Karta ICE – GET/PUT /v1/me/ice, POST/DELETE /v1/me/ice/link. The owner fills in the card (what helps, allergies, medication,
 * contacts), ticks which groups of fields a stranger may see, and gets an emergency link (no login, /i/:token) with a QR code and a
 * printable A6 card. The preview is the very projection the server serves on the link (`preview`), so it shows exactly what a stranger sees.
 * Turning the link off or replacing it makes printed cards useless, so both ask first; creating a link needs the owner's explicit consent.
 */

const card = 'flex min-w-0 flex-col rounded-xl border border-border bg-surface';
const label = 'grid gap-1.5 text-[0.8rem] font-semibold';
const area = 'min-h-[84px] w-full rounded-[10px] border-2 border-input-border bg-surface px-3 py-2 text-[0.9rem] font-normal outline-hidden focus-visible:ring-2 focus-visible:ring-primary aria-invalid:border-[#B42A2A]';
const err = 'text-[0.8rem] font-semibold text-[#B42A2A] dark:text-[#F4A3A3]';
const DIABETES: IceDiabetesType[] = ['type1', 'type2', 'other', 'unspecified'];

type Draft = IceCardInput & { publicFields: IcePublicFields };
interface Errors { fullName?: string; birthDate?: string; doctorPhone?: string; contacts: { name?: string; phone?: string }[]; any: boolean }

/** the server stays the authority; this only saves a round trip and points at the field */
function check(f: Draft, S: IceText): Errors {
  const e: Errors = { contacts: f.contacts.map(() => ({})), any: false };
  if (!f.fullName.trim()) e.fullName = S.nameRequired;
  if (f.birthDate) {
    const maxDay = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    if (f.birthDate < '1900-01-01' || f.birthDate > maxDay) e.birthDate = S.dateBad;
  }
  if (f.doctorPhone.trim() && normalizeIcePhone(f.doctorPhone) === null) e.doctorPhone = S.phoneBad;
  f.contacts.forEach((c, i) => {
    if (!c.name.trim() && !c.phone.trim()) return; // an empty row is simply dropped on save
    if (!c.name.trim()) e.contacts[i]!.name = S.contactNameRequired;
    if (normalizeIcePhone(c.phone) === null) e.contacts[i]!.phone = S.phoneBad;
  });
  e.any = !!(e.fullName || e.birthDate || e.doctorPhone || e.contacts.some((c) => c.name || c.phone));
  return e;
}

/** the payload the server gets: trimmed, empty contact rows dropped */
const payload = (f: Draft): IceCardInput => ({
  ...f,
  birthDate: f.birthDate || null,
  fullName: f.fullName.trim(),
  contacts: f.contacts.filter((c) => c.name.trim() || c.phone.trim()).map((c) => ({ name: c.name.trim(), relation: c.relation.trim(), phone: c.phone.trim() })),
});

export function IcePage() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const S = iceText(lang);
  const api = useApi();
  const me = useAccountMe();
  const { rows, picked, pick } = usePerson(me.data);
  const list = useAsync<{ items: IceCardDto[] }>((signal) => api.listIce(undefined, { signal }), [api]);
  const [override, setOverride] = useState<IceCardDto | null>(null);
  const [dirty, setDirty] = useState(false);
  const items = list.data?.items ?? [];
  // the list holds only the people whose plan has the screen: a picked person who is not in it must not show somebody else's card
  const fromList = items.find((x) => x.subscriptionId === picked?.sub.id) ?? (picked ? null : items[0] ?? null);
  const d = override && override.subscriptionId === fromList?.subscriptionId ? override : fromList;

  return (
    <AccountShell current="ice" me={me.data}>
      <div className="flex flex-col gap-5 print:hidden" data-testid="ice">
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
        {list.data && !d && !picked ? <section className={cn(card, 'gap-2 p-6')} data-testid="ice-empty-people"><h2 className="m-0 text-[1.05rem] font-bold">{S.emptyH}</h2><p className="m-0 text-muted">{S.emptyP}</p></section> : null}
        {list.data && !d && picked ? <ProblemAlert problem={makeProblem('screen_not_entitled', 403, 'This subscription does not include the ice screen')} /> : null}
        {d ? (
          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
            <CardForm key={d.subscriptionId} d={d} S={S} onSaved={setOverride} onDirty={setDirty} />
            <div className="flex min-w-0 flex-col gap-5">
              <LinkCard d={d} S={S} lang={lang} onChanged={(x) => { setOverride(x); list.reload(); }} onRevoked={() => { setOverride({ ...d, link: null }); list.reload(); }} />
              <Preview d={d} S={S} dirty={dirty} />
            </div>
          </div>
        ) : null}
      </div>
      {d?.preview && d.link?.active ? <PrintCard d={d} /> : null}
    </AccountShell>
  );
}

/* ------------------------------------------------------------------ the card form */

function PublicToggle({ k, name, f, setPf, S }: { k: IcePublicKey; name: string; f: Draft; setPf: (k: IcePublicKey, on: boolean) => void; S: IceText }) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-[0.8rem] font-normal text-muted">
      <Checkbox checked={f.publicFields[k]} onCheckedChange={(c) => setPf(k, c === true)} aria-label={`${S.publicOn}: ${name}`} data-testid={`ice-public-${k}`} className="mt-0" />
      <span>{S.publicOn}</span>
    </label>
  );
}

function CardForm({ d, S, onSaved, onDirty }: { d: IceCardDto; S: IceText; onSaved: (x: IceCardDto) => void; onDirty: (x: boolean) => void }) {
  const api = useApi();
  const { toast } = useLive();
  // a new card starts with an empty name: the profile name is a technical subdomain, and a stranger must never be shown it as the person's name
  const [f, setF] = useState<Draft>(() => d.card);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [errs, setErrs] = useState<Errors | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setF((x) => ({ ...x, [k]: v }));
  const setPf = (k: IcePublicKey, on: boolean) => setF((x) => ({ ...x, publicFields: { ...x.publicFields, [k]: on } }));
  const setContact = (i: number, k: 'name' | 'relation' | 'phone', v: string) => setF((x) => ({ ...x, contacts: x.contacts.map((c, j) => (j === i ? { ...c, [k]: v } : c)) }));
  const dirty = d.saved && JSON.stringify(f) !== JSON.stringify(d.card);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => { if (errs?.any) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(); }, [errs]);
  const today = new Date().toISOString().slice(0, 10);

  async function save() {
    const e = check(f, S);
    setErrs(e);
    if (e.any) return;
    setBusy(true);
    setProblem(null);
    try {
      const res = await api.saveIce(payload(f), d.subscriptionId);
      setF(res.card); // the server's normalised card (phones, trimmed texts) becomes the form again
      onSaved(res);
      toast(S.saved);
    } catch (x) {
      setProblem(toProblem(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="ice-card-h" data-testid="ice-form">
      <h2 id="ice-card-h" className="m-0 mb-1 text-[1.1rem] font-bold">{S.cardH}</h2>
      <p className="m-0 mb-4 text-[0.8rem] text-muted">{S.publicHint}</p>
      <form ref={formRef} className="grid gap-5" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="grid gap-2">
          <label className={label}>{S.fullName}
            <Input value={f.fullName} placeholder={S.fullNamePh} maxLength={ICE_LIMITS.fullName} aria-invalid={!!errs?.fullName} aria-describedby={errs?.fullName ? 'ice-err-name' : undefined} data-testid="ice-fullname" onChange={(e) => set('fullName', e.target.value)} />
          </label>
          {errs?.fullName ? <span id="ice-err-name" className={err} role="alert">{errs.fullName}</span> : null}
          <PublicToggle k="name" name={S.fullName} f={f} setPf={setPf} S={S} />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid content-start gap-2">
            <label className={label}>{S.birthDate}
              <Input type="date" value={f.birthDate ?? ''} min="1900-01-01" max={today} aria-invalid={!!errs?.birthDate} aria-describedby={errs?.birthDate ? 'ice-err-birth' : undefined} data-testid="ice-birth-input" onChange={(e) => set('birthDate', e.target.value || null)} />
            </label>
            {errs?.birthDate ? <span id="ice-err-birth" className={err} role="alert">{errs.birthDate}</span> : null}
            <PublicToggle k="birthDate" name={S.birthDate} f={f} setPf={setPf} S={S} />
          </div>
          <div className="grid content-start gap-2">
            <label className={label}>{S.diabetesType}
              <Select value={f.diabetesType} data-testid="ice-diabetes-input" onChange={(e) => set('diabetesType', e.target.value as IceDiabetesType)}>
                {DIABETES.map((k) => <option key={k} value={k}>{S.types[k]}</option>)}
              </Select>
            </label>
            <PublicToggle k="diabetesType" name={S.diabetesType} f={f} setPf={setPf} S={S} />
          </div>
        </div>

        <div className="grid gap-2">
          <label className={label}>{S.helps}
            <textarea className={cn(area, 'min-h-[110px]')} value={f.helps} maxLength={ICE_LIMITS.helps} placeholder={S.helpsPh} data-testid="ice-helps-input" onChange={(e) => set('helps', e.target.value)} />
          </label>
          <PublicToggle k="helps" name={S.helps} f={f} setPf={setPf} S={S} />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid content-start gap-2">
            <label className={label}>{S.equipment}
              <Input value={f.equipment} maxLength={ICE_LIMITS.equipment} placeholder={S.equipmentPh} data-testid="ice-equipment-input" onChange={(e) => set('equipment', e.target.value)} />
            </label>
            <PublicToggle k="equipment" name={S.equipment} f={f} setPf={setPf} S={S} />
          </div>
          <div className="grid content-start gap-2">
            <label className={label}>{S.allergies}
              <Input value={f.allergies} maxLength={ICE_LIMITS.allergies} data-testid="ice-allergies-input" onChange={(e) => set('allergies', e.target.value)} />
            </label>
            <PublicToggle k="allergies" name={S.allergies} f={f} setPf={setPf} S={S} />
          </div>
        </div>

        <div className="grid gap-2">
          <label className={label}>{S.medications}
            <textarea className={area} value={f.medications} maxLength={ICE_LIMITS.medications} placeholder={S.medicationsPh} data-testid="ice-medications-input" onChange={(e) => set('medications', e.target.value)} />
          </label>
          <PublicToggle k="medications" name={S.medications} f={f} setPf={setPf} S={S} />
        </div>

        <fieldset className="m-0 grid gap-2 border-0 p-0" data-testid="ice-contacts-input">
          <legend className="mb-1.5 text-[0.8rem] font-semibold">{S.contacts} <span className="font-normal text-muted">({S.contactsMax})</span></legend>
          {f.contacts.map((c, i) => (
            <div key={i} className="grid gap-1">
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1fr)_auto] gap-2 max-sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <Input aria-label={`${S.contactName} ${i + 1}`} placeholder={S.contactName} value={c.name} maxLength={ICE_LIMITS.contactName} aria-invalid={!!errs?.contacts[i]?.name} data-testid={`ice-contact-name-${i}`} onChange={(e) => setContact(i, 'name', e.target.value)} />
                <Input aria-label={`${S.contactRelation} ${i + 1}`} placeholder={S.contactRelation} value={c.relation} maxLength={ICE_LIMITS.relation} data-testid={`ice-contact-relation-${i}`} onChange={(e) => setContact(i, 'relation', e.target.value)} />
                <Input aria-label={`${S.contactPhone} ${i + 1}`} placeholder={S.contactPhone} value={c.phone} maxLength={30} inputMode="tel" autoComplete="off" aria-invalid={!!errs?.contacts[i]?.phone} data-testid={`ice-contact-phone-${i}`} onChange={(e) => setContact(i, 'phone', e.target.value)} />
                <button type="button" aria-label={`${S.removeContact} ${i + 1}`} onClick={() => setF((x) => ({ ...x, contacts: x.contacts.filter((_, j) => j !== i) }))} className="grid h-12 min-w-12 justify-self-end place-items-center rounded-[10px] border-2 border-input-border text-[1.2rem] text-muted hover:bg-surface2" data-testid={`ice-contact-remove-${i}`}>×</button>
              </div>
              {errs?.contacts[i]?.name ? <span className={err} role="alert">{errs.contacts[i]!.name}</span> : null}
              {errs?.contacts[i]?.phone ? <span className={err} role="alert">{errs.contacts[i]!.phone}</span> : null}
            </div>
          ))}
          {f.contacts.length < ICE_LIMITS.contacts
            ? <button type="button" onClick={() => setF((x) => ({ ...x, contacts: [...x.contacts, emptyIceContact()] }))} className="min-h-11 self-start text-[0.85rem] font-semibold text-primary hover:underline" data-testid="ice-contact-add">{S.addContact}</button>
            : null}
          <PublicToggle k="contacts" name={S.contacts} f={f} setPf={setPf} S={S} />
        </fieldset>

        <fieldset className="m-0 grid gap-2 border-0 p-0">
          <legend className="mb-1.5 text-[0.8rem] font-semibold">{S.doctor}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className={label}>{S.doctorName}<Input value={f.doctorName} maxLength={ICE_LIMITS.doctorName} data-testid="ice-doctor-name-input" onChange={(e) => set('doctorName', e.target.value)} /></label>
            <label className={label}>{S.doctorPhone}<Input value={f.doctorPhone} maxLength={30} inputMode="tel" autoComplete="off" aria-invalid={!!errs?.doctorPhone} aria-describedby={errs?.doctorPhone ? 'ice-err-doctor' : undefined} data-testid="ice-doctor-phone-input" onChange={(e) => set('doctorPhone', e.target.value)} /></label>
          </div>
          {errs?.doctorPhone ? <span id="ice-err-doctor" className={err} role="alert">{errs.doctorPhone}</span> : null}
          <PublicToggle k="doctor" name={S.doctor} f={f} setPf={setPf} S={S} />
        </fieldset>

        <div className="grid gap-2">
          <label className={label}>{S.notes}
            <textarea className={area} value={f.notes} maxLength={ICE_LIMITS.notes} data-testid="ice-notes-input" onChange={(e) => set('notes', e.target.value)} />
          </label>
          <PublicToggle k="notes" name={S.notes} f={f} setPf={setPf} S={S} />
        </div>

        <label className={cn(label, 'max-w-[240px]')}>{S.lang}
          <Select value={f.lang} data-testid="ice-lang-input" onChange={(e) => set('lang', e.target.value as 'pl' | 'en')}>
            <option value="pl">{S.langs.pl}</option>
            <option value="en">{S.langs.en}</option>
          </Select>
        </label>

        <p className="m-0 text-[0.8rem] text-muted">{S.ownWords}</p>
        {errs?.any ? <p className={err} role="alert" data-testid="ice-fix">{S.fixErrors}</p> : null}
        {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
        <Button type="submit" disabled={busy} className="justify-self-start" data-testid="ice-save">{busy ? S.saving : S.save}</Button>
      </form>
    </section>
  );
}

/* ------------------------------------------------------------------ the emergency link */

function LinkCard({ d, S, lang, onChanged, onRevoked }: { d: IceCardDto; S: IceText; lang: string; onChanged: (x: IceCardDto) => void; onRevoked: () => void }) {
  const api = useApi();
  const { toast } = useLive();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [consent, setConsent] = useState(false);
  const [confirm, setConfirm] = useState<'renew' | 'revoke' | null>(null);
  const when = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const ready = d.saved && !!d.card.fullName.trim();

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  const create = (msg: string) => run(async () => { onChanged(await api.createIceLink(d.subscriptionId)); setConsent(false); toast(msg); });
  const revoke = () => run(async () => { await api.revokeIceLink(d.subscriptionId); onRevoked(); toast(S.revoked); });
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast(S.copied);
    } catch { /* no clipboard: the link is on screen */ }
  }
  const btn = 'inline-flex h-11 items-center gap-1.5 rounded-[10px] border border-border bg-surface px-3 text-[0.8rem] font-semibold hover:bg-surface2 disabled:opacity-50';
  return (
    <section className={cn(card, 'gap-3 p-5 sm:p-6')} aria-labelledby="ice-link-h" data-testid="ice-link">
      <h2 id="ice-link-h" className="m-0 text-[1.1rem] font-bold">{S.linkH}</h2>
      {d.link ? (
        <>
          {!d.link.active ? <p className="m-0 rounded-lg bg-surface2 px-3 py-2 text-[0.85rem] font-semibold" role="status" data-testid="ice-link-inactive">{S.linkInactive}</p> : null}
          <div className="mx-auto h-40 w-40 overflow-hidden rounded-lg"><Qr text={d.link.url} label={S.linkH} testId="ice-qr" /></div>
          <code className="break-all rounded-lg bg-surface2 px-3 py-2 font-mono text-[0.8rem]" data-testid="ice-url">{d.link.url}</code>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} onClick={() => void copy(d.link!.url)} data-testid="ice-copy"><Copy aria-hidden="true" className="h-4 w-4" />{S.copy}</button>
            <a className={cn(btn, 'text-foreground no-underline')} href={d.link.url} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" className="h-4 w-4" />{S.open}</a>
            {d.link.active ? <button type="button" className={btn} onClick={() => window.print()} data-testid="ice-print"><Printer aria-hidden="true" className="h-4 w-4" />{S.print}</button> : null}
          </div>
          <span className="text-[0.8rem] text-muted" data-testid="ice-stats">
            {fill(S.views, { n: d.link.viewCount })} · {d.link.lastViewedAt ? fill(S.viewedAt, { when: when.format(Date.parse(d.link.lastViewedAt)) }) : S.notViewed}
          </span>
          <div className="flex flex-wrap gap-2 border-t border-border pt-3">
            <button type="button" className={btn} disabled={busy} onClick={() => setConfirm('renew')} data-testid="ice-renew"><RefreshCw aria-hidden="true" className="h-4 w-4" />{S.renew}</button>
            <button type="button" className={btn} disabled={busy} onClick={() => setConfirm('revoke')} data-testid="ice-revoke">{S.revoke}</button>
          </div>
        </>
      ) : (
        <>
          <p className="m-0 text-[0.9rem] text-muted">{S.linkOff}</p>
          {!ready ? <p className="m-0 text-[0.85rem] font-semibold" role="status" data-testid="ice-need-save">{S.needSave}</p> : null}
          <label className="flex min-h-11 items-start gap-2 text-[0.85rem]">
            <Checkbox checked={consent} onCheckedChange={(c) => setConsent(c === true)} disabled={!ready} data-testid="ice-consent" />
            <span>{S.consent}</span>
          </label>
          <Button onClick={() => void create(S.created)} disabled={busy || !ready || !consent} className="justify-self-start" data-testid="ice-create">{S.create}</Button>
        </>
      )}
      <p className="m-0 text-[0.75rem] text-muted" data-testid="ice-privacy">{S.privacy}</p>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      {confirm ? (
        <Dialog open onOpenChange={(o) => { if (!o && !busy) setConfirm(null); }}>
          <DialogContent title={confirm === 'renew' ? S.confirmRenewH : S.confirmRevokeH} description={confirm === 'renew' ? S.confirmRenewP : S.confirmRevokeP} data-testid="ice-confirm">
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>{S.cancel}</Button>
              <Button disabled={busy} onClick={() => void (confirm === 'renew' ? create(S.renewed) : revoke())} data-testid="ice-confirm-go">{confirm === 'renew' ? S.confirmRenewGo : S.confirmRevokeGo}</Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ preview: what a stranger sees */

function Preview({ d, S, dirty }: { d: IceCardDto; S: IceText; dirty: boolean }) {
  return (
    <section className={cn(card, 'gap-3 p-5 sm:p-6')} aria-labelledby="ice-prev-h" data-testid="ice-preview">
      <h2 id="ice-prev-h" className="m-0 text-[1.1rem] font-bold">{S.previewH}</h2>
      {dirty ? <p className="m-0 rounded-[10px] bg-[#FBEFD9] px-3 py-2 text-[0.85rem] text-[#7A4508] dark:bg-[#3A2E14] dark:text-[#F7CB84]" role="status" data-testid="ice-unsaved">{S.unsaved}</p> : null}
      {d.preview ? (
        <>
          <IceCardView v={d.preview} P={icePubText(d.preview.lang)} preview />
          <p className="m-0 text-[0.75rem] text-muted">{S.previewNote}</p>
        </>
      ) : <p className="m-0 text-muted" data-testid="ice-preview-none">{S.previewNone}</p>}
    </section>
  );
}

/* ------------------------------------------------------------------ the printed A6 card (only when printing) */

function PrintCard({ d }: { d: IceCardDto }) {
  const v = d.preview!;
  const P = icePubText(v.lang);
  const diabetes = v.diabetesType ? P.types[v.diabetesType] : null;
  return (
    <div className="hidden print:block" data-testid="ice-printcard" lang={v.lang}>
      <style>{'@media print { @page { size: A6; margin: 6mm } header, footer, nav, [data-testid="account-nav"] { display: none !important } }'}</style>
      <div className="mx-auto w-full max-w-[96mm] rounded-lg border-2 border-black p-3 text-[9pt] leading-snug text-black">
        <div className="flex items-start gap-3">
          {d.link ? <div className="h-[26mm] w-[26mm] shrink-0"><Qr text={d.link.url} label={P.scan} testId="ice-print-qr" /></div> : null}
          <div className="min-w-0 flex-1">
            <b className="block text-[7pt] uppercase tracking-[0.12em]">ICE · {P.tag}</b>
            {v.name ? <b className="block break-words text-[14pt] leading-tight">{v.name}</b> : null}
            {diabetes ? <span className="block">{P.diabetes}: {diabetes}</span> : null}
            {d.link ? <span className="mt-1 block text-[8pt]">{P.scan}</span> : null}
          </div>
        </div>
        <dl className="m-0 mt-2 grid gap-1.5">
          {v.helps ? <div><dt className="font-bold">{P.helps}</dt><dd className="m-0 whitespace-pre-line break-words">{v.helps}</dd></div> : null}
          {v.allergies ? <div><dt className="font-bold">{P.allergies}</dt><dd className="m-0 break-words">{v.allergies}</dd></div> : null}
          {v.medications ? <div><dt className="font-bold">{P.medications}</dt><dd className="m-0 whitespace-pre-line break-words">{v.medications}</dd></div> : null}
          {v.equipment ? <div><dt className="font-bold">{P.equipment}</dt><dd className="m-0 break-words">{v.equipment}</dd></div> : null}
          {v.birthDate ? <div><dt className="font-bold">{P.birth}</dt><dd className="m-0">{iceDay(v.birthDate, v.lang)}</dd></div> : null}
          {v.contacts.length ? <div><dt className="font-bold">{P.contacts}</dt><dd className="m-0">{v.contacts.map((c) => `${c.name}${c.relation ? ` (${c.relation})` : ''} ${formatIcePhone(c.phone)}`).join(' · ')}</dd></div> : null}
          {v.doctor ? <div><dt className="font-bold">{P.doctor}</dt><dd className="m-0">{[v.doctor.name, v.doctor.phone ? formatIcePhone(v.doctor.phone) : ''].filter(Boolean).join(' ')}</dd></div> : null}
          {v.notes ? <div><dt className="font-bold">{P.notes}</dt><dd className="m-0 whitespace-pre-line break-words">{v.notes}</dd></div> : null}
        </dl>
        <p className="m-0 mt-2 text-[7pt]">{P.foot}</p>
      </div>
    </div>
  );
}
