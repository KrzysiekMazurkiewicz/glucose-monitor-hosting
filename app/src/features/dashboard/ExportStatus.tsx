import { Download, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ExportDto, ProblemDetails } from '@/api/types';
import { ProblemAlert } from '@/components/ProblemAlert';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Live region showing the progress of a data export and, when ready, the download link. */
export function ExportStatus({ exp, busy, error }: { exp: ExportDto | null; busy: boolean; error: ProblemDetails | null }) {
  const { t } = useTranslation();
  return (
    <div role="status" aria-live="polite" data-testid="export-status" className="empty:hidden">
      {error ? <ProblemAlert problem={error} title={t('export_failed')} className="mt-3.5 mb-0!" /> : null}
      {busy && exp?.status !== 'ready' ? (
        <p className="m-0 mt-3.5 flex items-center gap-2 text-muted">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
          {t('export_preparing')}
        </p>
      ) : null}
      {exp?.status === 'ready' && !exp.downloadUrl ? (
        <p className="m-0 mt-3.5 font-semibold" data-testid="export-nolink">{t('export_no_link')}</p>
      ) : null}
      {exp?.status === 'ready' && exp.downloadUrl ? (
        <p className="m-0 mt-3.5 flex flex-wrap items-center gap-3 font-semibold">
          <span>{t('export_ready')}</span>
          <a
            href={exp.downloadUrl}
            download={`nightscout-export-${exp.id}.json`}
            data-testid="export-download"
            className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'no-underline')}
          >
            <Download aria-hidden="true" className="h-4 w-4" />
            {t('export_download')}
          </a>
        </p>
      ) : null}
    </div>
  );
}
