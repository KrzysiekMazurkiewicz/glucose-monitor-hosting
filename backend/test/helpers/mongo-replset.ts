import { readFileSync } from 'node:fs';
import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';

/*
 * Real mongod for the change-stream tests (mongodb-memory-server, devDependency). The version is pinned in package.json
 * (`config.mongodbMemoryServer.version`, the same 7.0.x as the mongo image of the stack); the binary is downloaded on first use into the
 * user's cache (~70 MB; the postinstall download is switched off, so building the production images does not fetch it).
 * MongoDB publishes no Linux arm64 build for Debian: on Debian arm64 (node:24-bookworm-slim in Docker Desktop on Apple silicon) the
 * Ubuntu 22.04 build is used, which runs there (glibc 2.36, OpenSSL 3; libcurl4 comes with the test image, ops/test/qnap-integration.sh).
 */
function useUbuntuBuildOnDebianArm64(): void {
  if (process.env.MONGOMS_DISTRO || process.platform !== 'linux' || process.arch !== 'arm64') return;
  let osRelease = '';
  try {
    osRelease = readFileSync('/etc/os-release', 'utf8');
  } catch {
    return;
  }
  if (/^ID=debian$/m.test(osRelease)) process.env.MONGOMS_DISTRO = 'ubuntu-22.04';
}

/** downloading the binary the first time can take a while on a slow line */
export const MONGOD_START_TIMEOUT_MS = 300_000;

/** one-member replica set (change streams need a replica set), small cache like the stack's mongod */
export async function startReplSet(): Promise<MongoMemoryReplSet> {
  useUbuntuBuildOnDebianArm64();
  return MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger', name: 'rs0', args: ['--wiredTigerCacheSizeGB', '0.25'] },
  });
}

/** standalone mongod (no --replSet), as the stack runs today */
export async function startStandalone(): Promise<MongoMemoryServer> {
  useUbuntuBuildOnDebianArm64();
  return MongoMemoryServer.create({ instance: { storageEngine: 'wiredTiger', args: ['--wiredTigerCacheSizeGB', '0.25'] } });
}

/** waits until `check` returns a truthy value (checked every 20 ms) */
export async function waitFor<T>(check: () => T | Promise<T>, timeoutMs = 5_000, what = 'condition'): Promise<NonNullable<T>> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v) return v as NonNullable<T>;
    if (Date.now() > until) throw new Error(`timeout after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
