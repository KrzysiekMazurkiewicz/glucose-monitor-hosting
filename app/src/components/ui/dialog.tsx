import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const Dialog = DialogPrimitive.Root;
export const DialogClose = DialogPrimitive.Close;

/** Radix Dialog: focus trap, Esc to close, focus returns to the trigger, aria-modal. */
export function DialogContent({
  title,
  description,
  children,
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<typeof DialogPrimitive.Content>, 'title'> & { title: ReactNode; description?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-[80] bg-[rgba(6,16,18,0.6)]" />
      <DialogPrimitive.Content
        className={cn(
          'fixed left-1/2 top-1/2 z-[81] grid max-h-[calc(100dvh-32px)] w-[calc(100%-32px)] max-w-[520px] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-[18px] bg-surface p-5 text-foreground shadow-[0_20px_60px_rgba(0,0,0,0.35)] sm:p-6',
          className,
        )}
        {...(description ? {} : { 'aria-describedby': undefined })}
        {...props}
      >
        <DialogPrimitive.Title className="pr-10 text-[1.35rem] font-bold">{title}</DialogPrimitive.Title>
        {description ? <DialogPrimitive.Description className="text-muted">{description}</DialogPrimitive.Description> : null}
        {children}
        <DialogPrimitive.Close
          aria-label={t('dlg_close')}
          className="absolute right-3 top-3 grid h-11 w-11 place-items-center rounded-[10px] text-foreground hover:bg-surface2"
        >
          <X aria-hidden="true" className="h-5 w-5" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
