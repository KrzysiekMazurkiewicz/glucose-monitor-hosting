import { instanceUrl } from '@/config';
import { ICE_DEFAULT_PUBLIC } from '@/lib/ice';
import { readJson, session, writeJson } from '@/lib/storage';
import type { MockControl } from '../ports';
import type { AlertHistoryDto } from '../types';
import type { Db, MockFlags } from './db';
import { DEFAULT_FLAGS } from './db';
import { MockApi } from './mockApi';
import { DEMO_EMAIL, emptyDb, seedAdmin, seedCustomer } from './seed';

const KEY = 'gh-mock-db-v3';

export const SCENARIOS = [
  'reset',
  'active',
  'plus',
  'trial',
  'granted',
  'source-error',
  'meals',
  'gear',
  'alerts',
  'school',
  'ice',
  'shifts',
  'share',
  'granted-until',
  'canceled',
  'pastdue',
  'suspended',
  'suspended-admin',
  'suspended-soon',
  'scheduled-deletion',
  'confirming',
  'confirm-hold',
  'empty',
  'admin',
  'admin-no-2fa',
  'full',
  'offline',
  'paypal',
  'blik-any-currency',
  'no-methods',
  'session-expired',
  'csrf-stale',
  'csrf-broken',
  'suspended-eur-blik',
  'blik-recurring',
  'provision-hold',
  'provision-fail',
  'slow',
  'aaps-builder-off',
  'aaps-no-builder-image',
  'aaps-backup-password',
  'aaps-client-off',
  'second-person',
  'family',
  'push-off',
  'phones',
  'domain-move',
  'limits-unknown',
  'limits-assumed',
] as const;

function envFlags(): Partial<MockFlags> {
  const n = (v: string | undefined) => {
    const x = v === undefined ? NaN : Number.parseInt(v, 10);
    return Number.isFinite(x) && x >= 0 ? x : undefined;
  };
  const f: Partial<MockFlags> = {};
  const lat = n(import.meta.env.VITE_MOCK_LATENCY_MS);
  const step = n(import.meta.env.VITE_MOCK_STEP_MS);
  const conf = n(import.meta.env.VITE_MOCK_CONFIRM_MS);
  if (lat !== undefined) f.latencyMs = lat;
  if (step !== undefined) f.stepMs = step;
  if (conf !== undefined) f.confirmMs = conf;
  if (import.meta.env.VITE_MOCK_BLIK_RECURRING === 'true') f.blikRecurring = true;
  return f;
}

/**
 * Scenarios are applied in two passes: flag scenarios first (so `?mock=suspended,blik-recurring` does not depend on order),
 * then the account scenarios.
 */
export function applyScenario(db: Db, names: string[]): Db {
  for (const name of names) {
    switch (name) {
      case 'full':
        db.capacity.taken = db.capacity.total;
        break;
      case 'offline':
        db.flags.offline = true;
        break;
      case 'paypal':
        db.flags.paypal = true;
        break;
      case 'blik-recurring':
        db.flags.blikRecurring = true;
        break;
      case 'blik-any-currency':
        db.flags.blikAnyCurrency = true;
        break;
      case 'no-methods':
        db.flags.noMethods = true;
        break;
      case 'session-expired':
        db.flags.expireSession = true;
        break;
      case 'csrf-stale':
        db.flags.csrfStale = true;
        break;
      case 'csrf-broken':
        db.flags.csrfBroken = true;
        break;
      case 'provision-hold':
        db.flags.provisionHold = true;
        break;
      case 'provision-fail':
        db.flags.provisionFail = true;
        break;
      case 'confirm-hold':
        db.flags.confirmHold = true;
        break;
      case 'slow':
        db.flags.latencyMs = 4000;
        break;
      case 'aaps-builder-off':
        db.aapsBuilderOff = true;
        break;
      case 'aaps-no-builder-image':
        db.aapsNoBuilderImage = true;
        break;
      case 'push-off':
        // the server has no VAPID keys: the "install the app" step counts the standalone mode instead of a push subscription
        db.pushOff = true;
        break;
      case 'phones': {
        // phones with the GlucareHub app (Powiadomienia › Odbiorcy i kanały): one that works (lock-screen view, push confirmed, battery saving on)
        // and one on the app 0.2.1 that cannot confirm a test and has not fetched for 3 hours
        const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
        const idle = { requestedAt: null, sentAt: null };
        db.appDevices = [
          { id: 'phone-moto', label: 'moto g86 5G', platform: 'android', role: 'owner', appVersion: '0.3.0', osVersion: '15', createdAt: ago(3 * 24 * 60), lastSeenAt: ago(2),
            liveView: true, alarms: true, push: true, lastPushAt: ago(3), lastFetchAt: ago(1), lastPushReceivedAt: ago(3), notifications: true, batteryUnrestricted: false,
            pauseWhenUnused: true, widgets: 1, test: idle },
          { id: 'phone-galaxy', label: 'Galaxy A55', platform: 'android', role: 'owner', appVersion: '0.2.1', osVersion: '14', createdAt: ago(9 * 24 * 60), lastSeenAt: ago(26 * 60),
            liveView: true, alarms: false, push: true, lastPushAt: ago(5), lastFetchAt: ago(180), lastPushReceivedAt: null, notifications: true, batteryUnrestricted: true,
            pauseWhenUnused: null, widgets: null, test: idle },
        ];
        break;
      }
      case 'family': {
        // the P3 test account after steps 1–4: Plus plan (Dyżury in the menu), readings flowing, the no-data alarm on, Kamil and Ola on Telegram → "4 z 6 gotowe"
        seedCustomer(db, { planId: 'plus' });
        const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
        db.alerts = {
          rules: {}, quiet: {}, history: [],
          recipients: [
            { id: 'r-kamil', name: 'Kamil', enabled: true, createdAt: ago(60 * 24 * 12) },
            { id: 'r-ola', name: 'Ola', enabled: true, createdAt: ago(60 * 24 * 11) },
          ],
        };
        break;
      }
      case 'aaps-backup-password':
        db.aapsBackupRequirePassword = true;
        break;
      case 'aaps-client-off':
        db.aapsClientOff = true;
        break;
      default:
        break;
    }
  }
  for (const name of names) {
    switch (name) {
      case 'active':
        seedCustomer(db);
        break;
      case 'plus':
        seedCustomer(db, { planId: 'plus' });
        break;
      case 'domain-move':
        seedCustomer(db);
        if (db.instance) {
          db.instance.url = 'https://kasia.glucarehub.com';
          db.instance.legacyHost = 'kasia-gh.old.example';
          db.instance.legacyUntil = '2026-12-03T00:00:00.000Z';
        }
        break;
      case 'trial':
        seedCustomer(db, { planId: 'trial-14d' });
        break;
      case 'meals': {
        // Karty posiłków: the family named the loop meals of the last 3 weeks (breakfast alternates, the same lunch, pizza on Fridays)
        seedCustomer(db, { menu: 'all' });
        const sub = db.subscription!.id;
        const day = 86_400_000;
        const today = Math.floor(Date.now() / day) * day;
        const names: [number, string, string[]][] = [[7.5, 'Owsianka z jabłkiem', ['śniadanie']], [12.5, 'Makaron z sosem', ['obiad']], [18.5, 'Kanapki z serem', ['kolacja']]];
        const list = [];
        for (let d = 1; d <= 21; d++) {
          for (const [h, title, tags] of names) {
            const at = new Date(today - d * day + h * 3_600_000).toISOString();
            const t = h === 7.5 && d % 2 === 0 ? 'Bułka z dżemem' : h === 18.5 && d % 7 === 3 ? 'Pizza' : title;
            list.push({ id: `meal-${d}-${h}`, source: 'own' as const, editable: true, at, kind: 'meal' as const, title: t, carbs: null, insulin: null, minutes: null, intensity: null, value: null, tags, note: null, attachedTo: at, nightscout: { state: 'none' as const, syncedAt: null, error: null } });
          }
        }
        db.journal = { [sub]: list };
        break;
      }
      case 'school': {
        // Pakiet szkolny: Zosia's card filled in by the parents, the teacher link on (opened today)
        seedCustomer(db);
        db.school = {
          [db.subscription!.id]: {
            card: {
              childName: 'Zosia Mazurkiewicz', className: '3b', condition: 'cukrzyca typu 1 · pompa insulinowa',
              lowText: '3 tabletki glukozy z plecaka. Sprawdź cukier po 15 minutach. Nie zostawiaj Zosi samej.', highText: 'Woda do picia i swobodne wyjście do toalety. Przy samopoczuciu złym – telefon do rodzica.',
              glucagon: 'U pielęgniarki, gabinet 12', contacts: [{ name: 'Kamil (tata)', phone: '600 100 200' }, { name: 'Ola (mama)', phone: '600 300 400' }], lowThreshold: 70, highThreshold: 250,
            },
            token: 'demoSchoolLinkZosia3bQp7Zr2Kx9mWc', tokenAt: new Date(Date.now() - 20 * 86_400_000).toISOString(), viewedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
            expiresAt: new Date(Date.now() + 160 * 86_400_000).toISOString(),
          },
        };
        break;
      }
      case 'ice': {
        // Karta ICE: a filled-in card, the emergency link on (opened twice); birth date, doctor and notes stay private
        seedCustomer(db);
        const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
        db.ice = {
          [db.subscription!.id]: {
            card: {
              fullName: 'Zosia Kowalska', birthDate: '2012-05-01', diabetesType: 'type1',
              helps: 'Przy niskim cukrze podaj 3 tabletki glukozy i sprawdź cukier po 15 minutach. Glukagon jest w czerwonej torbie w plecaku.',
              equipment: 'pompa insulinowa, sensor CGM na ramieniu', allergies: 'penicylina', medications: 'insulina szybka i długodziałająca (w pompie)',
              doctorName: 'dr Nowak, Poradnia Diabetologiczna', doctorPhone: '+48221234567',
              contacts: [{ name: 'Kamil', relation: 'tata', phone: '+48600100200' }, { name: 'Ola', relation: 'mama', phone: '+48600300400' }],
              notes: 'Po podaniu glukozy nie zostawiaj jej samej.', lang: 'pl', publicFields: { ...ICE_DEFAULT_PUBLIC },
            },
            token: 'demoIceCardZosiaKowalska7Qp2xR9vL4', linkCreatedAt: ago(20 * 86_400_000), lastViewedAt: ago(3 * 3_600_000), viewCount: 2, updatedAt: ago(5 * 86_400_000),
          },
        };
        break;
      }
      case 'shifts': {
        // Dyżury: Kamil, Ola and Babcia Ela on Telegram, the week split between them, a night report from this morning
        seedCustomer(db);
        const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
        db.alerts = {
          rules: {}, quiet: {}, history: [],
          recipients: [
            { id: 'r-kamil', name: 'Kamil', enabled: true, createdAt: ago(60 * 24 * 12) },
            { id: 'r-ola', name: 'Ola', enabled: true, createdAt: ago(60 * 24 * 11) },
            { id: 'r-babcia', name: 'Babcia Ela', enabled: true, createdAt: ago(60 * 24 * 5) },
          ],
        };
        const K = 'r-kamil', O = 'r-ola', B = 'r-babcia';
        db.shifts = {
          enabled: true, dayStart: '07:00', nightStart: '22:00', escalateMin: 10, urgentAll: true, nightReport: true, overrides: [],
          week: [{ day: K, night: O }, { day: K, night: O }, { day: O, night: K }, { day: K, night: O }, { day: O, night: K }, { day: B, night: K }, { day: B, night: O }],
          lastReport: { at: ago(60 * 3), items: [{ person: db.instance!.subdomain.charAt(0).toUpperCase() + db.instance!.subdomain.slice(1), lines: ['Noc spokojna.', 'Minimum 74 mg/dL o 03:12, maksimum 168 mg/dL, średnio 118 mg/dL.', 'W zakresie 70–180: 96%.', 'Alarmy: 1, potwierdził(a): Kamil.'] }] },
        };
        break;
      }
      case 'share': {
        // Udostępnianie: Babcia without a PIN, the doctor's 14-day report with a PIN, an expired link for the coach; Telegram and the school link listed as "who else"
        seedCustomer(db);
        const sub = db.subscription!.id;
        const ins = db.instance!;
        const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
        const link = (label: string, scope: 'now' | 'report', token: string, pin: string | null, created: number, days: number | null, viewed: number | null, views: number) => ({
          id: `sh-${token.slice(0, 6)}`, subscriptionId: sub, subdomain: ins.subdomain, label, scope, url: `${window.location.origin}/v/${token}`, hasPin: !!pin,
          pinLength: pin ? (pin.length === 6 ? 6 as const : 4 as const) : null, pinFailed: 0, pinLocks: 0, pinBlocked: false,
          createdAt: ago(created), expiresAt: days === null ? null : new Date(Date.parse(ago(created)) + days * 86_400_000).toISOString(), expired: false,
          viewedAt: viewed === null ? null : ago(viewed), views, token, pin, instanceId: ins.id, pinFails: 0, lockedUntil: null, failSince: null,
        });
        db.share = [
          link('Babcia Ela', 'now', 'demoShareBabciaEla7Qm2xP9vR4tLs8nW', null, 20, null, 0.1, 42),
          link('dr Nowak', 'report', 'demoShareDrNowakRt8Yk3Nq6Wd1Pz5sLc', '4821', 2, 30, 1, 2),
          link('Trener', 'now', 'demoShareTrenerHc4Lw9Zp2Tq7Xr1mVbN', null, 40, 30, 12, 9),
        ];
        db.alerts = { rules: {}, quiet: {}, history: [], recipients: [{ id: 'r-kamil', name: 'Kamil', enabled: true, createdAt: ago(12) }, { id: 'r-ola', name: 'Ola', enabled: true, createdAt: ago(11) }] };
        break;
      }
      case 'alerts': {
        // Powiadomienia: Kamil and Ola connected on Telegram, a low going on now, yesterday's alarms with "On it"
        seedCustomer(db);
        const sub = db.subscription!.id;
        const subdomain = db.instance!.subdomain;
        const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
        const fromDelivered = (text: string, at: string): AlertHistoryDto['events'] => {
          const out: AlertHistoryDto['events'] = [];
          for (const raw of text.split(';')) {
            const part = raw.trim();
            const tg = /^(.*) · Telegram$/.exec(part);
            if (tg?.[1]) {
              for (const name of tg[1].split(',').map((s) => s.trim()).filter(Boolean)) out.push({ action: 'delivered', by: name, channel: 'telegram', at });
            } else if (part === 'e-mail') out.push({ action: 'delivered', by: DEMO_EMAIL, channel: 'email', at });
          }
          return out;
        };
        const row = (m: number, rule: AlertHistoryDto['rule'], value: number | null, delivered: string, ackedBy: string | null = null): AlertHistoryDto => {
          const at = ago(m);
          const ackedAt = ackedBy ? ago(m - 2) : null;
          return {
            id: `h${m}`, subscriptionId: sub, subdomain, rule, at, value, status: 'sent', delivered,
            ackedAt, ackedBy, undoneAt: null, undoneBy: null,
            events: [...fromDelivered(delivered, at), ...(ackedBy && ackedAt ? [{ action: 'ack' as const, by: ackedBy, at: ackedAt }] : [])],
            telegram: true, email: rule === 'sensor_ending',
          };
        };
        db.alerts = {
          rules: { [sub]: { fast_drop: { enabled: true, threshold: 30, telegram: true, email: false } } },
          quiet: {},
          recipients: [
            { id: 'r-kamil', name: 'Kamil', enabled: true, createdAt: ago(60 * 24 * 12) },
            { id: 'r-ola', name: 'Ola', enabled: true, createdAt: ago(60 * 24 * 11) },
          ],
          active: { [sub]: ['low'] },
          history: [
            (() => {
              const mins = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
              return {
                id: 'h-trail', subscriptionId: sub, subdomain, rule: 'urgent_low' as const, at: mins(12), value: 52, status: 'sent' as const,
                delivered: 'Krzychu, Ola · Telegram; e-mail', ackedAt: mins(8), ackedBy: 'Krzychu', undoneAt: mins(10), undoneBy: 'Krzychu',
                events: [
                  { action: 'delivered' as const, by: 'Krzychu', channel: 'telegram' as const, at: mins(13) },
                  { action: 'delivered' as const, by: 'Ola', channel: 'telegram' as const, at: mins(13) },
                  { action: 'delivered' as const, by: DEMO_EMAIL, channel: 'email' as const, at: mins(13) },
                  { action: 'ack' as const, by: 'Krzychu', at: mins(12) },
                  { action: 'undo' as const, by: 'Krzychu', at: mins(10) },
                  { action: 'ack' as const, by: 'Krzychu', at: mins(8) },
                ],
                telegram: true, email: false,
              };
            })(),
            row(6, 'low', 66, 'Kamil, Ola · Telegram'),
            { ...row(60 * 11 - 14, 'resolved', 84, 'Kamil, Ola · Telegram'), ofRule: 'urgent_low' },
            row(60 * 11, 'urgent_low', 52, 'Kamil, Ola · Telegram', 'Ola'),
            row(60 * 15, 'no_data', 25, 'Kamil, Ola · Telegram; e-mail'),
            row(60 * 26, 'sensor_ending', 23, 'Kamil, Ola · Telegram; e-mail'),
            row(60 * 30, 'fast_drop', -18, 'Kamil, Ola · Telegram', 'Kamil'),
          ],
        };
        break;
      }
      case 'gear': {
        // Sprzęt i zapasy: Dexcom G7 + infusion sets + reservoirs counted, two deliveries and the changes Nightscout recorded
        seedCustomer(db);
        const day = 86_400_000;
        const ago = (d: number) => new Date(Date.now() - d * day).toISOString();
        db.supplies = {
          [db.subscription!.id]: {
            items: { sensor: { count: 2, lifeDays: 10, model: 'Dexcom G7' }, site: { count: 6, lifeDays: 3, model: null }, reservoir: { count: 10, lifeDays: 3, model: null } },
            reminder: { enabled: true, daysBefore: 10 },
            log: [
              { at: ago(1.5), item: 'site', delta: -1, countAfter: 6, reason: 'used' },
              { at: ago(2), item: 'reservoir', delta: -1, countAfter: 10, reason: 'used' },
              { at: ago(9), item: 'sensor', delta: -1, countAfter: 2, reason: 'used' },
              { at: ago(12), item: 'sensor', delta: 3, countAfter: 3, reason: 'delivery' },
              { at: ago(12), item: 'site', delta: 10, countAfter: 10, reason: 'delivery' },
            ],
          },
        };
        break;
      }
      case 'source-error':
        // Źródła danych: LibreLinkUp asks for the new Abbott terms, readings stopped 47 min ago (the "Dziadek" card of the mock-up)
        seedCustomer(db);
        db.dataSources = { [db.subscription!.id]: { kind: 'linkup', region: 'EU', username: 'rodzina@example.com', hasPassword: true, status: 'error', errorCode: 'terms', errorRegion: null, checkedAt: new Date(Date.now() - 5 * 60_000).toISOString(), changedAt: new Date(Date.now() - 20 * 86_400_000).toISOString(), staleMin: 47 } };
        break;
      case 'granted':
        // the trial account GlucareHub gave Plus for free, without an end date (admin console › Special access)
        seedCustomer(db, { planId: 'trial-14d', billingMode: 'manual_renewal', grant: { plan: 'plus', untilDays: null } });
        break;
      case 'granted-until':
        seedCustomer(db, { planId: 'trial-14d', billingMode: 'manual_renewal', grant: { plan: 'hosting', untilDays: 80 } });
        break;
      case 'canceled':
        seedCustomer(db, { canceled: true });
        break;
      case 'pastdue':
        seedCustomer(db, { status: 'past_due' });
        break;
      case 'suspended':
        // suspended for non-payment, BLIK manual_renewal (the only kind the backend lets the customer pay to resume)
        seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' });
        break;
      case 'suspended-soon':
        // suspended for non-payment 71 days ago: the data is deleted in 3 days (60 + 14 days retention) – the countdown is in its urgent state
        seedCustomer(db, { status: 'suspended', suspensionReason: 'payment', suspendedDaysAgo: 71, deletionInDays: 3 });
        break;
      case 'scheduled-deletion':
        // scheduled_deletion: the customer sees `suspended` + `deletionScheduled`; the deadline is in subscription.dataRetainedUntil
        seedCustomer(db, { status: 'suspended', suspensionReason: 'payment', suspendedDaysAgo: 72, deletionInDays: 1, deletionScheduled: true });
        break;
      case 'suspended-eur-blik':
        // manual_renewal BLIK subscription whose plan is in EUR (the backend refuses to renew it with BLIK: 422 currency_not_supported_for_method)
        seedCustomer(db, { status: 'suspended', suspensionReason: 'payment', planId: 'standard-month-eur', method: 'blik', billingMode: 'manual_renewal' });
        break;
      case 'suspended-admin':
        seedCustomer(db, { status: 'suspended', suspensionReason: 'admin' });
        break;
      case 'confirming':
        // the customer is back from Stripe, the webhook has not landed yet: still suspended + a paid checkout session
        seedCustomer(db, { status: 'suspended', suspensionReason: 'payment', confirming: true });
        break;
      case 'empty':
        seedCustomer(db, {});
        db.subscription = null;
        db.instance = null;
        db.invoices = [];
        db.backups = [];
        break;
      case 'admin':
        seedAdmin(db);
        // Cennik i promocje: a code for a Facebook group (used 7 of 50) and a finished summer one
        db.promoCodes = [
          { code: 'FB-T1D-20', percentOff: 20, amountOffMinor: null, currency: null, planIds: null, maxRedemptions: 50, redemptions: 7, validUntil: new Date(Date.now() + 60 * 86_400_000).toISOString(), active: true, note: 'Grupa „Cukrzyca typu 1 – rodzice”', createdAt: new Date(Date.now() - 20 * 86_400_000).toISOString() },
          { code: 'LATO5', percentOff: null, amountOffMinor: 500, currency: 'PLN', planIds: ['standard-month-pln'], maxRedemptions: null, redemptions: 12, validUntil: null, active: false, note: null, createdAt: new Date(Date.now() - 90 * 86_400_000).toISOString() },
        ];
        break;
      case 'admin-no-2fa':
        seedAdmin(db, { otp: false });
        break;
      case 'limits-unknown':
        db.limitsProbe = 'unknown';
        break;
      case 'limits-assumed':
        db.limitsProbe = 'assumed';
        break;
      default:
        break;
    }
  }
  // `?mock=active,second-person`: a second Nightscout (= person) on the same account, e.g. for "each person sees only their own keys and builds"
  if (names.includes('second-person') && db.subscription && db.instance) {
    const sd = 'second-kid';
    db.others = [...(db.others ?? []), {
      subscription: structuredClone(db.subscription),
      instance: { ...structuredClone(db.instance), id: 'ins_second', subdomain: sd, url: instanceUrl(sd) },
      backups: [],
      provisioning: null,
    }];
    db.others[db.others.length - 1]!.subscription.id = 'sub_second';
    db.instanceOrder = [db.subscription.id, 'sub_second'];
  }
  return db;
}

/**
 * Builds the in-memory backend. State lives in sessionStorage (no secrets – passwords, API secrets and
 * source credentials are never stored) so redirect round-trips and reloads keep working; a new tab is a fresh start.
 * `?mock=a,b` (comma separated names from SCENARIOS) resets the database and applies the scenarios.
 */
export function createMockBundle(): { api: MockApi; control: MockControl } {
  const store = session();
  const stored = readJson<Db>(store, KEY);
  const db: Db =
    stored && stored.version === 3
      ? { ...stored, flags: { ...DEFAULT_FLAGS, ...stored.flags, ...envFlags() } }
      : emptyDb(envFlags());

  const api = new MockApi(db, (d) => writeJson(store, KEY, d));

  const control: MockControl = {
    scenarios: SCENARIOS,
    aapsDemo: (subscriptionId, stage) => api.aapsDemo(subscriptionId, stage),
    confirmEmail: () => api.confirmEmail(),
    verificationCode: () => api.verificationCode(),
    apply(params) {
      const raw = params.get('mock');
      if (!raw) return;
      const names = raw.split(',').map((s) => s.trim()).filter(Boolean);
      api.replaceDb(applyScenario(emptyDb(envFlags()), names));
    },
    completePayment(id, outcome) {
      return api.completeCheckout(id, outcome);
    },
    checkoutInfo(id) {
      const rec = api.getDb().checkouts[id];
      if (!rec) return null;
      return { amountMinor: rec.amountMinor, currency: rec.currency, method: rec.method, provider: rec.method === 'paypal' ? 'paypal' : 'stripe_checkout' };
    },
    setFlags(flags) {
      api.getDb().flags = { ...api.getDb().flags, ...flags };
      api.replaceDb(api.getDb());
    },
  };
  return { api, control };
}
