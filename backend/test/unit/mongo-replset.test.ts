import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
    expect(Object.keys(overlay.services)).toEqual(['mongo']); // nothing else changes, the orchestrator env included (GLUCOSE_SOURCE goes to .env.testmode)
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
