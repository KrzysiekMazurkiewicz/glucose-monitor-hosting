import { useEffect, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { config } from '@/config';

export function usePageTitle(title: string | undefined) {
  useEffect(() => {
    document.title = title ? `${title} – ${config.brand}` : `${config.brand} – Nightscout hosting`;
  }, [title]);
}

export function Page({ children, narrow, className }: { children: ReactNode; narrow?: boolean | number; className?: string }) {
  const max = narrow === true ? 760 : typeof narrow === 'number' ? narrow : undefined;
  return (
    <div className={cn('pb-16 pt-8 sm:pb-[72px] sm:pt-9', className)}>
      <div className="wrap" style={max ? { maxWidth: max } : undefined}>
        {children}
      </div>
    </div>
  );
}
