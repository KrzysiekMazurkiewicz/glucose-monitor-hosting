import { describe, expect, it } from 'vitest';
import type { GlucoseEventDto } from '@/api/types';
import { profileNow, therapyRows, therapySpans, therapyState } from './model';
import { liveText } from './text';

const NOW = Date.UTC(2026, 9, 6, 12, 0);
const MIN = 60_000;
const ago = (m: number) => NOW - m * MIN;

describe('therapy state from the Nightscout events', () => {
  it('a temporary profile switch runs its minutes, then the last permanent profile is back', () => {
    const ev: GlucoseEventDto[] = [
      { at: ago(600), kind: 'profile', name: 'Dzień', percent: 100, minutes: 0 },
      { at: ago(60), kind: 'profile', name: 'Dzień', percent: 120, minutes: 120 },
    ];
    expect(therapyState(ev, null, NOW).profile).toEqual({ name: 'Dzień', percent: 120, until: ago(-60) });
    expect(therapyState(ev, null, ago(-61)).profile).toEqual({ name: 'Dzień', percent: 100, until: null });
    // a later permanent switch ends the temporary one at once
    expect(therapyState([...ev, { at: ago(10), kind: 'profile', name: 'Noc', percent: 90, minutes: 0 }], null, NOW).profile).toEqual({ name: 'Noc', percent: 90, until: null });
    expect(therapyState(undefined, null, NOW)).toEqual({ profile: null, target: null, loopOff: null });
  });

  it('a temporary target lasts its minutes; a cancel or a newer target ends it', () => {
    const t: GlucoseEventDto = { at: ago(30), kind: 'target', minutes: 60, low: 140, high: 160, reason: 'Activity' };
    expect(therapyState([t], null, NOW).target).toEqual({ low: 140, high: 160, until: ago(-30), reason: 'Activity' });
    expect(therapyState([t], null, ago(-31)).target).toBeNull();
    expect(therapyState([t, { at: ago(10), kind: 'target', minutes: 0 }], null, NOW).target).toBeNull();
    const spans = therapySpans([t, { at: ago(10), kind: 'target', minutes: 0 }], null, NOW);
    expect(spans.targets).toEqual([{ from: ago(30), to: ago(10), low: 140, high: 160, reason: 'Activity' }]);
    const next = therapySpans([t, { at: ago(20), kind: 'target', minutes: 30, low: 80, high: 80 }], null, NOW).targets;
    expect(next.map((x) => [x.from, x.to])).toEqual([[ago(30), ago(20)], [ago(20), NOW]]);
  });

  it('the loop is off for its minutes, until switched back on (0 minutes), or without minutes until the loop reports again', () => {
    const off: GlucoseEventDto = { at: ago(20), kind: 'loop_off', minutes: 60, reason: 'Suspend' };
    expect(therapyState([off], NOW, NOW).loopOff).toEqual({ until: ago(-40), reason: 'Suspend' });
    expect(therapyState([off, { at: ago(5), kind: 'loop_off', minutes: 0 }], NOW, NOW).loopOff).toBeNull();
    const open: GlucoseEventDto = { at: ago(20), kind: 'loop_off' };
    expect(therapyState([open], ago(30), NOW).loopOff).toEqual({ until: null, reason: null });
    expect(therapyState([open], ago(2), NOW).loopOff).toBeNull();
    expect(therapySpans([open], ago(2), NOW).loopOff).toEqual([{ from: ago(20), to: ago(2), reason: null }]);
    // AAPS disables the loop for a year: no end time shown
    expect(therapyState([{ at: ago(20), kind: 'loop_off', minutes: 100_000 }], NOW, NOW).loopOff).toEqual({ until: null, reason: null });
  });

  it('events after now are ignored; spans are cut at now', () => {
    const ev: GlucoseEventDto[] = [{ at: ago(10), kind: 'target', minutes: 60, low: 100, high: 120 }, { at: ago(-5), kind: 'profile', name: 'X', minutes: 0 }];
    expect(therapySpans(ev, null, NOW)).toEqual({ targets: [{ from: ago(10), to: NOW, low: 100, high: 120, reason: null }], loopOff: [], profiles: [] });
  });

  it('rows: the loop off first as a warning, then the target in the instance units; the profile with its % on its own line', () => {
    const L = liveText('en');
    const st = therapyState(
      [
        { at: ago(60), kind: 'profile', name: 'Day', percent: 120, minutes: 120 },
        { at: ago(30), kind: 'target', minutes: 60, low: 144, high: 162, reason: 'Eating Soon' },
        { at: ago(5), kind: 'loop_off', minutes: 100_000 },
      ],
      null,
      NOW,
    );
    const rows = therapyRows(st, 'mmol', 'en', L);
    expect(rows.map((r) => r.key)).toEqual(['loopOff', 'target']);
    expect(rows[0]).toMatchObject({ label: 'Loop off', value: 'no end time', warn: true });
    expect(rows[1]).toMatchObject({ label: 'Temporary target', value: '8.0–9.0 mmol/L' });
    expect(rows[1]!.note).toMatch(/^until \d{2}:\d{2}.* · Eating Soon$/);
    expect(profileNow(st, 'en', L)).toMatchObject({ value: 'Day · 120%', note: expect.stringMatching(/^until \d{2}:\d{2}/) });
    // a permanent profile set long ago (the API puts it first, older than 24 h): just its name at 100 %
    const old = therapyState([{ at: ago(7 * 24 * 60), kind: 'profile', name: 'Day', percent: 100, minutes: 0 }], null, NOW);
    expect(profileNow(old, 'pl', liveText('pl'))).toEqual({ value: 'Day', note: null });
    expect(therapyRows(old, 'mg/dl', 'pl', liveText('pl'))).toEqual([]);
    expect(profileNow(therapyState([], null, NOW), 'pl', liveText('pl'))).toBeNull();
  });
});
