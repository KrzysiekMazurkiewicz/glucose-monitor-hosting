import type { AppDeviceStatusDto } from '@/api/types';

/*
 * Phones with the GlucareHub app (Powiadomienia › Odbiorcy i kanały; owner's request 10.10.2026): what the panel says about a phone from what the
 * server sees of it (GET /v1/me/devices), and the state of the panel's test push. Time runs on the server's clock (`serverTime`), not the computer's.
 * A fetch alone does not prove a push (without push the phone fetches by its own alarm): the proof is the receipt the phone reports
 * (`lastPushReceivedAt`).
 */

/** the first app that shows the panel's test and reports when a push reached it (X-GH-Phone `push=…`) */
export const RECEIPTS_FROM = '0.2.2';
/** how long the panel waits for each step of a test: the server sends within ~15 s, the phone answers within seconds */
export const PHONE_TEST_WAIT_MS = 60_000;
/** with the lock-screen view on the phone fetches at least every 15 min (the server's push heartbeat); longer = off, offline or asleep */
export const PHONE_SILENT_MS = 20 * 60_000;

/** "0.2.10" ≥ "0.2.2"; an unknown version is not */
export function appVersionAtLeast(v: string | null, min: string): boolean {
  if (!v) return false;
  const a = v.split(/[.+-]/).slice(0, 3).map((x) => Number.parseInt(x, 10));
  const b = min.split('.').map((x) => Number.parseInt(x, 10));
  for (let i = 0; i < 3; i++) {
    const x = Number.isFinite(a[i]) ? a[i]! : 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

export type PhoneTest =
  | { kind: 'none' }
  /** asked at `at`; the server has not sent it yet */
  | { kind: 'sending'; at: number }
  /** asked at `at` over a minute ago and still not sent (orchestrator or Firebase down on the server) */
  | { kind: 'notSent'; at: number }
  /** sent at `at`; waiting for the phone's receipt */
  | { kind: 'waiting'; at: number }
  /** the phone reported a push at `at`, after the test went out */
  | { kind: 'delivered'; at: number }
  /** sent at `at`; no receipt within a minute */
  | { kind: 'noAnswer'; at: number }
  /** sent at `at`; this app version neither shows the test nor reports receipts */
  | { kind: 'oldApp'; at: number }
  /** sent at `at`; without the lock-screen view the phone does not fetch after a push, so it cannot confirm (look at the phone) */
  | { kind: 'unconfirmed'; at: number };

const time = (iso: string | null) => (iso ? Date.parse(iso) : Number.NaN);

export function phoneTest(d: AppDeviceStatusDto, now: number): PhoneTest {
  const asked = time(d.test.requestedAt);
  if (Number.isNaN(asked)) return { kind: 'none' };
  const sent = time(d.test.sentAt);
  if (Number.isNaN(sent) || sent < asked) return { kind: now - asked > PHONE_TEST_WAIT_MS ? 'notSent' : 'sending', at: asked };
  // the server counts the receipt back from the fetch in whole seconds, so it is never earlier than the real one
  const got = time(d.lastPushReceivedAt);
  if (!Number.isNaN(got) && got >= sent) return { kind: 'delivered', at: got };
  if (!appVersionAtLeast(d.appVersion, RECEIPTS_FROM)) return { kind: 'oldApp', at: sent };
  if (!d.liveView) return { kind: 'unconfirmed', at: sent };
  return { kind: now - sent > PHONE_TEST_WAIT_MS ? 'noAnswer' : 'waiting', at: sent };
}

/** a test is under way: the panel asks the server again every few seconds */
export const phoneTestRunning = (t: PhoneTest) => t.kind === 'sending' || t.kind === 'waiting';

export type PhoneLink =
  /** lock-screen view on and data fetched at `at`, within the last 20 min */
  | { kind: 'live'; at: number }
  /** lock-screen view on, but no fetch since `at` (null = never) for over 20 min */
  | { kind: 'silent'; at: number | null }
  /** lock-screen view off: the phone talks to the server only from the open app (`at` = the app's last call) */
  | { kind: 'app'; at: number };

export function phoneLink(d: AppDeviceStatusDto, now: number): PhoneLink {
  if (!d.liveView) return { kind: 'app', at: Date.parse(d.lastSeenAt) };
  const fetched = time(d.lastFetchAt);
  if (!Number.isNaN(fetched) && now - fetched <= PHONE_SILENT_MS) return { kind: 'live', at: fetched };
  return { kind: 'silent', at: Number.isNaN(fetched) ? null : fetched };
}
