import i18n from '@/i18n';
import type { AlarmNativeStatus, LiveNative } from '../../modules/glucose-live';
import type { AlertRule } from '@/api/dto';
import { actionable, actOnAlarm, alarmReadiness, muteAllowed, sendTestAlarm, setPhoneAlarms, testState, willRing } from './alarms';
import { nativeStrings } from './live';

jest.mock('@/api/client', () => ({ API_URL: 'https://app.glucarehub.com', api: jest.fn() }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '0.3.0' } } }));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => undefined), deleteItemAsync: jest.fn(async () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { api } = require('@/api/client') as { api: jest.Mock };

const ready: AlarmNativeStatus = { notificationsAllowed: true, criticalChannelOn: true, alarmChannelOn: true, fullScreenAllowed: true, criticalBypassesDnd: true, dndOn: false };
const device = { alarmsEnabled: true, pushTokenSet: true };

beforeEach(() => {
  api.mockReset();
  api.mockImplementation(async () => ({}));
});

describe('alarmReadiness', () => {
  it('everything set: the phone rings', () => {
    const items = alarmReadiness(device, ready, true);
    expect(items.map((i) => [i.key, i.ok])).toEqual([['alarms', true], ['push', true], ['notif', true], ['channel', true], ['fsi', true], ['dnd', true], ['battery', true]]);
    expect(willRing(items)).toBe(true);
  });

  it('alarms off, no Firebase token, notifications or the alarm channel off: it will not ring', () => {
    expect(willRing(alarmReadiness({ ...device, alarmsEnabled: false }, ready, true))).toBe(false);
    expect(willRing(alarmReadiness({ ...device, pushTokenSet: false }, ready, true))).toBe(false);
    expect(willRing(alarmReadiness(device, { ...ready, notificationsAllowed: false }, true))).toBe(false);
    expect(willRing(alarmReadiness(device, { ...ready, criticalChannelOn: false }, true))).toBe(false);
  });

  it('full screen, "Do not disturb" and battery saving only warn: the alarm still rings', () => {
    const items = alarmReadiness(device, { ...ready, fullScreenAllowed: false, criticalBypassesDnd: false }, false);
    expect(items.filter((i) => !i.ok).map((i) => [i.key, i.blocking])).toEqual([['fsi', false], ['dnd', false], ['battery', false]]);
    expect(willRing(items)).toBe(true);
  });

  it('without the native module (iOS, tests) only the server side; device not loaded yet = not ready', () => {
    expect(alarmReadiness(device, null, null).map((i) => i.key)).toEqual(['alarms', 'push']);
    expect(willRing(alarmReadiness(undefined, ready, true))).toBe(false);
  });
});

describe('server calls', () => {
  it('turning alarms on registers the Firebase token first, then PUT alarmsEnabled; off just PUTs', async () => {
    const native = { getPushToken: jest.fn(async () => 'fcm-1') } as unknown as LiveNative;
    await setPhoneAlarms(true, native);
    expect(api.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual([
      ['PUT', '/v1/app/device', { pushToken: 'fcm-1', appVersion: '0.3.0' }],
      ['PUT', '/v1/app/device', { alarmsEnabled: true }],
    ]);
    api.mockClear();
    await setPhoneAlarms(false, native);
    expect(api.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual([['PUT', '/v1/app/device', { alarmsEnabled: false }]]);
  });

  it('test alarm and actions from the alarm screen', async () => {
    await sendTestAlarm();
    await actOnAlarm('42', 'ack');
    expect(api.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual([
      ['POST', '/v1/app/device/test-alarm', undefined],
      ['POST', '/v1/app/alerts/42/act', { action: 'ack' }],
    ]);
  });

  it('only an alarm with a server id can be acted on', () => {
    expect(actionable('42')).toBe(true);
    expect(actionable('live-sub-1-low')).toBe(false);
  });

  it('"Mute this alarm" goes to the server; very low glucose and no data cannot be muted (AUD-007)', async () => {
    await actOnAlarm('42', 'mute');
    expect(api.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual([['POST', '/v1/app/alerts/42/act', { action: 'mute' }]]);
    expect(['low', 'high', 'fast_drop', 'loop_stale'].every((r) => muteAllowed(r as AlertRule))).toBe(true);
    expect(['urgent_low', 'no_data', 'sensor_ending', 'phone_battery'].some((r) => muteAllowed(r as AlertRule))).toBe(false);
  });
});

describe('texts for the native alarm screen', () => {
  it('channels, buttons and errors go to the module in the app language', async () => {
    await i18n.changeLanguage('pl');
    const s = JSON.parse(nativeStrings(i18n.t.bind(i18n)));
    expect(s).toMatchObject({ alarmCriticalChannel: expect.stringContaining('krytyczne'), alarmSilence: 'Wycisz dźwięk', alarmMuteHint: expect.stringContaining('Do końca'), alarmFailed: expect.stringContaining('internet') });
    await i18n.changeLanguage('en');
    expect(JSON.parse(nativeStrings(i18n.t.bind(i18n)))).toMatchObject({ alarmSilence: 'Stop the sound', alarmTestLabel: 'TEST ALARM' });
  });
});

describe('last test alarm on this phone (GET /v1/app/device → lastTest)', () => {
  const at = Date.UTC(2026, 9, 10, 19, 47);
  const test = (status: string, updatedMs = at) => ({ id: '9', at: new Date(at).toISOString(), status: status as never, updatedAt: new Date(updatedMs).toISOString() });
  it('no test yet: nothing to show', () => {
    expect(testState(null, at)).toBeNull();
    expect(testState(undefined, at)).toBeNull();
  });
  it('on its way: queued and sent are pending (the screen polls) until 3 min, then it did not reach the phone', () => {
    expect(testState(test('queued'), at + 5_000)).toMatchObject({ tone: 'warn', key: 'check.test.queued', pending: true });
    expect(testState(test('sent'), at + 60_000)).toMatchObject({ tone: 'warn', key: 'check.test.waiting', pending: true });
    expect(testState(test('sent'), at + 3 * 60_000 + 1)).toMatchObject({ tone: 'bad', key: 'check.test.late', pending: false });
  });
  it('delivered and confirmed are green with the time the phone confirmed it; failed, skipped and missed are red', () => {
    expect(testState(test('delivered', at + 7_000), at + 10 * 60_000)).toEqual({ tone: 'ok', key: 'check.test.delivered', at, doneAt: at + 7_000, pending: false });
    expect(testState(test('confirmed', at + 20_000), at)).toMatchObject({ tone: 'ok', key: 'check.test.confirmed' });
    for (const s of ['failed', 'skipped', 'missed']) expect(testState(test(s), at)).toMatchObject({ tone: 'bad', key: 'check.test.missed', pending: false });
  });
});
