import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('min-w-0 rounded-lg border border-border bg-surface p-5 shadow-card sm:p-6', className)} {...props} />;
}

export function CardTitle({ className, children, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h3 className={cn('mb-2 flex flex-wrap items-center justify-between gap-2.5 text-[1.2rem] font-bold', className)} {...props}>
      {children}
    </h3>
  );
}
