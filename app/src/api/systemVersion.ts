import { ApiError, makeProblem } from './problem';
import type { SystemVersionDto } from './types';

/**
 * `GET /v1/version` → openapi `SystemVersion` (public, no session, no CSRF).
 * `builtAt` is ISO 8601 or `null` when `APP_BUILT_AT` is empty. It is never the string `unknown`.
 * `commit` is 7–12 lowercase hex characters or `unknown`. `env` is a short `NODE_ENV` label or `unknown`.
 */

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const COMMIT = /^(?:[0-9a-f]{7,12}|unknown)$/;
/** Same date-time check as the backend (`APP_BUILT_AT`). A date without a time is not accepted. */
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
/** Short environment label. A host, a path or a secret-shaped value is rejected so it is never shown. */
const ENV_LABEL = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const SECRETISH = /secret|password|token|passwd|postgres|mongodb|redis:|sk_|whsec_|eyJ/i;

function invalidVersion(): ApiError {
  return new ApiError(makeProblem('server_error', 502, 'Invalid version response'));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isSystemVersion(v: unknown): v is SystemVersionDto {
  if (!isRecord(v)) return false;
  if (typeof v.version !== 'string' || !SEMVER.test(v.version)) return false;
  if (typeof v.commit !== 'string' || !COMMIT.test(v.commit)) return false;
  if (!(v.builtAt === null || (typeof v.builtAt === 'string' && ISO_8601.test(v.builtAt) && Number.isFinite(Date.parse(v.builtAt))))) return false;
  if (typeof v.env !== 'string' || !ENV_LABEL.test(v.env) || SECRETISH.test(v.env)) return false;
  return true;
}

/** Keeps only the four contract fields. A shape the UI cannot render becomes an error (the screen shows nothing). */
export function parseSystemVersion(body: unknown): SystemVersionDto {
  if (!isSystemVersion(body)) throw invalidVersion();
  return { version: body.version, commit: body.commit, builtAt: body.builtAt, env: body.env };
}
