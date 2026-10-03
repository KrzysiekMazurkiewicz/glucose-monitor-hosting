import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Semver (z pre-release), jak w `backend/package.json`. */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/**
 * Etykieta środowiska do publicznego JSON. Krótka nazwa (`development`, `staging`, `production`).
 * Kropka, ukośnik, spacja albo fragment wyglądający jak sekret → `unknown` (nie zwracamy hostów, ścieżek ani kluczy).
 */
const ENV_LABEL = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const SECRETISH = /secret|password|token|passwd|postgres|mongodb|redis:|sk_|whsec_|eyJ/i;

export function publicEnvLabel(env: string): string {
  if (!ENV_LABEL.test(env) || SECRETISH.test(env)) return 'unknown';
  return env;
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
