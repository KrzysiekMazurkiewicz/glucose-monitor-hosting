import type { Direction, Reading } from '@/domain/glucose';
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
