import { describe, expect, it } from 'vitest';
import type { AppDeviceStatusDto } from '@/api/types';
import { appVersionAtLeast, PHONE_SILENT_MS, PHONE_TEST_WAIT_MS, phoneLink, phoneTest, phoneTestRunning } from './phones';

/* Phones with the app: the test push's state from the server's timestamps, the "connected" line, the app version that confirms receipts */

const T0 = Date.parse('2026-10-10T19:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
function phone(over: Partial<AppDeviceStatusDto> = {}): AppDeviceStatusDto {
  return {
    id: 'd1', label: 'moto g86 5G', platform: 'android', role: 'owner', appVersion: '0.2.2', osVersion: '15',
    createdAt: iso(T0 - 86_400_000), lastSeenAt: iso(T0 - 60_000), liveView: true, alarms: true, push: true, lastPushAt: null, lastFetchAt: null,
    lastPushReceivedAt: null, notifications: true, batteryUnrestricted: true, pauseWhenUnused: false, widgets: 0, test: { requestedAt: null, sentAt: null }, ...over,
  };
}

describe('appVersionAtLeast', () => {
  it('compares numerically, part by part; an unknown or odd version is not new enough', () => {
    expect(appVersionAtLeast('0.2.2', '0.2.2')).toBe(true);
    expect(appVersionAtLeast('0.2.10', '0.2.2')).toBe(true);
    expect(appVersionAtLeast('1.0', '0.2.2')).toBe(true);
    expect(appVersionAtLeast('0.2.2-beta', '0.2.2')).toBe(true);
    expect(appVersionAtLeast('0.2.1', '0.2.2')).toBe(false);
    expect(appVersionAtLeast('0.1.9', '0.2.2')).toBe(false);
    expect(appVersionAtLeast(null, '0.2.2')).toBe(false);
    expect(appVersionAtLeast('abc', '0.2.2')).toBe(false);
  });
});

describe('phoneTest', () => {
  const asked = { requestedAt: iso(T0), sentAt: null };
  const sent = { requestedAt: iso(T0), sentAt: iso(T0 + 10_000) };

  it('nothing asked; asked and waiting for the server; the server did not send it within a minute', () => {
    expect(phoneTest(phone(), T0)).toEqual({ kind: 'none' });
    expect(phoneTest(phone({ test: asked }), T0 + 5_000)).toEqual({ kind: 'sending', at: T0 });
    expect(phoneTest(phone({ test: asked }), T0 + PHONE_TEST_WAIT_MS + 1)).toEqual({ kind: 'notSent', at: T0 });
    // an earlier test's sending does not count for a new request
    expect(phoneTest(phone({ test: { requestedAt: iso(T0), sentAt: iso(T0 - 60_000) } }), T0 + 1_000).kind).toBe('sending');
  });

  it('delivered only when the phone reports a push at or after the sending – a fetch alone (its own alarm) is no proof', () => {
    expect(phoneTest(phone({ test: sent, lastPushReceivedAt: iso(T0 + 12_000), lastFetchAt: iso(T0 + 12_000) }), T0 + 15_000)).toEqual({ kind: 'delivered', at: T0 + 12_000 });
    expect(phoneTest(phone({ test: sent, lastPushReceivedAt: iso(T0 + 10_000) }), T0 + 15_000).kind).toBe('delivered');
    expect(phoneTest(phone({ test: sent, lastPushReceivedAt: iso(T0 - 300_000), lastFetchAt: iso(T0 + 12_000) }), T0 + 15_000)).toEqual({ kind: 'waiting', at: T0 + 10_000 });
    expect(phoneTest(phone({ test: sent, lastPushReceivedAt: iso(T0 - 300_000) }), T0 + 10_000 + PHONE_TEST_WAIT_MS + 1)).toEqual({ kind: 'noAnswer', at: T0 + 10_000 });
  });

  it('a phone that cannot confirm: an app before 0.2.2 (or of unknown version), the lock-screen view off', () => {
    expect(phoneTest(phone({ test: sent, appVersion: '0.2.1' }), T0 + 15_000)).toEqual({ kind: 'oldApp', at: T0 + 10_000 });
    expect(phoneTest(phone({ test: sent, appVersion: null }), T0 + 15_000).kind).toBe('oldApp');
    expect(phoneTest(phone({ test: sent, liveView: false }), T0 + 15_000)).toEqual({ kind: 'unconfirmed', at: T0 + 10_000 });
    // a receipt still wins (the view was on when the push came)
    expect(phoneTest(phone({ test: sent, liveView: false, lastPushReceivedAt: iso(T0 + 11_000) }), T0 + 15_000).kind).toBe('delivered');
  });

  it('only sending and waiting keep the panel asking', () => {
    expect([phoneTest(phone({ test: asked }), T0 + 1), phoneTest(phone({ test: sent }), T0 + 11_000)].map(phoneTestRunning)).toEqual([true, true]);
    expect(phoneTestRunning({ kind: 'delivered', at: T0 })).toBe(false);
    expect(phoneTestRunning({ kind: 'noAnswer', at: T0 })).toBe(false);
    expect(phoneTestRunning({ kind: 'none' })).toBe(false);
  });
});

describe('phoneLink', () => {
  it('with the lock-screen view: connected while it fetched within 20 min, silent after (or never fetched); without it: the app\'s last call', () => {
    expect(phoneLink(phone({ lastFetchAt: iso(T0 - 60_000) }), T0)).toEqual({ kind: 'live', at: T0 - 60_000 });
    expect(phoneLink(phone({ lastFetchAt: iso(T0 - PHONE_SILENT_MS - 1) }), T0)).toEqual({ kind: 'silent', at: T0 - PHONE_SILENT_MS - 1 });
    expect(phoneLink(phone({ lastFetchAt: null }), T0)).toEqual({ kind: 'silent', at: null });
    expect(phoneLink(phone({ liveView: false, lastFetchAt: iso(T0) }), T0)).toEqual({ kind: 'app', at: T0 - 60_000 });
  });
});
