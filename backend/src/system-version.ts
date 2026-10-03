import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Semver (z pre-release), jak w `backend/package.json`. */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Jedyna etykieta `env` w GET /v1/version. Każda inna wartość NODE_ENV (np. localhost) → `unknown`. */
const PUBLIC_ENVS = new Set(['development', 'staging', 'production', 'test']);

export function publicEnvLabel(env: string): string {
  return PUBLIC_ENVS.has(env) ? env : 'unknown';
}

function readPackageVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, 'package.json');
    if (existsSync(candidate)) {
      const pkg = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: string; version?: unknown };
      if (pkg.name === 'glucohost-backend') {
        if (typeof pkg.version !== 'string' || !SEMVER.test(pkg.version)) {
          throw new Error(`backend/package.json version must be semver (got ${String(pkg.version)})`);
        }
        return pkg.version;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('glucohost-backend package.json not found (version source)');
}

/** Jedno źródło numeru: pole `version` w `backend/package.json`. Czytane przy starcie modułu. */
export const packageVersion: string = readPackageVersion();

export interface SystemVersion {
  version: string;
  commit: string;
  builtAt: string | null;
  env: string;
}

export function systemVersion(config: { env: string; commit: string; builtAt: string | null }): SystemVersion {
  return {
    version: packageVersion,
    commit: config.commit,
    builtAt: config.builtAt,
    env: publicEnvLabel(config.env),
  };
}
