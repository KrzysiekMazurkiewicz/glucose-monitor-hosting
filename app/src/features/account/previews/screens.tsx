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
  modes: Modes,
  integrations: Integrations,
} as const;

export type PreviewScreen = keyof typeof PREVIEW_SCREENS;

export function isPreviewScreen(x: string | undefined): x is PreviewScreen {
  return !!x && Object.prototype.hasOwnProperty.call(PREVIEW_SCREENS, x);
}
