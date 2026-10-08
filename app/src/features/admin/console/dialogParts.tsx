import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Skeleton } from '@/components/ui/skeleton';

/* small parts of the confirmation dialogs of the admin console (delete account, suspend / resume, approve a webhook) */

/** the reason an admin gives for an action is kept in the audit log: required after trimming, and the same bounds as the backend (3–500 characters) */
export const REASON_MIN = 3;
export const REASON_MAX = 500;
export const reasonOk = (v: string): boolean => v.trim().length >= REASON_MIN;

/**
 * A dialog opened from code (there is no Radix trigger) does not give the focus back by itself: `remember` the button that opened it,
 * `restore` it when the dialog closes (the button may have been re-rendered meanwhile, so it is looked at after the close).
 */
export function useFocusReturn() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    remember: (el: HTMLElement) => { opener.current = el; },
    restore: () => {
      const el = opener.current;
      opener.current = null;
      window.setTimeout(() => el?.isConnected && el.focus(), 0);
    },
  };
}

/** what a dialog shows while the server is still counting the effects of the action (the buttons that act stay off until it is done) */
export function DialogLoading({ testId, className = 'h-40' }: { testId: string; className?: string }) {
  const { t } = useTranslation();
  return (
    <div role="status" aria-busy="true" data-testid={testId}>
      <span className="sr-only">{t('loading_h')}</span>
      <Skeleton className={`w-full ${className}`} />
    </div>
  );
}

export function ReasonField({ id, label, hint, placeholder, value, onChange, disabled, testId }: {
  id: string;
  label: string;
  hint: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  testId: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[0.8rem] font-semibold">{label}</label>
      <textarea
        id={id}
        rows={3}
        maxLength={REASON_MAX}
        required
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={`${id}-hint`}
        data-testid={testId}
        className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-[0.875rem]"
      />
      <span id={`${id}-hint`} className="text-[0.75rem] text-muted">{hint}</span>
    </div>
  );
}
