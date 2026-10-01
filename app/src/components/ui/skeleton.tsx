import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'animate-shimmer rounded-lg bg-[linear-gradient(90deg,var(--surface2)_25%,var(--border)_50%,var(--surface2)_75%)] bg-[length:200%_100%]',
        className,
      )}
      {...props}
    />
  );
}
