import { useEffect, type ReactNode } from 'react';
import { useLive } from './Live';
import { usePageTitle } from './PageShell';
import { cn } from '@/lib/utils';

/** The page's single <h1>. Sets document.title and announces the page to screen readers on mount. */
export function PageHeading({
  title,
  children,
  className,
  id,
  announceTitle = true,
}: {
  title: string;
  id?: string;
  children?: ReactNode;
  className?: string;
  announceTitle?: boolean;
}) {
  const { announce } = useLive();
  usePageTitle(title);
  useEffect(() => {
    if (announceTitle) announce(title);
  }, [announce, announceTitle, title]);
  return <h1 id={id} className={cn('mb-4 text-[clamp(1.7rem,3.5vw,2.4rem)]', className)}>{title}{children}</h1>;
}
