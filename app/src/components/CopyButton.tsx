import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * Copies `text` to the clipboard. `label` names what is copied (the accessible name of the button). The confirmation is announced politely;
 * when the browser has no clipboard (plain http, old browser) the failure is shown in words, because the value stays visible to copy by hand.
 */
export function CopyButton({ text, label, testId, className }: { text: string; label: string; testId?: string; className?: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  async function copy() {
    try {
      if (typeof navigator.clipboard?.writeText !== 'function') throw new Error('clipboard');
      await navigator.clipboard.writeText(text);
      setState('done');
    } catch {
      setState('failed');
    }
    window.setTimeout(() => setState('idle'), 2500);
  }
  return (
    <>
      <Button type="button" size="sm" variant="secondary" className={className} aria-label={state === 'done' ? t('addr_copied') : label} data-testid={testId} onClick={() => void copy()}>
        {state === 'done' ? <Check aria-hidden="true" className="h-4 w-4" /> : <Copy aria-hidden="true" className="h-4 w-4" />}
        {state === 'done' ? t('copied') : t('copy')}
      </Button>
      <span role="status" className={cn(state === 'failed' ? 'basis-full text-[0.8rem] font-normal text-muted' : 'sr-only')}>
        {state === 'done' ? t('addr_copied') : state === 'failed' ? t('addr_copy_failed') : ''}
      </span>
    </>
  );
}
