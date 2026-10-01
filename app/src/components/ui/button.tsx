import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-xl border-2 border-transparent text-center font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:opacity-60 active:translate-y-px [overflow-wrap:break-word] [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-foreground hover:bg-primary-hover hover:text-primary-foreground',
        secondary: 'border-input-border bg-surface text-foreground hover:bg-surface2 hover:text-foreground',
        ghost: 'bg-transparent text-primary hover:bg-surface2',
        danger: 'bg-bad text-white hover:brightness-90 hover:text-white dark:text-[#3a0a12]',
        outlineDanger: 'border-bad bg-transparent text-bad hover:bg-bad-bg hover:text-bad',
        paypal: 'border-[#ffc439] bg-[#ffc439] text-[#111] hover:bg-[#f2b72d] hover:text-[#111]',
      },
      size: {
        sm: 'min-h-[44px] px-3.5 py-1.5 text-[0.93rem]',
        md: 'min-h-[48px] px-5 py-2 text-base',
        lg: 'min-h-[56px] px-7 py-2.5 text-[1.1rem]',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, type, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        ref={ref}
        className={cn(buttonVariants({ variant, size }), className)}
        {...(asChild ? {} : { type: type ?? 'button' })}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';
