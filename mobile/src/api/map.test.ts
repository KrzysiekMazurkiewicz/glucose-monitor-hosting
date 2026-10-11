import type { AlertHistoryDto, AlertPersonDto, AlertRuleDto, AlertsDto, GlucoseItemDto, ShiftsDto } from './dto';
import { activeAlarmFrom, historyFrom, personFromGlucose, personName, shiftsFrom, timelineFrom } from './map';

const now = new Date(2026, 9, 10, 21, 48).getTime();
const MIN = 60_000;
const DAY = 86_400_000;

const item = (o: Partial<GlucoseItemDto> = {}): GlucoseItemDto => ({
  subscriptionId: 'sub-1',
  instanceId: 'inst-1',
  subdomain: 'zosia',
  units: 'mg/dl',
  unreachable: false,
  fetchedAt: new Date(now).toISOString(),
  readings: [
    [now - 10 * MIN, 70, 'FortyFiveDown'],
    [now - 5 * MIN, 60, 'SingleDown'],
    [now - MIN, 53, 'SingleDown'],
  ],
  treatments: [
    { at: now - 3 * 3_600_000, kind: 'meal', carbs: 45 },
    { at: now - 3 * 3_600_000 - 2 * MIN, kind: 'insulin', insulin: 3.5 },
    { at: now - 3_600_000, kind: 'note', text: 'x' },
  ],
  loop: { app: 'AAPS', at: now - MIN, iob: 0.4, cob: null, basalRate: 0, basalMinutesLeft: 20, forecast: [53, 52, 52, 53, 54, 56, 58, 60] },
  device: { uploaderBattery: 48, pumpBattery: 61, pumpReservoir: 87, sensorStartedAt: now - 8.5 * DAY, siteChangedAt: now - 1.2 * DAY, insulinChangedAt: null },
  stats14: { readings: 3800, bands: [1, 3, 72, 18, 6], mean: 140, gmi: 6.8 },
  ...o,
});

describe('personFromGlucose', () => {
  it('maps the person, readings, loop, devices, 14-day numbers and meal/insulin markers', () => {
    const p = personFromGlucose(item(), now);
    expect(p).toMatchObject({ id: 'sub-1', name: 'Zosia', units: 'mg/dl', plan: null, unreachable: false });
    expect(p.readings.at(-1)).toEqual([now - MIN, 53, 'SingleDown']);
    expect(p.loop).toEqual({ app: 'AAPS', at: now - MIN, iob: 0.4, cob: 0, basalRate: 0, forecast30: 58 });
    expect(p.device).toEqual({ sensorDay: 9, sensorDays: null, siteDay: 2, pumpBattery: 61, phoneBattery: 48 });
    expect(p.stats14).toEqual({ tir: 72, gmi: 6.8, below70: 4 });
    expect(p.events).toEqual([
      { at: now - 3 * 3_600_000, kind: 'meal', label: '45 g' },
      { at: now - 3 * 3_600_000 - 2 * MIN, kind: 'insulin', label: '3,5 j' },
    ]);
  });

  it('copes with a person without loop, devices, statistics or readings', () => {
    const p = personFromGlucose(item({ loop: null, device: null, stats14: null, readings: [], treatments: [], unreachable: true }), now);
    expect(p).toMatchObject({ loop: null, device: null, stats14: null, readings: [], events: [], unreachable: true });
  });

  it('names a person after the subdomain', () => {
    expect(personName('kuba')).toBe('Kuba');
  });
});

const hist = (o: Partial<AlertHistoryDto>): AlertHistoryDto => ({
  id: 'h',
  subscriptionId: 'sub-1',
  subdomain: 'zosia',
  rule: 'low',
  at: new Date(now - 10 * MIN).toISOString(),
  value: 64,
  status: 'sent',
  ackedAt: null,
  ackedBy: null,
  undoneAt: null,
  events: [],
  ...o,
});

const rule = (r: Pick<AlertRuleDto, 'rule' | 'enabled' | 'threshold' | 'active'> & Partial<AlertRuleDto>): AlertRuleDto => ({
  telegram: true, email: false, sms: false, push: true, free: false, breaksQuiet: false, unit: 'mgdl', min: 40, max: 400, ...r,
});
const person = (subscriptionId: string, subdomain: string, rules: AlertRuleDto[]): AlertPersonDto => ({
  subscriptionId, subdomain, units: 'mg/dl', quiet: { enabled: true, start: '22:00', end: '07:00', muteLow: false }, rules,
});
const alerts = (o: Partial<AlertsDto> = {}): AlertsDto => ({
  recipients: [],
  items: [
    person('sub-1', 'zosia', [rule({ rule: 'low', enabled: true, threshold: 70, active: true }), rule({ rule: 'urgent_low', enabled: true, threshold: 54, active: true })]),
    person('sub-2', 'kuba', [rule({ rule: 'high', enabled: true, threshold: 250, active: true })]),
  ],
  history: [
    hist({ id: 'u1', rule: 'urgent_low', at: new Date(now - 3 * MIN).toISOString(), value: 53 }),
    hist({ id: 'l1', rule: 'low', at: new Date(now - 20 * MIN).toISOString() }),
  ],
  ...o,
});

describe('activeAlarmFrom', () => {
  it('picks the most urgent running alarm and dates it from its latest history row', () => {
    expect(activeAlarmFrom(alerts(), now, 'Tomek')).toEqual({
      id: 'u1', personId: 'sub-1', rule: 'urgent_low', since: now - 3 * MIN, dutyName: 'Tomek', alsoNotified: [], ackedBy: null, muted: false,
    });
  });

  it('a running alarm muted from a phone ("Mute this alarm") says so', () => {
    const muted = alerts({ items: [person('sub-1', 'zosia', [rule({ rule: 'low', enabled: true, threshold: 70, active: true, muted: true })])] });
    expect(activeAlarmFrom(muted, now, null)).toMatchObject({ id: 'l1', rule: 'low', muted: true });
  });

  it('says who is on it, unless the click was undone', () => {
    const acked = (undoneAt: string | null) =>
      alerts({ history: [hist({ id: 'u1', rule: 'urgent_low', at: new Date(now - 3 * MIN).toISOString(), ackedAt: new Date(now - MIN).toISOString(), ackedBy: 'Anna', undoneAt })] });
    expect(activeAlarmFrom(acked(null), now, 'Tomek')?.ackedBy).toBe('Anna');
    expect(activeAlarmFrom(acked(new Date(now).toISOString()), now, 'Tomek')?.ackedBy).toBeNull();
  });

  it('ignores disabled rules and returns null when nothing is on', () => {
    const quiet = alerts({ items: [person('sub-1', 'zosia', [rule({ rule: 'low', enabled: false, threshold: 70, active: true })])] });
    expect(activeAlarmFrom(quiet, now, null)).toBeNull();
  });
});

describe('historyFrom', () => {
  it('splits today and yesterday, newest first, without tests and "alarm over" rows; undo hides the acknowledgement', () => {
    const h = historyFrom(alerts({
      history: [
        hist({ id: 'a', at: new Date(now - 2 * 3_600_000).toISOString(), ackedBy: 'Tomek' }),
        hist({ id: 'b', at: new Date(now - 30 * MIN).toISOString(), ackedBy: 'Anna', undoneAt: new Date(now - 29 * MIN).toISOString() }),
        hist({ id: 'c', at: new Date(now - DAY).toISOString(), rule: 'high', value: 260 }),
        hist({ id: 't', rule: 'test' }),
        hist({ id: 'r', rule: 'resolved', ofRule: 'low' }),
        hist({ id: 'old', at: new Date(now - 3 * DAY).toISOString() }),
      ],
    }), now);
    expect(h.today.map((x) => x.id)).toEqual(['b', 'a']);
    expect(h.today.find((x) => x.id === 'a')).toMatchObject({ personName: 'Zosia', rule: 'low', value: 64, ackedBy: 'Tomek' });
    expect(h.today.find((x) => x.id === 'b')?.ackedBy).toBeNull();
    expect(h.yesterday.map((x) => x.id)).toEqual(['c']);
  });
});

describe('timelineFrom: backup SMS (B11)', () => {
  it('a waiting backup SMS keeps its due time; a skipped one says why; a normal SMS has no fallback mark', () => {
    const t = timelineFrom(hist({
      deliveries: [
        { recipientId: 'r1', recipient: 'Anna', channel: 'sms', status: 'waiting', error: null, at: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), dueAt: new Date(now + 3 * MIN).toISOString() },
        { recipientId: 'r2', recipient: 'Tomek', channel: 'sms', status: 'skipped', error: 'phone_confirmed', at: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), dueAt: new Date(now + 3 * MIN).toISOString() },
        { recipientId: 'r3', recipient: 'Babcia', channel: 'sms', status: 'sent', error: null, at: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), dueAt: null },
      ],
    }));
    const d = t.filter((e) => e.kind === 'delivery');
    expect(d[0]).toMatchObject({ who: 'Anna', state: 'waiting', fallback: { dueAt: now + 3 * MIN } });
    expect(d[1]).toMatchObject({ who: 'Tomek', state: 'skipped', error: 'phone_confirmed' });
    expect(d[2]).not.toHaveProperty('fallback');
  });
});

describe('timelineFrom: the phone first, Telegram and SMS as the backup', () => {
  it('a waiting backup Telegram keeps its channel and time; a phone with notifications off keeps the reason', () => {
    const t = timelineFrom(hist({
      deliveries: [
        { recipientId: 'r1', recipient: 'Anna', channel: 'push', status: 'failed', error: 'notifications_off', at: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() },
        { recipientId: 'r1', recipient: 'Anna', channel: 'telegram', status: 'waiting', error: null, at: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), dueAt: new Date(now + 3 * MIN).toISOString() },
      ],
    }));
    const d = t.filter((e) => e.kind === 'delivery');
    expect(d[0]).toMatchObject({ channel: 'push', state: 'failed', error: 'notifications_off' });
    expect(d[0]).not.toHaveProperty('fallback');
    expect(d[1]).toMatchObject({ channel: 'telegram', state: 'waiting', fallback: { dueAt: now + 3 * MIN } });
  });
});

describe('timelineFrom', () => {
  it('start, deliveries per recipient and channel, clicks – oldest first', () => {
    const t = timelineFrom(hist({
      at: new Date(now - 10 * MIN).toISOString(),
      deliveries: [
        { recipientId: 'r1', recipient: 'Anna', channel: 'push', status: 'sent', error: null, at: new Date(now - 10 * MIN).toISOString(), updatedAt: new Date(now).toISOString() },
        { recipientId: 'r2', recipient: 'Babcia Ela', channel: 'sms', status: 'delivered', error: null, at: new Date(now - 9 * MIN).toISOString(), updatedAt: new Date(now).toISOString() },
      ],
      events: [{ action: 'ack', by: 'Tomek', via: 'telegram', at: new Date(now - 8 * MIN).toISOString() }, { action: 'mute', by: 'Anna', via: 'push', at: new Date(now - 7 * MIN).toISOString() }],
    }));
    expect(t.map((e) => e.kind)).toEqual(['start', 'delivery', 'delivery', 'ack', 'mute']);
    expect(t[4]).toMatchObject({ who: 'Anna', device: 'push' });
    expect(t[1]).toMatchObject({ who: 'Anna', channel: 'push', state: 'sent' });
    expect(t[2]).toMatchObject({ who: 'Babcia Ela', channel: 'sms', state: 'delivered' });
    expect(t[3]).toMatchObject({ who: 'Tomek', device: 'telegram' });
  });
});

describe('shiftsFrom', () => {
  it('puts names on the grid and finds the row of the running slot', () => {
    const s: ShiftsDto = {
      enabled: true, dayStart: '07:00', nightStart: '19:00', escalateMin: 10, urgentAll: true, timeZone: 'Europe/Warsaw',
      recipients: [{ id: 'a', name: 'Anna', enabled: true }, { id: 't', name: 'Tomek', enabled: true }],
      week: Array.from({ length: 7 }, (_, i) => ({ day: 'a', night: i === 6 ? null : 't' })),
      now: { slot: 'night', day: '2026-10-10', until: '2026-10-11T05:00:00.000Z', recipientId: 't', overridden: false },
      next: { slot: 'day', day: '2026-10-11', until: '2026-10-11T17:00:00.000Z', recipientId: 'a', overridden: false },
    };
    const v = shiftsFrom(s);
    expect(v.week[0]).toEqual(['Anna', 'Tomek']);
    expect(v.week[6]).toEqual(['Anna', null]);
    expect(v.now).toMatchObject({ who: 'Tomek', slot: 'night' });
    expect(v.next).toMatchObject({ who: 'Anna', slot: 'day', from: Date.parse('2026-10-11T05:00:00.000Z') });
    expect(v.nowDay).toBe(5); // Saturday 10.10.2026
    expect(v.escalateMin).toBe(10);
    expect(v).toMatchObject({ dayStart: '07:00', nightStart: '19:00', nightReport: false });
    expect(v.now.overridden).toBe(false);
  });
});
