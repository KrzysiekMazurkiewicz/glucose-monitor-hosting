import { Phone } from 'lucide-react';
import type { IcePublicCardDto } from '@/api/types';
import { formatIcePhone, iceDay, iceHasContent, iceTelHref } from '@/lib/ice';
import { cn } from '@/lib/utils';
import type { IcePubText } from './iceText';
import { fill } from './text';

/*
 * The emergency card (Karta ICE): the very same component serves the public page /i/:token and the owner's preview in the panel,
 * so what the owner sees in the preview is what a stranger sees. It only draws what the server sent (the groups the owner switched on);
 * every text is rendered as plain text. `preview` turns the phone buttons into plain text (a stray tap in the panel must not dial).
 */

function Row({ label, testId, children }: { label: string; testId: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5" data-testid={testId}>
      <dt className="text-[0.75rem] font-bold uppercase tracking-[0.06em] text-muted print:text-black">{label}</dt>
      <dd className="m-0 whitespace-pre-line break-words text-[1rem] leading-snug">{children}</dd>
    </div>
  );
}

function CallButton({ name, relation, phone, preview, testId }: { name: string; relation: string; phone: string; preview: boolean; testId: string }) {
  const body = (
    <>
      <span aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary-soft text-primary"><Phone className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1">
        <b className="block break-words">{name}{relation ? <span className="font-normal text-muted print:text-black"> · {relation}</span> : null}</b>
        <span className="text-[1.05rem]">{formatIcePhone(phone)}</span>
      </span>
    </>
  );
  const cls = 'flex min-h-[56px] items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-2.5 text-foreground no-underline print:border-black print:bg-white print:text-black';
  return preview
    ? <div className={cls} data-testid={testId}>{body}</div>
    : <a href={iceTelHref(phone)} className={cn(cls, 'hover:bg-surface2 focus-visible:outline-solid focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-primary')} data-testid={testId}>{body}</a>;
}

export function IceCardView({ v, P, preview = false }: { v: IcePublicCardDto; P: IcePubText; preview?: boolean }) {
  const diabetes = v.diabetesType ? P.types[v.diabetesType] : null;
  return (
    <section className="flex flex-col overflow-hidden rounded-[22px] border border-border bg-surface print:border-black print:bg-white print:text-black" data-testid="ice-card" lang={v.lang}>
      <header className="flex flex-col gap-1 bg-[#B42A2A] px-5 py-4 text-white print:border-b-2 print:border-black print:bg-white print:text-black">
        <span className="text-[0.75rem] font-bold uppercase tracking-[0.12em] opacity-90">{P.tag}</span>
        {v.name ? <b className="block break-words text-[1.7rem] font-extrabold leading-tight tracking-[-0.02em]" data-testid="ice-name">{v.name}</b> : null}
        {diabetes ? <span className="text-[1rem] font-semibold" data-testid="ice-diabetes">{P.diabetes}: {diabetes}</span> : null}
      </header>
      <div className="flex flex-col gap-4 p-5">
        {!iceHasContent(v) ? <p className="m-0 text-muted print:text-black" data-testid="ice-empty">{P.empty}</p> : null}
        {v.helps ? (
          <div className="grid gap-1 rounded-2xl bg-[#FBEFD9] p-4 text-[#4A2A04] dark:bg-[#3A2E14] dark:text-[#F7CB84] print:border print:border-black print:bg-white print:text-black" data-testid="ice-helps">
            <b className="text-[0.75rem] uppercase tracking-[0.08em]">{P.helps}</b>
            <p className="m-0 whitespace-pre-line break-words text-[1.1rem] leading-snug">{v.helps}</p>
          </div>
        ) : null}
        {v.contacts.length ? (
          <div className="grid gap-2" data-testid="ice-contacts" role="group" aria-label={P.contacts}>
            <b className="text-[0.75rem] uppercase tracking-[0.06em] text-muted print:text-black">{P.contacts}</b>
            {v.contacts.map((c, i) => <CallButton key={`${c.name}${c.phone}${i}`} {...c} preview={preview} testId={`ice-contact-${i}`} />)}
          </div>
        ) : null}
        <dl className="m-0 grid gap-3">
          {v.allergies ? <Row label={P.allergies} testId="ice-allergies">{v.allergies}</Row> : null}
          {v.medications ? <Row label={P.medications} testId="ice-medications">{v.medications}</Row> : null}
          {v.equipment ? <Row label={P.equipment} testId="ice-equipment">{v.equipment}</Row> : null}
          {v.birthDate ? <Row label={P.birth} testId="ice-birth">{iceDay(v.birthDate, v.lang)}</Row> : null}
          {v.notes ? <Row label={P.notes} testId="ice-notes">{v.notes}</Row> : null}
        </dl>
        {v.doctor ? (
          <div className="grid gap-2" data-testid="ice-doctor" role="group" aria-label={P.doctor}>
            <b className="text-[0.75rem] uppercase tracking-[0.06em] text-muted print:text-black">{P.doctor}</b>
            {v.doctor.phone
              ? <CallButton name={v.doctor.name || P.doctor} relation="" phone={v.doctor.phone} preview={preview} testId="ice-doctor-call" />
              : <span className="break-words text-[1rem]">{v.doctor.name}</span>}
          </div>
        ) : null}
        <p className="m-0 text-[0.75rem] text-muted print:text-black" data-testid="ice-updated">{fill(P.updated, { date: iceDay(v.updatedAt.slice(0, 10), v.lang) })}</p>
        <p className="m-0 text-[0.75rem] text-muted print:text-black">{P.foot}</p>
      </div>
    </section>
  );
}
