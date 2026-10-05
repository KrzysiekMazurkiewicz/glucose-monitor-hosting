import type { OnboardingDto, OnboardingInput, OnboardingSkippable, OnboardingStepDto, OnboardingStepKey } from '../types';
import { RULE_DEFS } from './alerts';

/*
 * Pierwsze kroki w atrapie: te same reguły co backend/src/services/onboarding.ts (P3): stan wyliczany z prawdziwych danych atrapy,
 * źródło = odczyt z ostatnich 24 h, alarm = włączony i z odbiorcą na którymś kanale (włączony bez odbiorcy = „prawie gotowe”), drugi opiekun =
 * dwóch odbiorców z dowolnym kanałem (widoczny także bez bota Telegrama, P15), aplikacja = subskrypcja push (bez klucza VAPID: tryb standalone),
 * dyżury = grafik włączony (krok tylko z ekranem Dyżurów w planie i botem Telegrama); ekran źródeł spoza planu ukrywa krok, alarm „brak danych”
 * i drugi opiekun nie zależą od planu; „wszystko gotowe” zapisuje chwilę ukończenia, pigułka znika z menu
 * po potwierdzeniu komunikatu albo najpóźniej 3 dni później.
 */

const DAY = 86_400_000;
/** tyle dni po ukończeniu pigułka znika z menu najpóźniej (lista zostaje dostępna linkiem) */
export const PILL_DAYS_AFTER_DONE = 3;
/** odczyt nie starszy niż tyle = „odczyty płyną” */
export const FRESH_READING_HOURS = 24;
const SKIPPABLE: readonly OnboardingSkippable[] = ['second_caregiver', 'app', 'shifts'];

export interface MockOnboarding {
  dismissedAt: string | null;
  completedAt: string | null;
  doneSeenAt: string | null;
  skipped: OnboardingSkippable[];
  appInstalledAt: string | null;
}

export const emptyOnboarding = (): MockOnboarding => ({ dismissedAt: null, completedAt: null, doneSeenAt: null, skipped: [], appInstalledAt: null });

export interface PersonFacts {
  subscriptionId: string;
  subdomain: string;
  /** the plan has the Źródła danych screen (the no-data alarm and the second caregiver do not depend on the plan) */
  screenSources: boolean;
  /** the plan has the Dyżury screen (the on-call step is shown for such a person) */
  screenShifts: boolean;
  /** the last reading of this person (ISO), null = none yet */
  lastReadingAt: string | null;
  source: { configured: boolean; health: 'ok' | 'stale' | 'waiting' | 'error'; errorCode: string | null };
  noData: { enabled: boolean; telegram: boolean; email: boolean; sms: boolean; push: boolean; threshold: number };
}

/** how many enabled recipients have a working channel of each kind */
export interface Reach { any: number; telegram: number; sms: number; push: number }

export interface Facts {
  persons: PersonFacts[];
  /** enabled recipients of the account with at least one channel (Telegram, SMS, push, e-mail) */
  recipients: number;
  reach: Reach;
  pendingInvite: boolean;
  telegramAvailable: boolean;
  /** the on-call schedule of the account is on */
  shiftsEnabled: boolean;
  /** VAPID public key of the server (null = push unavailable, the app step counts the standalone mode) and the account's push devices */
  pushPublicKey: string | null;
  pushDevices: number;
  /** the channels the server offers (push: both VAPID keys) */
  channels: { telegram: boolean; sms: boolean; push: boolean; email: true };
  now: number;
}

/** alarm „brak danych” dotrze: reguła włączona i jest odbiorca na którymś kanale (e-mail konta zawsze istnieje; Telegram / SMS / push wymagają odbiorcy z tym kanałem) */
export function noDataReaches(n: PersonFacts['noData'], reach: Reach): { ok: boolean; enabled: boolean; email: boolean; telegram: boolean; sms: boolean; push: boolean } {
  const email = n.enabled && n.email;
  const telegram = n.enabled && n.telegram && reach.telegram > 0;
  const sms = n.enabled && n.sms && reach.sms > 0;
  const push = n.enabled && n.push && reach.push > 0;
  return { ok: email || telegram || sms || push, enabled: n.enabled, email, telegram, sms, push };
}

/** „odczyty płyną”: ostatni odczyt nie starszy niż FRESH_READING_HOURS */
export const freshReading = (p: PersonFacts, now: number): boolean => !!p.lastReadingAt && now - Date.parse(p.lastReadingAt) <= FRESH_READING_HOURS * 3_600_000;

const clamp = (v: number) => Math.min(RULE_DEFS.no_data.max, Math.max(RULE_DEFS.no_data.min, v));

/** the state of the list; `completedAt` is what must be stored (the first "all done" is stamped once) */
export function computeOnboarding(st: MockOnboarding, f: Facts): { view: OnboardingDto; completedAt: string | null } {
  const none = f.persons.length === 0;
  const skipped = new Set(st.skipped);
  const steps: OnboardingStepDto[] = [];
  const base = (key: OnboardingStepKey, optional: boolean, state: OnboardingStepDto['state']): OnboardingStepDto => ({
    key, optional, state, almost: false, people: null, next: null, channels: null, thresholdMin: null, recipients: null, pendingInvite: null, installed: null, pushDevices: null,
  });
  const optionalState = (key: OnboardingSkippable, done: boolean): OnboardingStepDto['state'] => (done ? 'done' : skipped.has(key) ? 'skipped' : 'todo');

  steps.push(base('person', false, none ? 'todo' : 'done'));

  const forSources = f.persons.filter((p) => p.screenSources);
  if (none || forSources.length) {
    const missing = forSources.filter((p) => !freshReading(p, f.now));
    const step = base('source', false, !none && !missing.length ? 'done' : 'todo');
    step.people = { done: forSources.length - missing.length, total: forSources.length };
    if (missing[0]) step.next = { subscriptionId: missing[0].subscriptionId, subdomain: missing[0].subdomain, source: { ...missing[0].source, lastReadingAt: missing[0].lastReadingAt } };
    steps.push(step);
  }

  const verdicts = f.persons.map((p) => ({ p, v: noDataReaches(p.noData, f.reach) }));
  const missing = verdicts.filter((x) => !x.v.ok);
  const step = base('no_data_alarm', false, !none && !missing.length ? 'done' : 'todo');
  step.people = { done: verdicts.length - missing.length, total: verdicts.length };
  step.channels = { email: verdicts.some((x) => x.v.email), telegram: verdicts.some((x) => x.v.telegram), sms: verdicts.some((x) => x.v.sms), push: verdicts.some((x) => x.v.push) };
  step.thresholdMin = clamp((missing[0] ?? verdicts[0])?.p.noData.threshold ?? RULE_DEFS.no_data.threshold);
  step.almost = missing.length > 0 && missing.every((x) => x.v.enabled);
  if (missing[0]) step.next = { subscriptionId: missing[0].p.subscriptionId, subdomain: missing[0].p.subdomain, source: null };
  steps.push(step);

  {
    // always: a second caregiver can be added by SMS or e-mail also without a Telegram bot (P15)
    const step = base('second_caregiver', true, optionalState('second_caregiver', f.recipients >= 2));
    step.recipients = f.recipients;
    step.pendingInvite = f.telegramAvailable && f.pendingInvite;
    steps.push(step);
  }

  const installed = !!st.appInstalledAt;
  const push = f.pushPublicKey !== null;
  const app = base('app', true, optionalState('app', push ? f.pushDevices > 0 : installed));
  app.installed = installed;
  app.pushDevices = push ? f.pushDevices : null;
  steps.push(app);

  if (f.persons.some((p) => p.screenShifts)) { // no Telegram bot needed: an on-call schedule is made of recipients of any channel (P15)
    const step = base('shifts', true, optionalState('shifts', f.shiftsEnabled));
    step.recipients = f.recipients;
    steps.push(step);
  }

  const done = steps.filter((s) => s.state === 'done').length;
  const allDone = steps.every((s) => s.state === 'done' || (s.optional && s.state === 'skipped'));
  const completedAt = st.completedAt ?? (allDone ? new Date(f.now).toISOString() : null);
  // after "all done" the list leaves the menu: once the message is confirmed, or 3 days later at the latest; it does not come back on its own
  // the confirmation counts only when it came after the completion (the server ignores one sent earlier, QA F8)
  const seenAfterDone = !!completedAt && !!st.doneSeenAt && Date.parse(st.doneSeenAt) >= Date.parse(completedAt);
  const doneSeenAt = seenAfterDone ? st.doneSeenAt : null;
  const expired = !!completedAt && (seenAfterDone || f.now >= Date.parse(completedAt) + PILL_DAYS_AFTER_DONE * DAY);
  return {
    completedAt,
    view: {
      visible: !st.dismissedAt && !expired,
      dismissedAt: st.dismissedAt,
      completedAt,
      doneSeenAt,
      allDone,
      done,
      total: steps.length,
      telegramAvailable: f.telegramAvailable,
      pushPublicKey: f.pushPublicKey,
      channels: f.channels,
      steps,
    },
  };
}

/** PUT /v1/me/onboarding: returns an error message for a body the backend would reject with 422, otherwise applies it */
export function applyOnboardingInput(st: MockOnboarding, b: OnboardingInput, nowIso: string): string | null {
  const keys = Object.keys(b);
  const known = ['dismissed', 'skip', 'appInstalled', 'doneSeen'];
  if (!keys.length) return 'Nothing to change';
  if (keys.some((k) => !known.includes(k))) return 'Unknown field';
  if (b.skip && !SKIPPABLE.includes(b.skip.step)) return 'This step cannot be skipped';
  if (b.appInstalled !== undefined && b.appInstalled !== true) return 'appInstalled must be true';
  if (b.doneSeen !== undefined && b.doneSeen !== true) return 'doneSeen must be true';
  if (b.skip) st.skipped = b.skip.skipped ? [...new Set([...st.skipped, b.skip.step])] : st.skipped.filter((s) => s !== b.skip!.step);
  if (b.dismissed === true) st.dismissedAt ??= nowIso;
  if (b.dismissed === false) {
    st.dismissedAt = null;
    st.completedAt = null; // the 3 days count from scratch
  }
  // "all done" seen: recorded only once the list was completed (before that there is nothing to confirm)
  if (b.doneSeen) { if (st.completedAt && (!st.doneSeenAt || Date.parse(st.doneSeenAt) < Date.parse(st.completedAt))) st.doneSeenAt = nowIso; }
  else if (b.dismissed === false) st.doneSeenAt = null;
  if (b.appInstalled) st.appInstalledAt ??= nowIso;
  return null;
}
