import { Copy } from 'lucide-react';
import { useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { Qr } from '../live/SourcesPage';
import { firstStepsText } from '../firstStepsText';
import { clearInstallOffer, installOffer, isIos, subscribeInstallOffer } from './installPrompt';

type Os = 'ios' | 'android';
const TABS: readonly Os[] = ['ios', 'android'];

/** where the QR code leads: the account screens, so a phone that scans it signs in and lands on the Start screen */
export function appAddress(): string {
  return `${window.location.origin}/dashboard`;
}

/**
 * "Dodaj do ekranu początkowego": instructions for iPhone (Safari) and Android (Chrome), a QR code that opens the app on the phone,
 * and, where the browser offers it (Chrome), a button that installs right away. The step ticks itself when the app is opened from
 * the home screen (the standalone mode is reported to the server), so nothing here has to be confirmed.
 */
export function InstallDialog({ open, onOpenChange, push = false }: { open: boolean; onOpenChange: (open: boolean) => void; /** the server offers push: the step is done by turning notifications on, not by the standalone mode */ push?: boolean }) {
  const { i18n } = useTranslation();
  const F = firstStepsText(i18n.language).install;
  const [os, setOs] = useState<Os>(() => (isIos() ? 'ios' : 'android'));
  const [copied, setCopied] = useState(false);
  const offer = useSyncExternalStore(subscribeInstallOffer, installOffer, () => null);
  const baseId = useId();
  const refs = useRef<Record<Os, HTMLButtonElement | null>>({ ios: null, android: null });
  const url = appAddress();

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { /* no clipboard: the address is on the screen */ }
  }
  async function installNow() {
    const e = offer;
    if (!e) return;
    await e.prompt();
    await e.userChoice.catch(() => undefined);
    clearInstallOffer();
  }
  function onKey(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = TABS[(TABS.indexOf(os) + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]!;
    setOs(next);
    refs.current[next]?.focus();
  }
  const steps = os === 'ios' ? F.iosSteps : F.androidSteps;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={F.h} description={F.lead} data-testid="first-steps-install">
        <div className="flex flex-wrap items-center gap-4 rounded-2xl bg-surface2 p-4">
          <div className="h-32 w-32 shrink-0 overflow-hidden rounded-lg"><Qr text={url} label={F.qrLabel} testId="first-steps-install-qr" /></div>
          <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-1.5">
            <b className="text-[0.95rem]">{F.qrH}</b>
            <span className="text-[0.85rem] text-muted">{F.qrP}</span>
            <span className="flex flex-wrap items-center gap-2 text-[0.8rem]">
              <span className="text-muted">{F.address}:</span>
              <code className="break-all font-mono" data-testid="first-steps-install-url">{url}</code>
            </span>
            <button type="button" onClick={() => void copy()} className="inline-flex min-h-[44px] items-center gap-1.5 self-start rounded-[10px] border border-border bg-surface px-3 text-[0.8rem] font-bold">
              <Copy aria-hidden="true" className="h-3.5 w-3.5" />
              {copied ? F.copied : F.copy}
            </button>
          </div>
        </div>

        <div role="tablist" aria-label={F.tabs} className="flex gap-0.5 rounded-[10px] bg-surface2 p-[3px]">
          {TABS.map((k) => (
            <button
              key={k}
              ref={(el) => { refs.current[k] = el; }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${k}`}
              aria-selected={os === k}
              aria-controls={`${baseId}-panel`}
              tabIndex={os === k ? 0 : -1}
              onClick={() => setOs(k)}
              onKeyDown={onKey}
              data-testid={`first-steps-install-tab-${k}`}
              className={cn('min-h-[44px] flex-1 rounded-lg px-3 text-[0.9rem] font-semibold', os === k ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted hover:text-foreground')}
            >
              {k === 'ios' ? F.ios : F.android}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`${baseId}-panel`} aria-labelledby={`${baseId}-tab-${os}`} className="flex flex-col gap-3" data-testid={`first-steps-install-${os}`}>
          <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5 text-[0.9rem]">
            {steps.map((s) => <li key={s}>{s}</li>)}
          </ol>
          {os === 'ios' ? <p className="m-0 text-[0.85rem] text-muted">{F.iosNote}</p> : null}
          {os === 'android' && offer ? (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-3">
              <span className="min-w-0 flex-[1_1_200px] text-[0.85rem]">{F.androidNow}</span>
              <Button size="sm" onClick={() => void installNow()} data-testid="first-steps-install-now">{F.installNow}</Button>
            </div>
          ) : null}
        </div>
        <p className="m-0 text-[0.85rem] text-muted">{push ? F.autoPush : F.auto}</p>
        <div className="flex justify-end">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>{F.close}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
