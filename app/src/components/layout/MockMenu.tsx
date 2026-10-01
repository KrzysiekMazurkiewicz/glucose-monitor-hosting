import { FlaskConical } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMockControl } from '@/api/context';
import { tl } from '@/lib/i18nHelpers';

const ITEMS: { scenario: string; to: string; apply?: string }[] = [
  { scenario: 'active', to: '/dashboard' },
  { scenario: 'trial', to: '/dashboard' },
  { scenario: 'canceled', to: '/dashboard' },
  { scenario: 'pastdue', to: '/dashboard' },
  { scenario: 'suspended', to: '/dashboard' },
  { scenario: 'suspended-admin', to: '/dashboard' },
  { scenario: 'confirming', to: '/payment/return?ctx=renewal' },
  { scenario: 'confirm-hold', to: '/payment/return?ctx=renewal', apply: 'confirming,confirm-hold' },
  { scenario: 'empty', to: '/dashboard' },
  { scenario: 'admin', to: '/admin' },
  { scenario: 'full', to: '/' },
  { scenario: 'offline', to: '/dashboard' },
  { scenario: 'paypal', to: '/order/1' },
  { scenario: 'blik-recurring', to: '/order/1' },
  { scenario: 'provision-hold', to: '/order/1' },
  { scenario: 'provision-fail', to: '/order/1' },
  { scenario: 'slow', to: '/dashboard' },
  { scenario: 'reset', to: '/' },
];

/** Dev/demo helper (mock mode only): jump into every state of the product. */
export function MockMenu() {
  const { t } = useTranslation();
  const control = useMockControl();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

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
    <div ref={root} className="fixed bottom-3.5 left-3.5 z-[60]" data-testid="mock-menu">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="mock-menu-list"
        onClick={() => setOpen((v) => !v)}
        className="glass inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-full border-2 border-primary px-3 text-[0.95rem] font-bold text-primary shadow-card sm:px-4"
      >
        <FlaskConical aria-hidden="true" className="h-4 w-4" />
        {/* demo-only control: icon-only on phones so it does not cover the page content */}
        <span className="max-sm:sr-only">{t('mock_menu')}</span>
      </button>
      {open ? (
        <ul
          id="mock-menu-list"
          className="absolute bottom-[52px] left-0 grid max-h-[70vh] w-[270px] max-w-[calc(100vw-28px)] gap-0.5 overflow-auto rounded-[14px] border border-border bg-surface p-2.5 shadow-card"
        >
          {ITEMS.map((i) => (
            <li key={i.scenario}>
              <button
                type="button"
                className="w-full rounded-lg px-2.5 py-2.5 text-left text-[0.95rem] text-foreground hover:bg-surface2"
                onClick={() => {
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
