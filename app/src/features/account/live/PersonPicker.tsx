import { useSearchParams } from 'react-router';
import type { MeDto } from '@/api/types';
import { useScreenPeople } from '@/features/entitlements/screenPeople';
import { cn } from '@/lib/utils';
import { rowsOf, type Row } from './billingModel';
import { personName } from './model';
import { PersonAvatar, personTone } from './PersonCard';

/**
 * the instance (person) an account screen is about: `?i=<subscriptionId>`, default = the oldest one.
 * `accept` leaves out the people the screen cannot serve (AAPS: those whose region does not offer it); the picker and the default only see the rest.
 * The people whose plan lacks the screen are left out the same way (ScreenGate, AUD-025).
 */
export function usePerson(me: MeDto | null | undefined, accept: (row: Row) => boolean = () => true) {
  const [params, setParams] = useSearchParams();
  const screenPeople = useScreenPeople();
  const rows = rowsOf(me).filter((r) => r.instance && accept(r) && (!screenPeople || screenPeople(r.sub.id)));
  const picked = rows.find((r) => r.sub.id === params.get('i')) ?? rows[0] ?? null;
  const pick = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('i', id);
    setParams(next, { replace: true });
  };
  return { rows, picked, pick, name: picked?.instance ? personName(picked.instance.subdomain) : '' };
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
