import { describe, expect, it } from 'vitest';
import { isStale, POLL_MS, STALE_AFTER_MS } from './publicPoll';

const NOW = Date.parse('2026-10-08T10:30:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe('isStale (AUD-021): when the public pages stop calling a reading current', () => {
  it('the threshold is the server\'s 20 minutes and the pages refresh once a minute', () => {
    expect(STALE_AFTER_MS).toBe(20 * 60_000);
    expect(POLL_MS).toBe(60_000);
  });

  it('a reading up to 20 minutes old with a fresh refresh is current; older is not', () => {
    expect(isStale(ago(2 * 60_000), NOW - 1_000, NOW)).toBe(false);
    expect(isStale(ago(STALE_AFTER_MS), NOW - 1_000, NOW)).toBe(false);
    expect(isStale(ago(STALE_AFTER_MS + 1), NOW - 1_000, NOW)).toBe(true);
    expect(isStale(ago(25 * 60_000), NOW - 1_000, NOW)).toBe(true);
  });

  it('no successful refresh for 20 minutes is stale whatever the reading says (a device clock hours off cannot keep a green card)', () => {
    expect(isStale(ago(0), NOW - STALE_AFTER_MS - 1, NOW)).toBe(true);
    expect(isStale(new Date(NOW + 3 * 3_600_000).toISOString(), NOW - 25 * 60_000, NOW)).toBe(true); // a reading "from the future"
    expect(isStale(ago(0), NOW - STALE_AFTER_MS, NOW)).toBe(false);
  });

  it('no reading at all or an unreadable time is not made stale by the reading (the server already says "no readings yet")', () => {
    expect(isStale(null, NOW - 1_000, NOW)).toBe(false);
    expect(isStale('not a time', NOW - 1_000, NOW)).toBe(false);
    expect(isStale(null, 0, NOW)).toBe(false); // before the first refresh nothing is judged
  });
});
