import { Menu } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';

/**
 * Side menu of the customer account (layout of the "Moje konto v4" mock-up). Only the screens that exist link
 * somewhere; the planned ones stay visible, greyed out with a "soon" badge, and are not focusable.
 */
type Item = { k: string; to?: string; plus?: boolean };
const GROUPS: { g: string; items: Item[] }[] = [
  { g: 'monitoring', items: [{ k: 'start', to: '/dashboard' }, { k: 'today' }, { k: 'journal' }, { k: 'reports', plus: true }, { k: 'meals', plus: true }] },
  { g: 'care', items: [{ k: 'alerts' }, { k: 'shifts', plus: true }, { k: 'share' }, { k: 'school' }, { k: 'ice' }] },
  { g: 'health', items: [{ k: 'meds' }, { k: 'modes' }] },
  { g: 'config', items: [{ k: 'people', to: '/dashboard#osoby' }, { k: 'sources' }, { k: 'gear' }, { k: 'integrations' }] },
  { g: 'account', items: [{ k: 'billing', to: '/dashboard#plan' }] },
];

function NavList({ current }: { current: string }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-5">
      {GROUPS.map(({ g, items }) => (
        <div key={g}>
          {/* a group label, not a heading: the page's first heading stays its own <h1> */}
          <div aria-hidden="true" className="mb-1.5 px-3 text-[0.72rem] font-bold uppercase tracking-[0.1em] text-muted">{tl(t, `an_g_${g}`)}</div>
          <ul aria-label={tl(t, `an_g_${g}`)} className="m-0 grid list-none gap-0.5 p-0">
            {items.map((it) => {
              const label = tl(t, `an_${it.k}`);
              const row = 'flex min-h-[40px] items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-[0.95rem]';
              if (!it.to) {
                return (
                  <li key={it.k} className={cn(row, 'cursor-default text-muted')} data-soon={it.k}>
                    <span>{label}</span>
                    <span className="shrink-0 rounded-full border border-border px-2 py-px text-[0.65rem] font-bold uppercase tracking-[0.04em]">{t('l2_soon_badge')}</span>
                  </li>
                );
              }
              const active = current === it.k;
              return (
                <li key={it.k}>
                  <Link
                    to={it.to}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      // same page: react-router does not scroll to a #hash on its own
                      const id = it.to!.split('#')[1];
                      if (id) document.getElementById(id)?.scrollIntoView({ block: 'start' });
                      else window.scrollTo(0, 0);
                    }}
                    className={cn(row, 'font-semibold text-foreground no-underline hover:bg-surface2 hover:text-foreground', active && 'bg-surface shadow-card')}
                  >
                    <span>{label}</span>
                    {it.plus ? <span className="rounded-full bg-primary-soft px-2 py-px text-[0.65rem] font-bold text-primary">PLUS</span> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function AccountNav({ current = 'start' }: { current?: string }) {
  const { t } = useTranslation();
  return (
    <>
      <details className="mb-5 rounded-xl border border-border bg-surface lg:hidden" data-testid="account-nav-mobile">
        <summary className="flex min-h-[48px] cursor-pointer list-none items-center gap-2 px-4 font-semibold [&::-webkit-details-marker]:hidden">
          <Menu aria-hidden="true" className="h-5 w-5" />
          {t('an_menu')}
        </summary>
        <nav aria-label={t('an_menu')} className="border-t border-border p-2">
          <NavList current={current} />
        </nav>
      </details>
      <nav aria-label={t('an_menu')} className="hidden lg:block" data-testid="account-nav">
        <NavList current={current} />
      </nav>
    </>
  );
}
