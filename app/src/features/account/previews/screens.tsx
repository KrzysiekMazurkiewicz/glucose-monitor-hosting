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

  );
}

/* ------------------------------------------------------------------ screens */

    </div>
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
  integrations: Integrations,
} as const;

export type PreviewScreen = keyof typeof PREVIEW_SCREENS;

export function isPreviewScreen(x: string | undefined): x is PreviewScreen {
  return !!x && Object.prototype.hasOwnProperty.call(PREVIEW_SCREENS, x);
}
