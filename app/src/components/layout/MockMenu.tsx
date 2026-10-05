import { ArrowLeftRight, FlaskConical } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMockControl } from '@/api/context';
import { clearCachedPlans } from '@/features/pricing/plansCache';
import { tl } from '@/lib/i18nHelpers';
import { readJson, session, writeJson } from '@/lib/storage';
import { cn } from '@/lib/utils';

const ITEMS: { scenario: string; to: string; apply?: string }[] = [
  { scenario: 'active', to: '/dashboard' },
  { scenario: 'trial', to: '/dashboard' },
  { scenario: 'granted', to: '/dashboard' },
  { scenario: 'source-error', to: '/dashboard/sources' },
  { scenario: 'meals', to: '/dashboard/meals' },
  { scenario: 'gear', to: '/dashboard/gear' },
  { scenario: 'alerts', to: '/dashboard/alerts' },
  { scenario: 'school', to: '/dashboard/school' },
  { scenario: 'ice', to: '/dashboard/ice' },
  { scenario: 'shifts', to: '/dashboard/shifts' },
  { scenario: 'share', to: '/dashboard/share' },
  { scenario: 'canceled', to: '/dashboard' },
  { scenario: 'pastdue', to: '/dashboard' },
  { scenario: 'suspended', to: '/dashboard' },
  { scenario: 'suspended-admin', to: '/dashboard' },
  { scenario: 'suspended-soon', to: '/dashboard' },
  { scenario: 'scheduled-deletion', to: '/dashboard' },
  { scenario: 'confirming', to: '/payment/return?ctx=renewal' },
  { scenario: 'confirm-hold', to: '/payment/return?ctx=renewal', apply: 'confirming,confirm-hold' },
  { scenario: 'empty', to: '/dashboard' },
  { scenario: 'admin', to: '/admin' },
  { scenario: 'full', to: '/' },
  { scenario: 'offline', to: '/dashboard' },
  { scenario: 'paypal', to: '/order/1' },
  { scenario: 'no-methods', to: '/order/1' },
  { scenario: 'session-expired', to: '/dashboard', apply: 'active,session-expired' },
  { scenario: 'csrf-stale', to: '/dashboard', apply: 'active,csrf-stale' },
  { scenario: 'csrf-broken', to: '/dashboard', apply: 'active,csrf-broken' },
  { scenario: 'blik-recurring', to: '/order/1' },
  { scenario: 'provision-hold', to: '/order/1' },
  { scenario: 'provision-fail', to: '/order/1' },
  { scenario: 'slow', to: '/dashboard' },
  { scenario: 'reset', to: '/' },
];

const SIDE_KEY = 'gh-mock-menu-side';
type Side = 'left' | 'right';

/**
 * Dev/demo helper (mock mode only – `useMockControl()` is undefined against the real API, so nothing is rendered there): jump into every state of the product.
 * It must not cover content: collapsed it is ONE 44 × 44 px icon button in the corner (accessible name "Demo scenarios"), the page footer reserves room for it,
 * and "Move to the other side" (remembered for the tab) uncovers whatever sits underneath.
 */
export function MockMenu() {
  const { t } = useTranslation();
  const control = useMockControl();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState<Side>(() => (readJson<Side>(session(), SIDE_KEY) === 'right' ? 'right' : 'left'));
  const flip = () => {
    const next: Side = side === 'left' ? 'right' : 'left';
    setSide(next);
    writeJson(session(), SIDE_KEY, next);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!control) return null;

  return (
    <div ref={root} className={cn('fixed bottom-2 z-60', side === 'left' ? 'left-2' : 'right-2')} data-testid="mock-menu" data-side={side}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls="mock-menu-list"
        aria-label={t('mock_menu')}
        title={t('mock_menu')}
        data-testid="mock-menu-toggle"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-11 w-11 items-center justify-center rounded-full border-2 border-primary bg-surface text-primary shadow-card focus-visible:outline-solid focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <FlaskConical aria-hidden="true" className="h-5 w-5" />
      </button>
      {open ? (
        <ul
          id="mock-menu-list"
          className={cn(
            'absolute bottom-[52px] grid max-h-[70vh] w-[270px] max-w-[calc(100vw-28px)] gap-0.5 overflow-auto rounded-lg border border-border bg-surface p-2.5 shadow-card',
            side === 'left' ? 'left-0' : 'right-0',
          )}
        >
          <li>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2.5 text-left text-[0.95rem] font-semibold text-foreground hover:bg-surface2"
              onClick={flip}
              data-testid="mock-menu-flip"
            >
              <ArrowLeftRight aria-hidden="true" className="h-4 w-4" />
              {side === 'left' ? t('mock_menu_right') : t('mock_menu_left')}
            </button>
          </li>
          {ITEMS.map((i) => (
            <li key={i.scenario}>
              <button
                type="button"
                className="w-full rounded-lg px-2.5 py-2.5 text-left text-[0.95rem] text-foreground hover:bg-surface2"
                onClick={() => {
                  // the scenario resets the mock database, the plan catalogue included: a catalogue cached before it (5 minutes, also in localStorage) must not outlive it
                  clearCachedPlans();
                  control.apply(new URLSearchParams({ mock: i.apply ?? i.scenario }));
                  setOpen(false);
                  // full reload: every data hook refetches from the freshly seeded mock database
                  window.location.assign(i.to);
                }}
              >
                {tl(t, `mk_${i.scenario.replace(/-/g, '_')}`)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
