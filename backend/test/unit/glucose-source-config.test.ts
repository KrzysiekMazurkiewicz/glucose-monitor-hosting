import { describe, expect, it } from 'vitest';
import { loadConfig, resolveGlucoseSource } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';

/*
 * GLUCOSE_SOURCE (change streams, N3) fails safe like the optional channels (Q14): poll by default, an unknown value = poll and a warning,
 * never a start error (an orchestrator in a restart loop would stop every alarm).
 */
const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'j'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
const load = (env: Record<string, string>) => {
  const warned: { obj: unknown; msg?: string }[] = [];
  const cfg = loadConfig({ ...base, ...env }, (obj, msg) => warned.push({ obj, msg }), () => {});
  return { cfg, warned };
};

describe('GLUCOSE_SOURCE: poll by default, a wrong value is a warning (never a start error)', () => {
  it('empty / poll / changestream (any case); anything else = poll with the rejected value', () => {
    expect(resolveGlucoseSource(undefined)).toEqual({ source: 'poll' });
    expect(resolveGlucoseSource('  ')).toEqual({ source: 'poll' });
    expect(resolveGlucoseSource('poll')).toEqual({ source: 'poll' });
    expect(resolveGlucoseSource(' ChangeStream ')).toEqual({ source: 'changestream' });
    expect(resolveGlucoseSource('change-stream')).toEqual({ source: 'poll', rejected: 'change-stream' });
    expect(resolveGlucoseSource('x'.repeat(100)).rejected).toHaveLength(40);
  });

  it('loadConfig: default poll without a log line; changestream as set; a typo starts with poll and one warning', () => {
    expect(load({})).toEqual({ cfg: expect.objectContaining({ glucoseSource: 'poll' }), warned: [] });
    expect(load({ GLUCOSE_SOURCE: 'changestream' })).toEqual({ cfg: expect.objectContaining({ glucoseSource: 'changestream' }), warned: [] });
    const typo = load({ GLUCOSE_SOURCE: 'changestreams' });
    expect(typo.cfg.glucoseSource).toBe('poll');
    expect(typo.warned).toEqual([{
      obj: { field: 'GLUCOSE_SOURCE', rejected: 'changestreams', fallback: 'poll', allowed: ['poll', 'changestream'] },
      msg: 'GLUCOSE_SOURCE ignored: unknown value, the orchestrator polls Nightscout (poll)',
    }]);
  });
});
