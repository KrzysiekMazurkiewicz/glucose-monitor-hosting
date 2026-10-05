import { describe, expect, it } from 'vitest';
import { parseCutoverArgs } from '../../src/services/domain-cutover.js';

describe('parseCutoverArgs', () => {
  it('bez flag: migracja w dry-run', () => {
    expect(parseCutoverArgs([])).toEqual({ action: 'migrate', dryRun: true, help: false, except: [], only: [], allConfirmed: false, renotify: false });
  });
  it('--apply zapisuje; --dry-run wygrywa z --apply', () => {
    expect(parseCutoverArgs(['--apply'])).toMatchObject({ action: 'migrate', dryRun: false });
    expect(parseCutoverArgs(['--apply', '--dry-run'])).toMatchObject({ dryRun: true });
    expect(parseCutoverArgs(['--notify', '--apply'])).toEqual({ action: 'notify', dryRun: false, help: false, except: [], only: [], allConfirmed: false, renotify: false });
    expect(parseCutoverArgs(['--expire'])).toMatchObject({ action: 'expire', dryRun: true });
    expect(parseCutoverArgs(['--rollback', '--apply'])).toMatchObject({ action: 'rollback', dryRun: false });
  });
  it('nieznana flaga i dwie akcje naraz są odrzucane', () => {
    expect(() => parseCutoverArgs(['--force'])).toThrow(/unknown argument/);
    expect(() => parseCutoverArgs(['--rollback', '--expire'])).toThrow(/choose one/);
  });
  it('--except przyjmuje subdomeny i etykiety, --renotify to ponowienie maila', () => {
    expect(parseCutoverArgs(['--except', 'zosiam,mama', '--dry-run'])).toMatchObject({
      action: 'migrate', dryRun: true, except: ['zosiam', 'mama'], renotify: false,
    });
    expect(parseCutoverArgs(['--except=zosiam-gh', '--apply'])).toMatchObject({ except: ['zosiam-gh'], dryRun: false });
    expect(parseCutoverArgs(['--notify', '--renotify', '--apply'])).toMatchObject({ action: 'notify', renotify: true, dryRun: false });
    expect(parseCutoverArgs(['--renotify'])).toMatchObject({ action: 'notify', renotify: true, dryRun: true });
    expect(() => parseCutoverArgs(['--except'])).toThrow(/except/);
    expect(() => parseCutoverArgs(['--renotify', '--expire'])).toThrow(/choose one/);
  });
  it('--only to lista dozwolonych, --all-confirmed to całość i nie łączą się', () => {
    expect(parseCutoverArgs(['--only', 'anna,beata', '--apply'])).toMatchObject({
      dryRun: false, only: ['anna', 'beata'], allConfirmed: false,
    });
    expect(parseCutoverArgs(['--only=zosiam-gh', '--dry-run'])).toMatchObject({ only: ['zosiam-gh'], dryRun: true });
    expect(parseCutoverArgs(['--all-confirmed', '--except', 'mama', '--apply'])).toMatchObject({
      allConfirmed: true, except: ['mama'], dryRun: false, only: [],
    });
    expect(() => parseCutoverArgs(['--only'])).toThrow(/only/);
    expect(() => parseCutoverArgs(['--only', 'anna', '--all-confirmed'])).toThrow(/choose one/);
  });
});
