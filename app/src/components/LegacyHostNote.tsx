import { Copy } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Discreet note: the previous Nightscout address still accepts uploads until `until`. */
export function LegacyHostNote({ host, until, lang, className }: { host: string | null | undefined; until: string | null | undefined; lang: string; className?: string }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  if (!host || !until) return null;
  const date = formatDate(until, lang);
  return (
    <div className={cn('mb-0 mt-3 flex flex-wrap items-center gap-2 text-[0.9rem] text-muted', className)} data-testid="legacy-host">
      <span className="min-w-0 break-all">{t('legacy_host', { host, date })}</span>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        aria-live="polite"
        aria-label={done ? t('copied') : t('legacy_copy', { host })}
        data-testid="legacy-copy"
        onClick={() => {
          void navigator.clipboard?.writeText(host).then(() => {
            setDone(true);
            window.setTimeout(() => setDone(false), 1500);
          }, () => undefined);
        }}
      >
        <Copy aria-hidden="true" className="h-4 w-4" />
        {done ? t('copied') : t('copy')}
      </Button>
    </div>
  );
}
