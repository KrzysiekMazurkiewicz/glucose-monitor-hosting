import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { checkStartEnv, parseEnvLines } from '../../src/start-check.js';

/*
 * Sprawdzenie na sucho w kroku 05 wydania (wdrożenie 8.10.2026: nowe API odmówiło startu na regule MONGO_ADMIN_URI i strona przez 7 minut zwracała 502):
 * kod nowego obrazu ocenia reguły startu na env działającego kontenera, zanim cokolwiek zostanie odtworzone.
 */
const backend = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

/** env kontenera api jak z `docker exec … env`: bez MONGO_ADMIN_URI (compose daje ją tylko orchestratorowi) */
const apiEnv = {
  NODE_ENV: 'production', DATABASE_URL: 'postgres://glucohost:TOPSECRETVALUE1@postgres:5432/glucohost', JWT_SECRET: 'j'.repeat(48), ENCRYPTION_KEY: generateKeyB64(),
  APP_URL: 'https://app.example.com', CORS_ORIGIN: 'https://app.example.com', BASE_DOMAIN: 'ns.example.com', TRAEFIK_MODE: 'file', FREE_PLAN_ONLY_TEST_MODE: 'true',
  RESEND_API_KEY: 're_TOPSECRETVALUE2', REDIS_URL: 'redis://:TOPSECRETVALUE3@redis:6379', NS_IMAGE: 'nightscout/cgm-remote-monitor:15.0.8',
  HOSTNAME: 'a1b2c3', PATH: '/usr/local/bin:/usr/bin', HOME: '/home/node',
};
const asEnvOutput = (env: Record<string, string>) => Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';

describe('checkStartEnv (krok 05: reguły startu nowego obrazu na env działającego kontenera)', () => {
  it('env kontenera api bez MONGO_ADMIN_URI: API wystartuje, orchestrator z tym samym env – nie (z nazwą zmiennej, bez wartości)', () => {
    expect(checkStartEnv(apiEnv, 'api')).toEqual({ code: 0, lines: ['api: start rules OK'] });
    const orch = checkStartEnv(apiEnv, 'orchestrator');
    expect(orch.code).toBe(1);
    expect(orch.lines).toEqual([expect.stringMatching(/^refuse: MONGO_ADMIN_URI has no user and password/), 'orchestrator: would refuse to start']);
    const withMongo = { ...apiEnv, MONGO_ADMIN_URI: 'mongodb://mongoadmin:TOPSECRETVALUE4@mongo:27017/?authSource=admin' };
    expect(checkStartEnv(withMongo, 'orchestrator')).toEqual({ code: 0, lines: ['orchestrator: start rules OK'] });
    const bad = checkStartEnv({ ...withMongo, RESEND_API_KEY: '', REDIS_URL: 'redis://redis:6379' }, 'api');
    expect(bad.code).toBe(1);
    expect(bad.lines.join('\n')).toMatch(/RESEND_API_KEY[\s\S]*REDIS_URL/);
    for (const r of [orch, bad]) expect(r.lines.join('\n')).not.toMatch(/TOPSECRETVALUE|re_TOP/);
  });

  it('env nie do oceny: pusty (nieudany docker exec) albo nie produkcyjny – kod 2, nie „OK”; błąd wczytania podaje tylko nazwę pola', () => {
    expect(checkStartEnv({}, 'api').code).toBe(2);
    expect(checkStartEnv({ ...apiEnv, NODE_ENV: 'development' }, 'api').code).toBe(2);
    const invalid = checkStartEnv({ ...apiEnv, DELETION_WARNING_DAYS: '99999' }, 'api');
    expect(invalid).toEqual({ code: 2, lines: ['config cannot be loaded: DELETION_WARNING_DAYS'] });
  });

  it('parseEnvLines: wartość może zawierać „=”, puste linie i śmieci pomijane', () => {
    expect(parseEnvLines('A=1\nURL=postgres://u:p@h/db?x=y\n\nnoequals\n=bez-nazwy\nEMPTY=\n')).toEqual({ A: '1', URL: 'postgres://u:p@h/db?x=y', EMPTY: '' });
  });

  it('skrypt czyta env ze stdin i zwraca kod wyjścia (0 / 1 / 2)', () => {
    const run = (role: string, input: string) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/check-production-config.ts', role], { cwd: backend, input, encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
    const ok = run('api', asEnvOutput(apiEnv));
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('api: start rules OK');
    const refused = run('orchestrator', asEnvOutput(apiEnv));
    expect(refused.status).toBe(1);
    expect(refused.stdout).toMatch(/refuse: MONGO_ADMIN_URI/);
    expect(refused.stdout).not.toMatch(/TOPSECRETVALUE/);
    expect(run('api', '').status).toBe(2);
    expect(run('worker', asEnvOutput(apiEnv)).status).toBe(2);
  });

  it('05-wdrozenie.sh: sprawdzenie na sucho po bezpieczniku dryfu, a przed zmianą tagów i odtworzeniem', () => {
    const s = read('deploy/release/05-wdrozenie.sh');
    const drift = s.indexOf("grep -q 'Recreate'");
    const dry = s.indexOf('dist/scripts/check-production-config.js');
    const tag = s.indexOf('docker tag glucohost-backend:cand-$SHA');
    const up = s.indexOf('$DC up -d --no-deps api orchestrator 2>&1');
    expect(drift).toBeGreaterThan(0);
    expect(dry).toBeGreaterThan(drift);
    expect(tag).toBeGreaterThan(dry);
    expect(up).toBeGreaterThan(tag);
    expect(s).toMatch(/docker exec glucohost-staging-\$svc-1 env \| docker run --rm -i --network none --entrypoint node "\$img:cand-\$SHA" dist\/scripts\/check-production-config\.js "\$svc"/);
    expect(existsSync(new URL('../../scripts/check-production-config.ts', import.meta.url))).toBe(true);
    // obraz ma dist/scripts: build obejmuje scripts, a oba Dockerfile kopiują je do etapu budowy
    expect(JSON.parse(read('tsconfig.build.json')).include).toContain('scripts');
    for (const f of ['deploy/staging/Dockerfile', 'Dockerfile.orchestrator']) expect(read(f)).toMatch(/COPY scripts \.\/scripts/);
  });
});
