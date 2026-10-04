import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { PreviewText } from './text';

/* Shared bits of the preview screens: static example data, every control disabled. */

function Box({ title, action, className, children }: { title?: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={cn('min-w-0 rounded-xl border border-border bg-surface p-5 sm:p-6', className)}>
      {title || action ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {title ? <h2 className="m-0 text-[1.1rem]">{title}</h2> : <span />}
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

function Off({ children, variant = 'secondary' }: { children: ReactNode; variant?: 'primary' | 'secondary' | 'outlineDanger' }) {
  return <Button size="sm" variant={variant} disabled>{children}</Button>;
}

function Toggle({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={cn('inline-flex h-7 w-12 shrink-0 items-center rounded-full p-1 opacity-70', on ? 'justify-end bg-primary' : 'justify-start bg-border')}>
      <span className="h-5 w-5 rounded-full bg-surface shadow-sm" />
    </span>
  );
}

/* ------------------------------------------------------------------ screens */

function Meds({ t }: { t: PreviewText }) {
  const s = t.meds;
  return (
    <div className="grid gap-5">
      <div><Off variant="primary">{s.add}</Off></div>
      <Box title={s.medsH}>
        <ul className="m-0 grid list-none p-0">
          {s.meds.map(([name, when, rem, done]) => (
            <li key={when} className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-3 last:border-0">
              <span className="flex items-center gap-3">
                <span className={cn('grid h-7 w-7 place-items-center rounded-full', done === '1' ? 'bg-ok text-white' : 'border-2 border-border')}>{done === '1' ? <Check aria-hidden="true" className="h-4 w-4" /> : null}</span>
                <span><b>{name}</b><span className="block text-[0.85rem] text-muted">{when}</span></span>
              </span>
              <span className="flex items-center gap-3 text-[0.85rem] text-muted">{rem}{done === '1' ? null : <Off>{s.mark}</Off>}</span>
            </li>
          ))}
        </ul>
      </Box>
      <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-3">
        {s.tiles.map(([k, v, note]) => <li key={k} className="rounded-xl border border-border bg-surface p-4"><span className="text-[0.85rem] text-muted">{k}</span><b className="block text-[1.6rem]">{v}</b><span className="text-[0.8rem] text-muted">{note}</span></li>)}
      </ul>
    </div>
  );
}

function Modes({ t }: { t: PreviewText }) {
  return (
    <Box>
      <ul className="m-0 grid list-none p-0">
        {t.modes.list.map(([name, desc, on]) => (
          <li key={name} className="flex items-center justify-between gap-4 border-b border-border py-4 last:border-0">
            <span className="min-w-0"><b>{name}</b><span className="block text-[0.9rem] text-muted">{desc}</span></span>
            <Toggle on={on === '1'} />
          </li>
        ))}
      </ul>
    </Box>
  );
}

function Integrations({ t }: { t: PreviewText }) {
  return (
    <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2">
      {t.integrations.list.map(([name, desc, cta]) => (
        <li key={name} className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-5">
          <b>{name}</b><span className="text-[0.9rem] text-muted">{desc}</span><span className="mt-auto pt-1"><Off>{cta}</Off></span>
        </li>
      ))}
    </ul>
  );
}

export const PREVIEW_SCREENS = {
  meds: Meds,
  modes: Modes,
  integrations: Integrations,
} as const;

export type PreviewScreen = keyof typeof PREVIEW_SCREENS;

export function isPreviewScreen(x: string | undefined): x is PreviewScreen {
  return !!x && Object.prototype.hasOwnProperty.call(PREVIEW_SCREENS, x);
}
