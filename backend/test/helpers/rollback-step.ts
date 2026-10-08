import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS_DIR } from '../../src/db.js';

/*
 * backend/deploy/release/09-rollback.sh uruchamiany tak jak na QNAP-ie (`sh -s` ze skryptem na stdin) na atrapie dockera. psql idzie przez
 * `docker exec glucohost-staging-postgres-1 psql …`, a migracje obrazu przez `docker run … --entrypoint ls <obraz>:<tag> dist/migrations`,
 * więc jedna atrapa obsługuje oba odczyty. Bez flock, jq i /proc: działa natywnie na macOS.
 */

const BACKEND = fileURLToPath(new URL('../..', import.meta.url));
export const ROLLBACK_STEP = join(BACKEND, 'deploy/release/09-rollback.sh');
export const ROLLBACK_TAG = 'rollback-20261008-1200';
export const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
/** migracje repo o numerze do `n` włącznie (np. obraz rollback z wydania, które kończyło się na `n`) */
export const migrationsUpTo = (n: string) => ALL_MIGRATIONS.filter((f) => f.slice(0, 3) <= n);

// Atrapa dockera: każde wywołanie trafia do STUB_LOG; odpowiedzi z STUB_* (listy migracji: jedna nazwa na linię).
const DOCKER = `#!/bin/sh
printf '%s\\n' "docker $*" >> "\${STUB_LOG:?}"
cmd=$1; shift
case "$cmd" in
  image) [ "\${STUB_IMAGES_ABSENT:-}" = 1 ] && exit 1; exit 0 ;;
  exec)
    case "$1" in
      glucohost-staging-postgres-1)
        [ -n "\${STUB_DB:-}" ] && printf '%s\\n' "$STUB_DB"
        [ "\${STUB_PSQL_RC:-0}" = 0 ] || echo 'psql: error: connection to server on socket failed (stub)' >&2
        exit "\${STUB_PSQL_RC:-0}" ;;
    esac
    exit 0 ;;
  run)
    img=''
    for a in "$@"; do case "$a" in glucohost-*:*) img=$a ;; esac; done
    case "$img" in
      glucohost-backend:*) list=\${STUB_IMG_API:-}; rc=\${STUB_RUN_RC_API:-0} ;;
      glucohost-orchestrator:*) list=\${STUB_IMG_ORCH:-}; rc=\${STUB_RUN_RC_ORCH:-0} ;;
      *) echo "stub: unknown image" >&2; exit 125 ;;
    esac
    [ "$rc" = 0 ] || { echo "docker: Error response from daemon (stub)" >&2; exit "$rc"; }
    [ -n "$list" ] && printf '%s\\n' "$list"
    exit 0 ;;
  inspect) echo healthy; exit 0 ;;
esac
exit 0
`;

export interface RollbackRun {
  status: number | null;
  out: string;
  /** wywołania dockera w kolejności, np. `docker tag glucohost-backend:… glucohost-backend:staging` */
  docker: string[];
}

/** `db`: nazwy w schema_migrations; `api` / `orch`: zawartość dist/migrations obrazów rollback (`orch` domyślnie = `api`). */
export function runRollback(o: { db: string[]; api: string[]; orch?: string[]; env?: Record<string, string> }): RollbackRun {
  const root = mkdtempSync(join(tmpdir(), 'gh-rollback-step-'));
  const st = join(root, 'staging');
  const sd = join(root, 'deploy-state');
  const stubs = join(root, 'stubs');
  const log = join(root, 'docker.log');
  for (const d of [st, sd, stubs]) mkdirSync(d, { recursive: true });
  // katalog stosu nie jest pusty (jak na QNAP-ie): `*` rozwinięte przez powłokę dałoby nazwę pliku
  writeFileSync(join(st, 'docker-compose.yml'), 'services: {}\n');
  writeFileSync(join(sd, 'tag-rollback'), `${ROLLBACK_TAG}\n`);
  writeFileSync(join(stubs, 'docker'), DOCKER, { mode: 0o755 });
  try {
    const r = spawnSync('sh', ['-s'], {
      input: readFileSync(ROLLBACK_STEP, 'utf8'),
      encoding: 'utf8',
      timeout: 60_000,
      // bez process.env: ROLLBACK_UNSAFE_ACK z otoczenia testu nie może przeciec do skryptu
      env: {
        PATH: `${stubs}:${process.env.PATH ?? ''}`,
        HOME: root,
        ST: st,
        SD: sd,
        STUB_LOG: log,
        STUB_DB: o.db.join('\n'),
        STUB_IMG_API: o.api.join('\n'),
        STUB_IMG_ORCH: (o.orch ?? o.api).join('\n'),
        ...o.env,
      },
    });
    const docker = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.length > 0) : [];
    return { status: r.status, out: `${r.stdout}\n${r.stderr}`, docker };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** wywołania, które coś zmieniają: przestawienie tagów albo odtworzenie kontenerów */
export const changes = (r: RollbackRun) => r.docker.filter((l) => /^docker (tag|compose) /.test(l));
