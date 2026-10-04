import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = fileURLToPath(new URL('../../deploy/staging/', import.meta.url));

function run(script: string): string {
  return execFileSync('bash', [script], { cwd: dir, encoding: 'utf8' });
}

describe('pakiet stagingu: adresy w zmiennych i powtarzalna suma (QA 7–8)', () => {
  it('bash -n, shellcheck, generacja set_real_ip_from i nginx -t gdy jest nginx', () => {
    const out = run('test-real-ip.sh');
    expect(out).toMatch(/OK real-ip: \d+ sprawdzeń/);
  }, 60_000);

  it('dwa pakowania tej samej treści dają ten sam SHA-256', () => {
    const out = run('test-bundle-determinism.sh');
    expect(out).toMatch(/OK determinism/);
    expect(out).toMatch(/fixture sha256 [0-9a-f]{64}/);
  });
});
