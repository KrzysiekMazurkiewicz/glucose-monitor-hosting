import { Check, Copy, ExternalLink } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ProblemDetails } from '@/api/types';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Qr } from '../live/SourcesPage';
import { firstStepsText } from '../firstStepsText';
import { useOnboarding } from './useOnboarding';

/** how often the list asks whether the invited person pressed Start in the bot */
const POLL_MS = 4_000;

/**
 * "Zaproś drugiego opiekuna": a one-off Telegram invite on the existing recipients mechanism (POST /v1/me/alerts/telegram/link,
 * the same link as in Powiadomienia). Shows the link and its QR code and refreshes the list until a new recipient appears.
 * `before` = how many recipients the account had when the panel was opened.
 */
export function InvitePanel({ before, onClose }: { before: number; onClose: () => void }) {
  const { i18n } = useTranslation();
  const F = firstStepsText(i18n.language).caregiver;
  const api = useApi();
  const ob = useOnboarding();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<ProblemDetails | null>(null);
  const [copied, setCopied] = useState(false);
  const started = useRef(false);

  // one link per opening of the panel (the ref also keeps the development double-effect from creating two)
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    api.createTelegramLink().then((r) => setUrl(r.url), (e: unknown) => setError(toProblem(e)));
  }, [api]);

  const recipients = ob.state?.steps.find((s) => s.key === 'second_caregiver')?.recipients ?? before;
  const joined = recipients > before;
  const { reload } = ob;
  useEffect(() => {
    if (!url || joined) return;
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') reload();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [url, joined, reload]);

  async function copy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { /* no clipboard (http, old browser): the link is on the screen */ }
  }

  return (
    <div className="mx-[22px] mb-[18px] flex flex-col gap-3 rounded-2xl bg-surface2 p-4" data-testid="first-steps-invite">
      <b className="text-[0.9rem]">{F.inviteH}</b>
      {error ? <ProblemAlert problem={error} /> : null}
      {!url && !error ? <p className="m-0 text-[0.85rem] text-muted" role="status">{F.creating}</p> : null}
      {joined ? (
        <p role="status" className="m-0 flex items-center gap-2 text-[0.9rem] font-semibold text-primary" data-testid="first-steps-invite-joined">
          <Check aria-hidden="true" className="h-4 w-4" />
          {F.joined}
        </p>
      ) : url ? (
        <>
          <div className="mx-auto h-36 w-36 overflow-hidden rounded-lg"><Qr text={url} label={F.qrLabel} testId="first-steps-invite-qr" /></div>
          <p className="m-0 text-[0.8rem] text-muted">{F.inviteP}</p>
          <div className="flex flex-wrap gap-2">
            <a href={url} target="_blank" rel="noreferrer" className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[10px] bg-[#229ED9] px-3 text-[0.8rem] font-bold text-white no-underline hover:text-white hover:opacity-90" data-testid="first-steps-invite-open">
              <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
              {F.open}
            </a>
            <button type="button" onClick={() => void copy()} className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[10px] border border-border bg-surface px-3 text-[0.8rem] font-bold" data-testid="first-steps-invite-copy">
              <Copy aria-hidden="true" className="h-3.5 w-3.5" />
              {copied ? F.copied : F.copy}
            </button>
          </div>
        </>
      ) : null}
      <div>
        <Button size="sm" variant="secondary" onClick={onClose} data-testid="first-steps-invite-close">{F.close}</Button>
      </div>
    </div>
  );
}
