import type { CgmCloud, CgmCloudKind, CgmProbeResult } from '../ports.js';

/**
 * Atrapa chmur producentów: hasło `good-password` przechodzi, inne = bad_credentials. Testy mogą ustawić wynik na login
 * (`results.set(username, …)`) – np. `{ ok: false, error: 'terms' }` dla nowego regulaminu Abbotta.
 */
export class FakeCgmCloud implements CgmCloud {
  readonly results = new Map<string, CgmProbeResult>();
  readonly calls: { kind: CgmCloudKind; region: string; username: string }[] = [];

  async probe(kind: CgmCloudKind, c: { region: string; username: string; password: string }): Promise<CgmProbeResult> {
    this.calls.push({ kind, region: c.region, username: c.username });
    const set = this.results.get(c.username);
    if (set) return set;
    return c.password === 'good-password' ? { ok: true, patients: 1 } : { ok: false, error: 'bad_credentials' };
  }
}
