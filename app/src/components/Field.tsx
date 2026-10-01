import { AlertTriangle } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface FieldControlProps {
  id: string;
  'aria-describedby': string | undefined;
  'aria-invalid': true | undefined;
}

interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** name used by the error summary to focus this control */
  id?: string;
  className?: string;
  children: (p: FieldControlProps) => ReactNode;
}

/** Label + control + hint + error, wired with aria-describedby / aria-invalid. */
export function Field({ label, hint, error, id, className, children }: FieldProps) {
  const auto = useId();
  const fid = id ?? auto;
  const hintId = `${fid}-hint`;
  const errId = `${fid}-err`;
  const describedBy = [hint ? hintId : null, error ? errId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('grid min-w-0 gap-1.5', className)}>
      <label htmlFor={fid} className="font-bold">
        {label}
      </label>
      {children({ id: fid, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined })}
      {hint ? (
        <span id={hintId} className="text-[0.92rem] text-muted">
          {hint}
        </span>
      ) : null}
      {error ? <FieldError id={errId}>{error}</FieldError> : null}
    </div>
  );
}

export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <div id={id} className="flex items-start gap-1.5 text-[0.93rem] font-semibold text-bad">
      <AlertTriangle aria-hidden="true" className="mt-[3px] h-4 w-4 shrink-0" />
      <span>{children}</span>
    </div>
  );
}
