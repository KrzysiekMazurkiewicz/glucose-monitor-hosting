import { AlertTriangle, Info, OctagonAlert } from 'lucide-react';
import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/utils';

type Tone = 'info' | 'warn' | 'bad';

const tones: Record<Tone, string> = {
  info: 'border-info bg-info-bg text-foreground [&_svg.lead]:text-info',
  warn: 'border-warn bg-warn-bg text-foreground [&_svg.lead]:text-warn',
  bad: 'border-bad bg-bad-bg text-foreground [&_svg.lead]:text-bad',
};

interface BannerProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  tone: Tone;
  title?: ReactNode;
  children?: ReactNode;
}

/** `role` is chosen by the caller: alert = assertive (errors), status = polite, note = static. */
export function Banner({ tone, title, children, className, ...props }: BannerProps) {
  const Icon = tone === 'bad' ? OctagonAlert : tone === 'warn' ? AlertTriangle : Info;
  return (
    <div className={cn('mb-5 flex min-w-0 items-start gap-3 rounded-xl border-2 p-4 sm:p-[18px]', tones[tone], className)} {...props}>
      <Icon aria-hidden="true" className="lead mt-0.5 h-5 w-5 shrink-0" />
      <div className="min-w-0 flex-1">
        {title ? <p className="mb-1 font-bold">{title}</p> : null}
        <div className="[&>p:last-child]:mb-0">{children}</div>
      </div>
    </div>
  );
}
