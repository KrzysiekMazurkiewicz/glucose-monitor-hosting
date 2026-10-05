import type { OnboardingDto, OnboardingInput, OnboardingSkippable, OnboardingStepDto, OnboardingStepKey } from '../types';
import { RULE_DEFS } from './alerts';

/*
 * Pierwsze kroki w atrapie: te same reguły co backend/src/services/onboarding.ts (stan wyliczany z prawdziwych danych atrapy,
 * ekran źródeł spoza planu ukrywa krok, a alarm „brak danych” i drugi opiekun nie zależą od planu, „wszystko gotowe” zapisuje chwilę ukończenia,
 * pigułka znika 3 dni później).
 */

const DAY = 86_400_000;
/** tyle dni po ukończeniu pigułka znika z menu (lista zostaje dostępna linkiem) */
export const PILL_DAYS_AFTER_DONE = 3;
const SKIPPABLE: readonly OnboardingSkippable[] = ['second_caregiver', 'app'];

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
  /** at least one reading arrived */
  hasReading: boolean;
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
  /** the owner's devices with push on */
  pushDevices: number;
  pendingInvite: boolean;
  telegramAvailable: boolean;
  channels: { telegram: boolean; sms: boolean; push: boolean; email: true };
  now: number;
}

/** alarm „brak danych” dotrze: reguła włączona i jest kanał (e-mail konta zawsze istnieje; Telegram / SMS / push wymagają odbiorcy z tym kanałem) */
export function noDataReaches(n: PersonFacts['noData'], reach: Reach): { ok: boolean; email: boolean; telegram: boolean; sms: boolean; push: boolean } {
  const email = n.enabled && n.email;
  const telegram = n.enabled && n.telegram && reach.telegram > 0;
  const sms = n.enabled && n.sms && reach.sms > 0;
  const push = n.enabled && n.push && reach.push > 0;
  return { ok: email || telegram || sms || push, email, telegram, sms, push };
}

const clamp = (v: number) => Math.min(RULE_DEFS.no_data.max, Math.max(RULE_DEFS.no_data.min, v));

/** the state of the list; `completedAt` is what must be stored (the first "all done" is stamped once) */
export function computeOnboarding(st: MockOnboarding, f: Facts): { view: OnboardingDto; completedAt: string | null } {
  const none = f.persons.length === 0;
  const skipped = new Set(st.skipped);
  const steps: OnboardingStepDto[] = [];
  const base = (key: OnboardingStepKey, optional: boolean, state: OnboardingStepDto['state']): OnboardingStepDto => ({
    key, optional, state, people: null, next: null, channels: null, thresholdMin: null, recipients: null, pendingInvite: null, installed: null, pushDevices: null,
  });

  steps.push(base('person', false, none ? 'todo' : 'done'));

  const forSources = f.persons.filter((p) => p.screenSources);
  if (none || forSources.length) {
    const missing = forSources.filter((p) => !p.hasReading);
    const step = base('source', false, !none && !missing.length ? 'done' : 'todo');
    step.people = { done: forSources.length - missing.length, total: forSources.length };
    if (missing[0]) step.next = { subscriptionId: missing[0].subscriptionId, subdomain: missing[0].subdomain, source: missing[0].source };
    steps.push(step);
  }

  const verdicts = f.persons.map((p) => ({ p, v: noDataReaches(p.noData, f.reach) }));
  const missing = verdicts.filter((x) => !x.v.ok);
  const step = base('no_data_alarm', false, !none && !missing.length ? 'done' : 'todo');
  step.people = { done: verdicts.length - missing.length, total: verdicts.length };
  step.channels = { email: verdicts.some((x) => x.v.email), telegram: verdicts.some((x) => x.v.telegram), sms: verdicts.some((x) => x.v.sms), push: verdicts.some((x) => x.v.push) };
  step.thresholdMin = clamp((missing[0] ?? verdicts[0])?.p.noData.threshold ?? RULE_DEFS.no_data.threshold);
  if (missing[0]) step.next = { subscriptionId: missing[0].p.subscriptionId, subdomain: missing[0].p.subdomain, source: null };
  steps.push(step);

  {
    // always: a second caregiver can be added by SMS or e-mail also without a Telegram bot (P15)
    const step = base('second_caregiver', true, f.recipients >= 2 ? 'done' : skipped.has('second_caregiver') ? 'skipped' : 'todo');
    step.recipients = f.recipients;
    step.pendingInvite = f.telegramAvailable && f.pendingInvite;
    steps.push(step);
  }

  const installed = !!st.appInstalledAt || f.pushDevices > 0;
  const app = base('app', true, installed ? 'done' : skipped.has('app') ? 'skipped' : 'todo');
  app.installed = installed;
  app.pushDevices = f.pushDevices;
  steps.push(app);

  const done = steps.filter((s) => s.state === 'done').length;
  const allDone = steps.every((s) => s.state === 'done' || (s.optional && s.state === 'skipped'));
  const completedAt = st.completedAt ?? (allDone ? new Date(f.now).toISOString() : null);
  const expired = !!completedAt && f.now >= Date.parse(completedAt) + PILL_DAYS_AFTER_DONE * DAY;
  return {
    completedAt,
    view: {
      visible: !st.dismissedAt && !expired,
      dismissedAt: st.dismissedAt,
      completedAt,
      doneSeenAt: st.doneSeenAt,
      allDone,
      done,
      total: steps.length,
      telegramAvailable: f.telegramAvailable,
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
  if (b.doneSeen) st.doneSeenAt ??= nowIso;
  else if (b.dismissed === false) st.doneSeenAt = null;
  if (b.appInstalled) st.appInstalledAt ??= nowIso;
  return null;
}
