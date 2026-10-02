import { useTranslation } from 'react-i18next';
import type { ProblemDetails } from '@/api/types';
import { problemMessage } from '@/lib/i18nHelpers';
import { Banner } from './Banner';
import { Button } from './ui/button';

/**
 * Renders an RFC 7807 Problem Details error. role="alert" = announced immediately (aria-live assertive).
 * The message is translated from `problem.code`; the server `detail` is never shown raw to customers.
 */
export function ProblemAlert({
  problem,
  onRetry,
  title,
  className,
}: {
  problem: ProblemDetails;
  onRetry?: (() => void) | undefined;
  title?: string | undefined;
  className?: string | undefined;
}) {
  const { t, i18n } = useTranslation();
  return (
    <Banner tone="bad" role="alert" title={title ?? t('err_h')} className={className} data-testid="problem-alert" data-problem-code={problem.code}>
      <p>{problemMessage(t, problem, { lang: i18n.language })}</p>
      <p className="text-[0.85rem] text-muted">
        {t('problem_ref', { code: problem.code ?? problem.status })}
        {problem.requestId ? (
          <>
            {' · '}
            <span data-testid="problem-request-id" className="font-mono">{t('problem_request_ref', { id: problem.requestId })}</span>
          </>
        ) : null}
      </p>
      {onRetry ? (
        <div className="mt-2">
          <Button size="sm" variant="secondary" onClick={onRetry}>
            {t('retry')}
          </Button>
        </div>
      ) : null}
    </Banner>
  );
}
