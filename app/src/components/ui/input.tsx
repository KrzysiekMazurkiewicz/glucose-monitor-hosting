import { forwardRef, type InputHTMLAttributes, type SelectHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

const base =
  'min-h-[48px] w-full min-w-0 rounded-[10px] border-2 border-input-border bg-surface px-3.5 py-2.5 text-foreground placeholder:text-muted focus:border-primary focus:outline focus:outline-[3px] focus:outline-offset-1 focus:outline-primary aria-[invalid=true]:border-bad disabled:opacity-60';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...props }, ref) => (
  <input ref={ref} className={cn(base, className)} {...props} />
));
Input.displayName = 'Input';

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...props }, ref) => (
  <select ref={ref} className={cn(base, 'pr-8', className)} {...props} />
));
Select.displayName = 'Select';
