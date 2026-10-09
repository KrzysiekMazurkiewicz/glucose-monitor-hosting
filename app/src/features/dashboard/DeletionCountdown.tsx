import { Hourglass } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Iso } from '@/api/types';
import { config } from '@/config';
import i18n from '@/i18n';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';

const DAY_MS = 86_400_000;

/** whole days left until `deletionAt` (rounded UP: "3 days" until the last 24 h are over); 0 = the deadline has passed */
export function daysUntil(deletionAt: Iso, now: number = Date.now()): number {
  const ms = new Date(deletionAt).getTime() - now;
  return ms <= 0 ? 0 : Math.ceil(ms / DAY_MS);
}

/**
 * "3 days" / "3 dni" / "3 Tage": plural category from Intl.PluralRules (i18next `_one/_few/_many/_other`), words from our
 * messages. Not Intl.NumberFormat unit "day": newer CLDR data spells the Polish unit "doby", so the text depended on the browser.
 */
export function formatDays(n: number, lang: string): string {
  return i18n.getFixedT(lang)('days_count', { count: n });
}

/** share of the retention window that has passed (0–1), for the decorative bar */
function elapsedShare(suspendedAt: Iso | null, deletionAt: Iso, now: number): number {
  if (!suspendedAt) return 0;
  const a = new Date(suspendedAt).getTime();
  const b = new Date(deletionAt).getTime();
  return b > a ? Math.min(1, Math.max(0, (now - a) / (b - a))) : 1;
}

/**
 * Countdown for a suspended account: how many days are left until the data is deleted (GET /v1/me → `dataDeletionAt`, in `scheduled_deletion`
 * the same moment is `subscription.dataRetainedUntil`). A separate polite region – the assertive `suspended-banner` stays as it is.
 * The state is spelled out in words (colour + icon only reinforce it, WCAG 1.4.1); the deadline is a machine-readable <time>.
 */
export function DeletionCountdown({
  suspendedAt,
  deletionAt,
  scheduled,
  byAdmin,
  now: nowProp,
}: {
  suspendedAt: Iso | null;
  deletionAt: Iso;
  /** `deletionScheduled`: the deletion is already queued */
  scheduled: boolean;
  byAdmin: boolean;
  /** injectable clock (tests); default = the moment the card is first shown */
  now?: number;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const headingId = useId();
  const [clock] = useState(() => Date.now());
  const now = nowProp ?? clock;
  const days = daysUntil(deletionAt, now);
  const overdue = days === 0;
  const urgent = scheduled || days <= 7;
  const date = formatDate(deletionAt, lang);
  // the one address that serves "a full copy on request" (privacy mailbox); the CSV files need no request
  const email = config.contactEmails.privacy;
  const share = elapsedShare(suspendedAt, deletionAt, now);
  const body = overdue
    ? t('del_cd_p_overdue', { d: date })
    : scheduled
      ? t('del_cd_p_sched', { d: date, email })
      : byAdmin
        ? t('del_cd_p_admin', { d: date, email })
        : t('del_cd_p', { d: date, email });
  return (
    <section
      aria-labelledby={headingId}
      data-testid="deletion-countdown"
      data-days={days}
      data-state={overdue ? 'overdue' : urgent ? 'urgent' : 'running'}
      className={cn(
        'mb-5 rounded-xl border-2 p-4 sm:p-[18px]',
        urgent ? 'border-bad bg-bad-bg' : 'border-warn bg-warn-bg',
      )}
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Hourglass aria-hidden="true" className={cn('h-6 w-6 shrink-0', urgent ? 'text-bad' : 'text-warn')} />
        <div className="min-w-0 flex-1 basis-60">
          <h2 id={headingId} className="mb-1 text-[1.05rem] font-bold">
            {t('del_cd_h')}
          </h2>
          <p className="m-0" data-testid="deletion-countdown-text">
            {body}
          </p>
          {urgent && !overdue ? (
            <p className="mb-0 mt-1 font-semibold" data-testid="deletion-countdown-urgent">
              {t('del_cd_urgent')}
            </p>
          ) : null}
        </div>
        <dl className="m-0 min-w-36 text-center sm:text-right">
          <dt className="text-[0.85rem] font-semibold text-muted">{t('del_cd_left')}</dt>
          <dd className="m-0 text-[1.6rem] font-extrabold leading-tight tabular-nums" data-testid="deletion-days">
            {overdue ? t('del_cd_overdue') : formatDays(days, lang)}
          </dd>
          <dd className="m-0 text-[0.85rem] text-muted">
            <time dateTime={new Date(deletionAt).toISOString()} data-testid="deletion-date">
              {date}
            </time>
          </dd>
        </dl>
      </div>
      <div aria-hidden="true" className="mt-3 h-2 overflow-hidden rounded-full border border-border bg-surface" data-testid="deletion-bar">
        <div className={cn('h-full rounded-full', urgent ? 'bg-bad' : 'bg-warn')} style={{ width: `${Math.round(share * 100)}%` }} />
      </div>
      {suspendedAt ? (
        <p className="mb-0 mt-2 text-[0.85rem] text-muted" data-testid="deletion-since">
          {t('del_cd_since', { d: formatDate(suspendedAt, lang) })}
        </p>
      ) : null}
    </section>
  );
}
