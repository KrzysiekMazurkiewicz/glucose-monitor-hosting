import { useApi } from '@/api/context';
import type { AdminAttentionDto, AdminWebhookPageDto, AdminWebhookQueueStatus } from '@/api/types';
import { useAsync, type Async } from '@/lib/async';

/*
 * The data behind "needs attention" that is not the client or instance list (PR-19, AUD-020, AUD-061, AUD-175): the billing events that wait for a human, read
 * BY STATUS (so a case older than the latest 50 events never falls out of view), and the counts the server makes from its own list of sources. It is loaded once
 * by the console and read by the overview list, the counter in the top bar and the Payments screen; an action on a case reloads it.
 */

/** the page of one queue (the rest is one summary row in the list and "Show more" on the Payments screen) */
export const QUEUE_PAGE = 50;

export interface AttentionData {
  /** events in manual_review, newest first: the first page and how many there are in all */
  review: Async<AdminWebhookPageDto>;
  /** events that ended with an error (status failed), the same shape */
  failed: Async<AdminWebhookPageDto>;
  /** open cases per source of the server (GET /v1/admin/attention); a source this console does not know is still counted */
  counts: Async<AdminAttentionDto>;
  reload: () => void;
}

export function useAttentionData(): AttentionData {
  const api = useApi();
  const page = (status: AdminWebhookQueueStatus) => (signal: AbortSignal) => api.listAdminWebhooksByStatus({ status, limit: QUEUE_PAGE }, { signal });
  const review = useAsync(page('manual_review'), [api]);
  const failed = useAsync(page('failed'), [api]);
  const counts = useAsync((signal) => api.getAdminAttention({ signal }), [api]);
  const [reloadReview, reloadFailed, reloadCounts] = [review.reload, failed.reload, counts.reload];
  return { review, failed, counts, reload: () => { reloadReview(); reloadFailed(); reloadCounts(); } };
}
