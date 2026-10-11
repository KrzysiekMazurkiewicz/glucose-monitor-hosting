import type { AlertPersonDto, AlertRuleDto, IceCardDto, ReportDto, SchoolCardDto } from '@/api/dto';
import type { Direction, Reading } from '@/domain/glucose';
import { ICE_DEFAULT_PUBLIC, icePublicOf } from '@/domain/ice';
import type { ActiveAlarm, AlarmHistoryItem, Person, PhoneDevice, Recipient } from '@/domain/people';

/*
 * Sample family used until the app talks to the server (A2): the same story as the clickable mock-ups –
 * Zosia's glucose is falling into a very low alarm, Kuba is in range, Tomek is on call at night.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;

function directionOf(delta5: number): Direction {
  if (delta5 <= -10) return 'DoubleDown';
  if (delta5 <= -5) return 'SingleDown';
  if (delta5 <= -2) return 'FortyFiveDown';
  if (delta5 < 2) return 'Flat';
  if (delta5 < 5) return 'FortyFiveUp';
  if (delta5 < 10) return 'SingleUp';
  return 'DoubleUp';
}

/** readings every 5 min through [hours ago, mg/dL] key points, the last one `lastAge` ms before now */
function series(now: number, lastAge: number, keys: [number, number][], wobble: number): Reading[] {
  const end = now - lastAge;
  const out: Reading[] = [];
  let prev: number | null = null;
  for (let m = -24 * 60; m <= 0; m += 5) {
    const h = m / 60;
    let j = 0;
    while (j < keys.length - 2 && keys[j + 1]![0] < h) j += 1;
    const a = keys[j]!;
    const b = keys[j + 1]!;
    const f = Math.max(0, Math.min(1, (h - a[0]) / (b[0] - a[0])));
    let v = a[1] + (b[1] - a[1]) * f;
    if (m <= -45) v += Math.sin(m / 17) * wobble;
    v = Math.round(v);
    out.push([end + m * MIN, v, prev == null ? null : directionOf(v - prev)]);
    prev = v;
  }
  return out;
}

const ZOSIA_KEYS: [number, number][] = [
  [-24, 138], [-23, 150], [-22, 162], [-21, 148], [-20, 126], [-19, 112], [-18, 104], [-17, 99], [-16, 108], [-15, 121],
  [-14, 128], [-13.5, 135], [-13, 176], [-12.5, 214], [-12, 232], [-11.5, 214], [-11, 188], [-10, 152], [-9, 131], [-8, 124],
  [-7.2, 122], [-7, 128], [-6.5, 171], [-6, 206], [-5.5, 198], [-5, 176], [-4.5, 158], [-4, 146], [-3.5, 139], [-3, 142],
  [-2.6, 146], [-2.4, 151], [-2, 140], [-1.5, 118], [-1, 96], [-0.5, 82], [-0.4167, 78], [-0.3333, 74], [-0.25, 70],
  [-0.1667, 66], [-0.0833, 60], [0, 53],
];

const KUBA_KEYS: [number, number][] = [
  [-24, 128], [-21, 118], [-18, 109], [-15, 126], [-13, 188], [-12, 204], [-10, 162], [-8, 141], [-7, 133], [-6, 176],
  [-5, 194], [-4, 168], [-3, 152], [-2, 146], [-1, 140], [-0.5, 141], [0, 142],
];

export function samplePeople(now: number): Person[] {
  return [
    {
      id: 'zosia',
      name: 'Zosia',
      units: 'mg/dl',
      readings: series(now, 1 * MIN, ZOSIA_KEYS, 2),
      loop: { app: 'AAPS', at: now - 1 * MIN, iob: 0.4, cob: 12, basalRate: 0, forecast30: 58 },
      device: { sensorDay: 9, sensorDays: 10, siteDay: 2, pumpBattery: 61, phoneBattery: 48 },
      stats14: { tir: 72, gmi: 6.8, below70: 4 },
      events: [
        { at: now - 7 * HOUR - 3 * MIN, kind: 'insulin', label: 'Bolus 3,5 j' },
        { at: now - 7 * HOUR, kind: 'meal', label: 'Obiad 45 g' },
        { at: now - 159 * MIN, kind: 'insulin', label: 'Bolus 1,5 j' },
        { at: now - 156 * MIN, kind: 'meal', label: 'Podwieczorek 20 g' },
      ],
      plan: { name: 'Standard', until: Date.UTC(2026, 10, 12) },
    },
    {
      id: 'kuba',
      name: 'Kuba',
      units: 'mg/dl',
      readings: series(now, 4 * MIN, KUBA_KEYS, 3),
      loop: null,
      device: { sensorDay: 4, sensorDays: 14, siteDay: 0, pumpBattery: 0, phoneBattery: 77 },
      stats14: { tir: 81, gmi: 6.4, below70: 2 },
      events: [],
      plan: { name: 'Standard', until: Date.UTC(2027, 0, 3) },
    },
  ];
}

/** phones of the sample family, by person */
export const SAMPLE_DEVICES: Record<string, string> = { Anna: 'Samsung Anny', Tomek: 'Pixel Tomka', 'Babcia Ela': 'Samsung Babci Eli' };

/** Zosia's very low alarm; `dutyName` = who is on call now (from the rota), the viewer is Anna */
export function sampleAlarm(people: Person[], dutyName: string): ActiveAlarm {
  const zosia = people[0]!;
  const last = zosia.readings[zosia.readings.length - 1]!;
  const alsoNotified = Object.keys(SAMPLE_DEVICES).filter((n) => n !== dutyName && n !== 'Anna');
  return { id: 'a-zosia-urgent_low', personId: zosia.id, rule: 'urgent_low', since: last[0], dutyName, alsoNotified };
}

export function sampleHistory(now: number): { today: AlarmHistoryItem[]; yesterday: AlarmHistoryItem[] } {
  return {
    today: [
      { id: 'h1', at: now - 7 * HOUR - 38 * MIN, personName: 'Kuba', rule: 'high', outcome: 'Odłożony przez Annę · koniec po 52 min' },
      { id: 'h2', at: now - 14 * HOUR - 8 * MIN, personName: 'Zosia', rule: 'sensor_ending', outcome: 'Zostało 24 h · Anna: zajmuję się' },
      { id: 'h3', at: now - 18 * HOUR - 36 * MIN, personName: 'Zosia', rule: 'no_data', outcome: 'Tomek: zajmuję się · dane wróciły po 29 min' },
    ],
    yesterday: [
      { id: 'h4', at: now - 23 * HOUR - 17 * MIN, personName: 'Zosia', rule: 'low', outcome: 'Tomek: zajmuję się po 2 min' },
      { id: 'h5', at: now - 29 * HOUR - 43 * MIN, personName: 'Kuba', rule: 'loop_stale', outcome: 'Koniec alarmu po 15 min' },
    ],
  };
}

export const sampleRecipients: Recipient[] = [
  { id: 'r-anna', name: 'Anna', role: 'Właścicielka konta', isOwner: true, appDevice: 'Samsung Anny', sms: false, email: true },
  { id: 'r-tomek', name: 'Tomek', role: 'Opiekun · dyżury w nocy', isOwner: false, appDevice: 'Pixel Tomka', sms: true, email: false },
  { id: 'r-ela', name: 'Babcia Ela', role: 'Opiekunka', isOwner: false, appDevice: 'Samsung Babci Eli', sms: true, email: false },
  { id: 'r-kasia', name: 'Pani Kasia', role: 'Szkoła · tylko w dni szkolne', isOwner: false, appDevice: null, sms: false, email: true },
];

export function samplePhones(now: number): PhoneDevice[] {
  return [
    { id: 'd1', name: 'Samsung Anny', owner: 'Anna', role: 'owner', lastSeen: now, thisPhone: true },
    { id: 'd2', name: 'Pixel Tomka', owner: 'Tomek', role: 'caregiver', lastSeen: now - 2 * MIN, thisPhone: false },
    { id: 'd3', name: 'Samsung Babci Eli', owner: 'Babcia Ela', role: 'caregiver', lastSeen: now - HOUR, thisPhone: false },
  ];
}

/** on-call grid of the current week, Monday first: [day, night] */
export const sampleWeek: [string, string][] = [
  ['Anna', 'Tomek'],
  ['Anna', 'Anna'],
  ['Tomek', 'Tomek'],
  ['Anna', 'Tomek'],
  ['Babcia Ela', 'Anna'],
  ['Anna', 'Tomek'],
  ['Anna', 'Tomek'],
];

export const SAMPLE_FAMILY = { owner: 'Anna K.', caregiverName: 'Babcia Ela', smsPhone: '+48 ••• ••• 214' };

/** default rules of the server (alerts.ts › RULE_DEFS) for the demo alarm settings */
const SAMPLE_RULES: AlertRuleDto[] = [
  { rule: 'no_data', enabled: true, threshold: 20, unit: 'min', min: 10, max: 120, free: true, breaksQuiet: true, telegram: true, email: true, sms: true, push: true, active: false },
  { rule: 'urgent_low', enabled: true, threshold: 54, unit: 'mgdl', min: 40, max: 65, free: true, breaksQuiet: true, telegram: true, email: false, sms: true, push: true, active: false },
  { rule: 'low', enabled: true, threshold: 70, unit: 'mgdl', min: 55, max: 100, free: false, breaksQuiet: true, telegram: true, email: false, sms: true, push: true, active: false },
  { rule: 'high', enabled: true, threshold: 250, unit: 'mgdl', min: 140, max: 400, free: false, breaksQuiet: false, telegram: true, email: false, sms: false, push: true, active: false },
  { rule: 'fast_drop', enabled: false, threshold: 30, unit: 'rate', min: 15, max: 60, free: false, breaksQuiet: false, telegram: true, email: false, sms: false, push: true, active: false },
  { rule: 'loop_stale', enabled: true, threshold: 30, unit: 'min', min: 15, max: 180, free: false, breaksQuiet: false, telegram: true, email: false, sms: false, push: true, active: false },
  { rule: 'sensor_ending', enabled: true, threshold: 24, unit: 'h', min: 2, max: 72, free: false, breaksQuiet: false, telegram: true, email: true, sms: false, push: true, active: false },
  { rule: 'phone_battery', enabled: true, threshold: 20, unit: 'pct', min: 5, max: 50, free: false, breaksQuiet: false, telegram: true, email: false, sms: false, push: true, active: false },
];

/** alarm settings of the sample family (demo: changes stay on the phone) */
export function sampleAlertPeople(people: Person[]): AlertPersonDto[] {
  return people.map((p) => ({
    subscriptionId: p.id, subdomain: p.name.toLowerCase(), units: p.units, quiet: { enabled: true, start: '22:00', end: '07:00', muteLow: false }, rules: SAMPLE_RULES,
  }));
}

/** the sample ICE card (Zosia only: Kuba's is not filled in) */
export function sampleIce(people: Person[]): IceCardDto[] {
  return people.map((p, i) => {
    const card: IceCardDto['card'] = {
      fullName: i === 0 ? 'Zosia Kowalska' : p.name,
      birthDate: i === 0 ? '2016-04-12' : null,
      diabetesType: i === 0 ? 'type1' : 'unspecified',
      helps: i === 0 ? 'Przy niskim cukrze: 3 tabletki glukozy albo 200 ml soku, po 15 min sprawdzić znowu. Glukagon w plecaku, przednia kieszeń.' : '',
      equipment: i === 0 ? 'Pompa insulinowa, sensor CGM na ramieniu' : '',
      allergies: i === 0 ? 'Brak' : '',
      medications: i === 0 ? 'Insulina (pompa)' : '',
      doctorName: i === 0 ? 'dr Nowak, poradnia diabetologiczna' : '',
      doctorPhone: i === 0 ? '+48221234567' : '',
      contacts: i === 0 ? [{ name: 'Anna', relation: 'mama', phone: '+48600100200' }, { name: 'Tomek', relation: 'tata', phone: '+48600100300' }] : [],
      notes: '',
      lang: 'pl',
      publicFields: { ...ICE_DEFAULT_PUBLIC },
    };
    return {
      subscriptionId: p.id,
      subdomain: p.name.toLowerCase(),
      saved: i === 0,
      link: i === 0 ? { url: 'https://app.glucarehub.com/i/demo-zosia', createdAt: null, lastViewedAt: null, viewCount: 2, active: true } : null,
      card,
      preview: i === 0 ? icePublicOf(card, '2026-10-01T08:00:00.000Z') : null,
    };
  });
}

/** the sample school package (Zosia, class 3b, link valid for 3 months) */
export function sampleSchool(people: Person[], now: number): SchoolCardDto[] {
  return people.slice(0, 1).map((p) => ({
    subscriptionId: p.id,
    subdomain: p.name.toLowerCase(),
    units: p.units,
    saved: true,
    link: { url: 'https://app.glucarehub.com/s/demo-zosia', createdAt: null, viewedAt: new Date(now - 2 * HOUR).toISOString(), expiresAt: new Date(now + 90 * 24 * HOUR).toISOString() },
    card: {
      childName: 'Zosia',
      className: '3b',
      condition: 'Cukrzyca typu 1, pompa insulinowa',
      lowText: '3 tabletki glukozy albo sok, zostać przy Zosi, po 15 min sprawdzić znowu. Nie wysyłać samej do sekretariatu.',
      highText: 'Woda i dostęp do toalety. Zadzwonić do rodzica, jeśli powyżej 300 przez godzinę.',
      glucagon: 'Plecak, przednia kieszeń',
      contacts: [{ name: 'Anna (mama)', phone: '+48600100200' }, { name: 'Tomek (tata)', phone: '+48600100300' }],
      lowThreshold: 70,
      highThreshold: 250,
      showValue: true,
    },
  }));
}

/** a sample 14-day report: a good fortnight with a dip at night and a rise after breakfast */
export function sampleReport(personId: string, days: 14 | 30 | 90, now: number): ReportDto {
  const agp = Array.from({ length: 48 }, (_, i) => {
    const h = i / 2;
    const m = 125 + 35 * Math.sin(((h - 5) / 24) * 2 * Math.PI) + (h >= 7 && h <= 10 ? 30 : 0);
    return [Math.round(m - 55), Math.round(m - 25), Math.round(m), Math.round(m + 30), Math.round(m + 75)];
  });
  const daily = Array.from({ length: Math.min(days, 14) }, (_, i) => {
    const d = new Date(now - i * 24 * HOUR);
    return { date: d.toISOString().slice(0, 10), mean: 128 + ((i * 7) % 25), tir: 64 + ((i * 11) % 22), min: 58 + ((i * 5) % 20), max: 210 + ((i * 13) % 70) };
  });
  return {
    subscriptionId: personId,
    units: 'mg/dl',
    days,
    stats: { readings: 3800, expected: 4032, bands: [1, 3, 72, 18, 6], mean: 141, gmi: 6.7, cv: 31, activePct: 94, hypos: { count: 3, night: 2, severe: 0 } },
    previous: days === 90 ? null : { readings: 3700, expected: 4032, bands: [2, 4, 66, 20, 8], mean: 150, gmi: 6.9, cv: 34, activePct: 92, hypos: { count: 5, night: 2, severe: 1 } },
    agp,
    daily,
    hba1c: { value: 6.8, at: new Date(now - 40 * 24 * HOUR).toISOString() },
    insights: [
      { code: 'tir_change', tone: 'good', params: { from: 66, to: 72 } },
      { code: 'hypo_night', tone: 'warn', params: { night: 2, total: 3 } },
      { code: 'breakfast_high', tone: 'info', params: { days: 5, total: 14 } },
    ],
  };
}
