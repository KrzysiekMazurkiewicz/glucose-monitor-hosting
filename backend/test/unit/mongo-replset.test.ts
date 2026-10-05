import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/*
 * Mongo replica set for change streams (N3) is OPT-IN: deploying main must not switch anything. The compose overlays only add --replSet/--keyFile to the
 * unchanged base command (a drift between the two fails here), and the ops scripts never print the connection string.
 * Behaviour against a real mongo:7.0.43 container (keyfile, rs.initiate, Nightscout without replicaSet in its URI, rollback): ops/mongo/REPLSET-QNAP.md.
 */
const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const REPLSET_ARGS = ['--replSet', 'rs0', '--keyFile', '/etc/mongo-keyfile/keyfile', '--oplogSize', '1024'];

describe('compose overlays: --replSet only on purpose', () => {
  it('staging (QNAP): base `mongo` stays standalone; the overlay = base command + --replSet/--keyFile/--oplogSize, keyfile from an external volume, read-only', () => {
    const baseYml = parse(read('deploy/staging/docker-compose.yml'));
    const overlay = parse(read('deploy/staging/docker-compose.mongo-replset.yml'));
    const cmd = baseYml.services.mongo.command as string[];
    expect(cmd.join(' ')).not.toMatch(/replSet|keyFile/);
    expect(overlay.name).toBe(baseYml.name);
    expect(overlay.services.mongo.command).toEqual([...cmd, ...REPLSET_ARGS]);
    expect(overlay.services.mongo.volumes).toEqual(['mongokey:/etc/mongo-keyfile:ro']);
    expect(overlay.volumes.mongokey).toEqual({ name: 'glucohost-staging-mongokey', external: true });
    // nothing else changes: GLUCOSE_SOURCE goes to .env.testmode (env file of api AND orchestrator), the runbook recreates both together
    expect(Object.keys(overlay.services)).toEqual(['mongo']);
    // the test-mode overlay of the running stack does not know it
    expect(read('deploy/staging/docker-compose.test-mode.yml')).not.toMatch(/replSet|mongo-replset/);
  });

  it('target layout (docker-compose.yml): the same for mongo-saas', () => {
    const baseYml = parse(read('docker-compose.yml'));
    const overlay = parse(read('docker-compose.mongo-replset.yml'));
    const cmd = baseYml.services['mongo-saas'].command as string[];
    expect(cmd.join(' ')).not.toMatch(/replSet|keyFile/);
    expect(overlay.name).toBe(baseYml.name);
    expect(overlay.services['mongo-saas'].command).toEqual([...cmd, ...REPLSET_ARGS]);
    expect(overlay.services['mongo-saas'].volumes).toEqual(['mongokey:/etc/mongo-keyfile:ro']);
    expect(overlay.volumes.mongokey).toEqual({ name: 'glucohost-mongokey', external: true });
  });

  it('the release scripts (deploy of main) never load the overlay and never touch mongo', () => {
    for (const f of ['01-stan-przed.sh', '05-wdrozenie.sh', '09-rollback.sh']) {
      const s = read(`deploy/release/${f}`);
      expect(s, f).not.toMatch(/mongo-replset/);
      expect(s, f).not.toMatch(/up -d[^\n]*\bmongo\b/);
    }
  });
});

describe('ops/mongo scripts: POSIX sh for `ssh ... sh -s`, the connection string only through the environment', () => {
  for (const f of ['ops/mongo/init-replset.sh', 'ops/mongo/count-docs.sh']) {
    it(f, () => {
      const s = read(f);
      execFileSync('bash', ['--posix', '-n', new URL(`../../${f}`, import.meta.url).pathname]);
      expect(s.trimEnd().split('\n').at(-1)).toBe('main </dev/null');
      // docker exec gets the variable by name (value from the environment, not in argv); mongosh reads process.env
      expect(s).toMatch(/docker exec -e MONGO_ADMIN_URI\b(?!=)/);
      expect(s).toMatch(/process\.env\.MONGO_ADMIN_URI/);
      expect(s).not.toMatch(/(echo|printf)[^\n]*\$\{?MONGO_ADMIN_URI/);
      expect(s).not.toMatch(/mongosh[^\n]*"\$MONGO_ADMIN_URI"/);
      // error texts from the driver are scrubbed of connection strings
      expect(s).toMatch(/replace\(\/mongodb\(\\\+srv\)\?:\\\/\\\/\\S\+\/g, "mongodb:\/\/\*\*\*"\)/);
    });
  }

  it('init-replset.sh: idempotent (initiates only NotYetInitialized = 94), refuses a standalone (76) and another set name, checks the member address', () => {
    const s = read('ops/mongo/init-replset.sh');
    expect(s).toMatch(/st\.code === 76\) fail\(3,/);
    expect(s).toMatch(/st\.code !== 94\) fail\(1,/);
    expect(s).toMatch(/replSetInitiate: \{ _id: name, members: \[\{ _id: 0, host: host \}\] \}/);
    expect(s).toMatch(/hello\.setName !== name\) fail\(2,/);
    expect(s).toMatch(/!members\.includes\(host\)\) fail\(5,/);
    expect(s).toMatch(/directConnection=true/);
  });
});

describe('runbook REPLSET-QNAP.md: the next deployment keeps working, no endless waits, no password in a command line', () => {
  const runbook = read('ops/mongo/REPLSET-QNAP.md');
  const blocks = [...runbook.matchAll(/```\n([\s\S]*?)```/g)].map((m) => m[1]!);
  const commands = blocks.join('\n');

  it('.env.testmode is read by api and orchestrator: every recreate after editing it takes both, then nginx -> api like 05, then a dry run without drift', () => {
    const testMode = parse(read('deploy/staging/docker-compose.test-mode.yml'));
    for (const svc of ['api', 'orchestrator']) expect(testMode.services[svc].env_file, svc).toContain('.env.testmode');
    expect(commands).not.toMatch(/up -d --no-deps orchestrator\b/);
    const recreates = blocks.filter((b) => /^\$DC up -d --no-deps api orchestrator$/m.test(b));
    expect(recreates).toHaveLength(2); // step 9 and R1
    for (const b of recreates) {
      expect(b).toMatch(/wait_healthy glucohost-staging-api-1 \d+ && wait_healthy glucohost-staging-orchestrator-1 \d+/);
      expect(b.indexOf('nginx_check')).toBeGreaterThan(b.indexOf('$DC up -d --no-deps api orchestrator'));
      expect(b).toMatch(/\$DC --dry-run up -d --no-deps api orchestrator/);
    }
    expect(runbook).not.toMatch(/recreate only the orchestrator/i);
    // nginx_check is the same reload as the release script
    expect(read('deploy/release/05-wdrozenie.sh')).toMatch(/nginx -s reload/);
    expect(commands).toMatch(/nginx_check\(\) \{[\s\S]*?nginx -s reload/);
  });

  it('every wait for a healthy container has a time limit; the shell helpers are POSIX sh (bash 3.2 --posix on the QNAP)', () => {
    expect(commands).not.toMatch(/^\s*until /m);
    expect(commands).not.toMatch(/while true/);
    const calls = [...commands.matchAll(/wait_healthy (\S+)(?: (\S+))?/g)].filter((m) => m[1] !== '{' && !m[0].startsWith('wait_healthy()'));
    expect(calls.length).toBeGreaterThanOrEqual(5);
    for (const m of calls) expect(m[2], m[0]).toMatch(/^\d+$/);
    const setup = blocks.find((b) => b.includes('wait_healthy() {'))!;
    const dir = mkdtempSync(join(tmpdir(), 'runbook-'));
    try {
      writeFileSync(join(dir, 'setup.sh'), setup);
      execFileSync('bash', ['--posix', '-n', join(dir, 'setup.sh')]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the root password never appears in a command line: mongodump / mongorestore get it through --config=/dev/fd/3, mongosh through its environment', () => {
    expect(commands).not.toMatch(/\bmongo(sh|dump|restore)\b[^\n]*\s-p\s/);
    expect(commands).not.toMatch(/--password/);
    for (const line of commands.split('\n').filter((l) => /\bmongo(dump|restore)\b/.test(l) && /docker exec/.test(l))) expect(line).toContain('"$MONGO_TOOL"');
    expect(commands).toMatch(/--config=\/dev\/fd\/3/);
    expect(commands).toMatch(/process\.env\.MONGO_INITDB_ROOT_PASSWORD/);
  });

  it('rollback says what happens to MongoDB\'s own expiry and how a long rollback ends', () => {
    expect(runbook).toMatch(/config\.system\.sessions/);
    expect(runbook).not.toMatch(/harmless here/);
    expect(runbook).toMatch(/fresh volume/);
  });
});
