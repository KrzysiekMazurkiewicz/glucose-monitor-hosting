import i18n from '@/i18n';
import type { AlarmNativeStatus, LiveNative } from '../../modules/glucose-live';
import { actionable, actOnAlarm, alarmReadiness, sendTestAlarm, setPhoneAlarms, willRing } from './alarms';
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
});

describe('texts for the native alarm screen', () => {
  it('channels, buttons and errors go to the module in the app language', async () => {
    await i18n.changeLanguage('pl');
    const s = JSON.parse(nativeStrings(i18n.t.bind(i18n)));
    expect(s).toMatchObject({ alarmCriticalChannel: expect.stringContaining('krytyczne'), alarmSilence: 'Wycisz', alarmFailed: expect.stringContaining('internet') });
    await i18n.changeLanguage('en');
    expect(JSON.parse(nativeStrings(i18n.t.bind(i18n)))).toMatchObject({ alarmSilence: 'Silence', alarmTestLabel: 'TEST ALARM' });
  });
});
