import { SMS_FALLBACK_MS, activeTimeline } from './timeline';
import type { ActiveAlarm } from './people';

const since = Date.UTC(2026, 9, 10, 19, 47);
const alarm: ActiveAlarm = { id: 'a', personId: 'zosia', rule: 'urgent_low', since, dutyName: 'Tomek', alsoNotified: ['Babcia Ela'] };
const me = { name: 'Anna', device: 'Samsung Anny' };

describe('activeTimeline', () => {
  it('plans the emergency SMS while the unconfirmed phone is inside the 3-minute window', () => {
    const ev = activeTimeline(alarm, 53, '↓', since + 60_000, me, null);
    expect(ev.map((e) => e.kind)).toEqual(['start', 'push', 'push', 'push', 'smsPlanned']);
  });

  it('sends the emergency SMS after 3 minutes without a confirmation', () => {
    const ev = activeTimeline(alarm, 53, '↓', since + SMS_FALLBACK_MS + 1, me, null);
    expect(ev.at(-1)).toMatchObject({ kind: 'sms', at: since + SMS_FALLBACK_MS });
  });

  it('drops the SMS when somebody pressed "On it" before it was due', () => {
    const ev = activeTimeline(alarm, 53, '↓', since + 10 * 60_000, me, { kind: 'ack', at: since + 60_000 });
    expect(ev.some((e) => e.kind === 'sms' || e.kind === 'smsPlanned')).toBe(false);
    expect(ev.at(-1)).toMatchObject({ kind: 'ack', who: 'Anna' });
  });

  it('keeps the SMS when the alarm was only snoozed', () => {
    const ev = activeTimeline(alarm, 53, '↓', since + 10 * 60_000, me, { kind: 'snooze', at: since + 60_000 });
    expect(ev.some((e) => e.kind === 'sms')).toBe(true);
  });
});

describe('activeTimeline order', () => {
  it('pushes to the on-call person first, then the viewer, then everybody else once', () => {
    const daytime: ActiveAlarm = { ...alarm, dutyName: 'Anna', alsoNotified: ['Tomek', 'Babcia Ela'] };
    const ev = activeTimeline(daytime, 53, '↓', since + 60_000, me, null, { Anna: 'Samsung Anny', Tomek: 'Pixel Tomka' });
    const pushes = ev.filter((e) => e.kind === 'push');
    expect(pushes.map((e) => (e.kind === 'push' ? `${e.who}${e.duty ? '*' : ''}` : ''))).toEqual(['Anna*', 'Tomek', 'Babcia Ela']);
    expect(pushes[1]).toMatchObject({ device: 'Pixel Tomka', delivered: true });
  });
});
