import { Droplet } from 'lucide-react';
import { config } from '@/config';

export function LogoMark() {
  return (
    <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[10px] bg-primary text-primary-foreground shadow-[0_4px_12px_-4px_var(--primary)]">
      <Droplet aria-hidden="true" className="h-5 w-5 fill-current" />
    </span>
  );
}

export function LogoText() {
  return <span className="whitespace-nowrap text-[1.15rem] font-extrabold tracking-tighter sm:text-[1.25rem]">{config.brand}</span>;
}
