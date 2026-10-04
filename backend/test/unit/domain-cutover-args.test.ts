import { describe, expect, it } from 'vitest';
import { parseCutoverArgs } from '../../src/services/domain-cutover.js';

describe('parseCutoverArgs', () => {
  it('bez flag: migracja w dry-run', () => {
    expect(parseCutoverArgs([])).toEqual({ action: 'migrate', dryRun: true, help: false, except: [], renotify: false });
  });
  it('--apply zapisuje; --dry-run wygrywa z --apply', () => {
    expect(parseCutoverArgs(['--apply'])).toMatchObject({ action: 'migrate', dryRun: false });
    expect(parseCutoverArgs(['--apply', '--dry-run'])).toMatchObject({ dryRun: true });
    expect(parseCutoverArgs(['--notify', '--apply'])).toEqual({ action: 'notify', dryRun: false, help: false, except: [], renotify: false });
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
});
