import { describe, expect, it } from 'vitest';
import { assertApplyScope, assertCutoverScope, CutoverScopeError, exitCodeAfterCutover } from '../../src/services/domain-cutover.js';
import { hostOnDomain } from '../../src/services/instance-address.js';

const base = { dryRun: false, only: [], allConfirmed: false, except: [], reservedSubdomainsExtra: [], cutoverExclude: [] };

describe('assertApplyScope', () => {
  it('dry-run przechodzi bez żadnej listy', () => {
    expect(() => assertApplyScope({ ...base, dryRun: true })).not.toThrow();
  });
  it('zapis bez --only i bez --all-confirmed kończy się błędem zakresu (kod 2)', () => {
    expect(() => assertApplyScope(base)).toThrow(CutoverScopeError);
    expect(() => assertApplyScope({ ...base, except: ['zosiam'] })).toThrow(/--only or --all-confirmed/);
  });
  it('--all-confirmed wymaga niepustej denylisty z którejkolwiek z trzech list', () => {
    expect(() => assertApplyScope({ ...base, allConfirmed: true })).toThrow(CutoverScopeError);
    expect(() => assertApplyScope({ ...base, allConfirmed: true, except: [' ', ''] })).toThrow(CutoverScopeError);
    expect(() => assertApplyScope({ ...base, allConfirmed: true, except: ['zosiam'] })).not.toThrow();
    expect(() => assertApplyScope({ ...base, allConfirmed: true, reservedSubdomainsExtra: ['mama'] })).not.toThrow();
    expect(() => assertApplyScope({ ...base, allConfirmed: true, cutoverExclude: ['tata'] })).not.toThrow();
  });
  it('niepusty --only wystarcza, ale nie łączy się z --all-confirmed', () => {
    expect(() => assertApplyScope({ ...base, only: ['anna'] })).not.toThrow();
    expect(() => assertApplyScope({ ...base, only: ['anna'], allConfirmed: true })).toThrow(/choose one/);
  });
});

describe('assertCutoverScope', () => {
  it('tick schedulera (maintenance) pomija bramkę', () => {
    expect(() => assertCutoverScope({ dryRun: false, maintenance: true })).not.toThrow();
  });
  it('bierze denylistę z configu', () => {
    expect(() => assertCutoverScope({ dryRun: false, allConfirmed: true, config: { cutoverExclude: ['tata'] } })).not.toThrow();
    expect(() => assertCutoverScope({ dryRun: false, allConfirmed: true, config: {} })).toThrow(CutoverScopeError);
  });
});

describe('exitCodeAfterCutover i hostOnDomain', () => {
  it('kod 1 tylko gdy errors > 0', () => {
    expect(exitCodeAfterCutover({ errors: 0 })).toBe(0);
    expect(exitCodeAfterCutover({ errors: 2 })).toBe(1);
  });
  it('hostOnDomain nie daje się oszukać domeną o podobnym końcu', () => {
    expect(hostOnDomain('anna.glucarehub.com', 'glucarehub.com')).toBe(true);
    expect(hostOnDomain('glucarehub.com', 'glucarehub.com')).toBe(true);
    expect(hostOnDomain('evilglucarehub.com', 'glucarehub.com')).toBe(false);
    expect(hostOnDomain('anna.glucarehub.com.evil.io', 'glucarehub.com')).toBe(false);
    expect(hostOnDomain('anna.glucarehub.com', '')).toBe(false);
  });
});
