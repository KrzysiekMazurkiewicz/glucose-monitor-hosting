import { useSearchParams } from 'react-router';
import type { MeDto } from '@/api/types';
import { useScreenPeople } from '@/features/entitlements/screenPeople';
import { useEntitlements } from '@/features/entitlements/useEntitlements';
import { cn } from '@/lib/utils';
import { rowsOf, type Row } from './billingModel';
import { personName } from './model';
import { PersonAvatar, personTone } from './PersonCard';

/**
 * the instance (person) an account screen is about: `?i=<subscriptionId>`, default = the oldest one (the oldest `prefer` accepts, when there is one).
 * `accept` leaves out the people the screen cannot serve (AAPS: those whose region does not offer it); the picker and the default only see the rest.
 * The people whose plan lacks the screen are left out the same way (ScreenGate, AUD-025).
 */
export function usePerson(me: MeDto | null | undefined, accept: (row: Row) => boolean = () => true, prefer?: (row: Row) => boolean) {
  const [params, setParams] = useSearchParams();
  const screenPeople = useScreenPeople();
  const rows = rowsOf(me).filter((r) => r.instance && accept(r) && (!screenPeople || screenPeople(r.sub.id)));
  const picked = rows.find((r) => r.sub.id === params.get('i')) ?? (prefer && rows.find(prefer)) ?? rows[0] ?? null;
  const pick = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('i', id);
    setParams(next, { replace: true });
  };
  return { rows, picked, pick, name: picked?.instance ? personName(picked.instance.subdomain) : '' };
}

/**
 * the person of a screen whose entries every person keeps (Logbook, Medication, the visit questions of Reports – owner's decision 9.10.2026):
 * everybody is listed, the default is the oldest person whose plan has the screen, and `readOnly` = the picked person's plan lacks it (the entries
 * can be read and deleted, not added or changed). While the plans load nothing is read-only yet (`pending`); `access` feeds ReadOnlyNotice.
 */
export function useEntriesPerson(me: MeDto | null | undefined, navKey: string) {
  const ent = useEntitlements(me);
  const has = (r: Row) => ent.personAllows(r.sub.id, navKey);
  const person = usePerson(me, undefined, has);
  return { ...person, pending: ent.pending, readOnly: !ent.pending && !!person.picked && !has(person.picked), access: ent.screen(navKey) };
}

/** switch between the people of the account (shown only when there is more than one) */
export function PersonPicker({ label, rows, picked, pick }: { label: string } & Pick<ReturnType<typeof usePerson>, 'rows' | 'picked' | 'pick'>) {
  if (rows.length < 2) return null;
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-0.5 rounded-[10px] bg-surface2 p-[3px]" data-testid="person-picker">
      {rows.map((r) => {
        const on = r.sub.id === picked?.sub.id;
        return (
          <button
            key={r.sub.id}
            type="button"
            aria-pressed={on}
            onClick={() => pick(r.sub.id)}
            className={cn('inline-flex max-w-48 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[0.8rem] font-semibold', on ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted hover:text-foreground')}
          >
            <PersonAvatar name={personName(r.instance!.subdomain)} tone={personTone(r.instance!.subdomain)} size="sm" />
            <span className="truncate">{personName(r.instance!.subdomain)}</span>
          </button>
        );
      })}
    </div>
  );
}
