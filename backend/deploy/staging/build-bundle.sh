#!/usr/bin/env bash
# Paczka stagingu dla NAS-a bez git i node: glucohost-staging-<sha12>.tgz z commita SHA (domyślnie HEAD) w KATALOGU (domyślnie bieżący).
# W środku: backend/ = `git archive SHA backend`, front z build-front.sh tego commita w backend/deploy/staging/web, BUILD_INFO.json (bez czasu ściany), SHA256SUMS.
# Obok paczki: <paczka>.sha256 (suma archiwum) i <paczka>.built-at (czas ściany, poza archiwum i poza SHA256SUMS).
# Dwa buildy tego samego commita dają ten sam SHA-256 paczki. Buduje ją workflow .github/workflows/staging-bundle.yml (README-STAGING.md → „Paczka z GitHub Actions”).
# Lokalnie: Linux (GNU tar, sha256sum) i Node w wersji NODE_VERSION z .github/workflows/ci.yml.
# Pole ci w BUILD_INFO.json (CI_RUN_ID, CI_RUN_ATTEMPT, CI_RUN_URL, CI_EVENT, CI_HEAD_BRANCH, CI_CONCLUSION) ustawia tylko workflow po
# .github/scripts/staging-bundle-ci-gate.sh; bez nich ci = null, czyli paczka nie do wdrożenia.
#   backend/deploy/staging/build-bundle.sh [SHA] [KATALOG]
set -euo pipefail
die() { echo "BŁĄD: $*" >&2; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=bundle-tar.sh
source "$HERE/bundle-tar.sh"
ROOT="$(git -C "$HERE" rev-parse --show-toplevel)"
SHA="$(git -C "$ROOT" rev-parse --verify "${1:-HEAD}^{commit}")"
SHORT="${SHA:0:12}"
NAME="glucohost-staging-$SHORT.tgz"
OUT="${2:-$PWD}"; mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"
LC_ALL=C tar --version 2>/dev/null | grep -q 'GNU tar' || die "potrzebny GNU tar"
command -v node >/dev/null && command -v npm >/dev/null && command -v sha256sum >/dev/null || die "potrzebne node, npm i sha256sum"

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
STAGE="$WORK/bundle"; SRC="$WORK/src"; mkdir -p "$STAGE" "$SRC"
git -C "$ROOT" archive --format=tar "$SHA" backend | tar -x -C "$STAGE"
git -C "$ROOT" archive --format=tar "$SHA" app | tar -x -C "$SRC"
STAGING="$STAGE/backend/deploy/staging"
[ -x "$STAGING/build-front.sh" ] || die "brak backend/deploy/staging/build-front.sh w $SHA"
grep -q 'VITE_API_MODE=http' "$STAGING/build-front.sh" && grep -Eq 'VITE_API_BASE_URL=([[:space:]]|$)' "$STAGING/build-front.sh" \
  || die "build-front.sh w $SHA nie buduje frontu z VITE_API_MODE=http i pustym VITE_API_BASE_URL (ten sam origin)"
[ ! -e "$STAGING/web" ] || die "backend/deploy/staging/web jest w repozytorium"
COMMIT_EPOCH="$(git -C "$ROOT" show -s --format=%ct "$SHA")"
export SOURCE_DATE_EPOCH="$COMMIT_EPOCH" TZ=UTC
umask 022

# Bez VITE_* z otoczenia: VITE_ALLOW_MOCK_BUILD=true wyłącza strażnika mock API (app/src/lib/buildGuard.ts).
while IFS= read -r v; do unset "$v"; done < <(compgen -e | grep '^VITE_' || true)
APP_DIR="$SRC/app" "$STAGING/build-front.sh" 2>&1 | tee "$WORK/front.log"
[ -f "$STAGING/web/index.html" ] || die "build-front.sh nie zostawił web/index.html"
ENTRY="$(grep -o 'assets/index-[^"]*\.js' "$STAGING/web/index.html" | head -1)"
[ -n "$ENTRY" ] && [ -f "$STAGING/web/$ENTRY" ] || die "web/index.html nie wskazuje istniejącego assets/index-*.js"
HOSTS="$(sed -n 's/^Front zbudowany w .* (adresy instancji: \(.*\))$/\1/p' "$WORK/front.log" | tail -1)"

# Strażnik musi działać w tym commicie: puste VITE_API_MODE (wygrywa z plikami .env*) ma zatrzymać build, zanim coś zapisze.
if (cd "$SRC/app" && VITE_API_MODE='' VITE_ALLOW_MOCK_BUILD='' npx vite build --outDir "$WORK/guard-check" --emptyOutDir) > "$WORK/guard.log" 2>&1; then
  die "vite build bez VITE_API_MODE=http przeszedł: strażnik mock API nie działa w $SHA"
fi
grep -q 'VITE_API_MODE' "$WORK/guard.log" && [ ! -e "$WORK/guard-check/index.html" ] \
  || { cat "$WORK/guard.log" >&2; die "vite build bez VITE_API_MODE=http padł, ale nie na strażniku mock API"; }
echo "Strażnik mock API działa (build bez VITE_API_MODE=http zatrzymany)"
if grep -rlF -e createMockBundle -e gh-mock-db "$STAGING/web"; then die "front zawiera mock API (pliki wyżej)"; fi

# Front jest zbudowany w środowisku użytkownika; kontrole i pakowanie niżej nie mogą zależeć od lokalizacji.
export LC_ALL=C
if [ -n "${CI_RUN_ID:-}" ]; then
  [ "${CI_CONCLUSION:-}" = success ] && [ "${CI_EVENT:-}" = push ] && [ "${CI_HEAD_BRANCH:-}" = main ] \
    || die "CI_RUN_ID=$CI_RUN_ID bez zielonego CI z pusha na main (CI_CONCLUSION/CI_EVENT/CI_HEAD_BRANCH)"
fi
BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
COMMIT_DATE="$(date -u -d "@$COMMIT_EPOCH" +%Y-%m-%dT%H:%M:%SZ)"
# Czas ściany nie wchodzi do procesu, który pisze BUILD_INFO.json (inaczej SHA256SUMS zależy od zegara).
BI_NAME="$NAME" BI_SHA="$SHA" BI_SHORT="$SHORT" BI_ENTRY="$ENTRY" BI_HOSTS="$HOSTS" \
BI_COMMIT_DATE="$COMMIT_DATE" BI_NPM="$(npm --version)" BI_BUILT_AT_FILE="$NAME.built-at" \
node > "$STAGE/BUILD_INFO.json" <<'EOF'
const e = process.env;
const num = (v) => (v ? Number(v) : null);
const info = {
  schemaVersion: 2,
  bundle: e.BI_NAME,
  commit: e.BI_SHA,
  commitShort: e.BI_SHORT,
  commitDate: e.BI_COMMIT_DATE,
  builtAtFile: e.BI_BUILT_AT_FILE,
  node: process.version,
  npm: e.BI_NPM,
  appEnv: { APP_COMMIT: e.BI_SHA, APP_BUILT_AT: null },
  front: {
    dir: 'backend/deploy/staging/web',
    builtWith: 'backend/deploy/staging/build-front.sh',
    VITE_API_MODE: 'http',
    VITE_API_BASE_URL: '',
    entry: e.BI_ENTRY,
    instanceHosts: e.BI_HOSTS || null,
  },
  source: { method: 'git archive', paths: ['backend'] },
  repository: e.GITHUB_REPOSITORY || null,
  workflowRun: e.GITHUB_RUN_ID
    ? {
        id: num(e.GITHUB_RUN_ID),
        attempt: num(e.GITHUB_RUN_ATTEMPT),
        event: e.GITHUB_EVENT_NAME,
        url: `${e.GITHUB_SERVER_URL}/${e.GITHUB_REPOSITORY}/actions/runs/${e.GITHUB_RUN_ID}`,
      }
    : null,
  ci: e.CI_RUN_ID
    ? {
        workflow: '.github/workflows/ci.yml',
        runId: num(e.CI_RUN_ID),
        attempt: num(e.CI_RUN_ATTEMPT),
        url: e.CI_RUN_URL,
        event: e.CI_EVENT,
        headBranch: e.CI_HEAD_BRANCH,
        conclusion: e.CI_CONCLUSION,
      }
    : null,
};
process.stdout.write(`${JSON.stringify(info, null, 2)}\n`);
EOF

BAD="$(cd "$STAGE" && find . \( -name node_modules -o -name .git -o \( -name '.env*' ! -name '*.example' \) -o -name '*.pem' -o -name '*.key' \
  -o -name '*.p12' -o -name '*.pfx' -o -name '*.jks' -o -name '*.keystore' -o -name 'id_rsa*' -o -name 'id_ed25519*' -o -name .npmrc -o -name .netrc \
  -o -name '*.bak*' -o -name '*.tgz' -o -name '*.sql.gz' -o -name '*.dump' -o -name backups -o -name secrets \) -print)"
[ -z "$BAD" ] || { printf '%s\n' "$BAD" >&2; die "zakazane pliki w paczce (wyżej)"; }
[ -z "$(cd "$STAGE" && find . ! -type f ! -type d)" ] || die "paczka zawiera dowiązania albo pliki specjalne"
# Tylko nazwy plików: treść znaleziska nie może trafić do logu.
if grep -rlIE -e '^-----BEGIN [A-Z ]*PRIVATE KEY-----$' -e '\b(sk|rk)_(live|test)_[0-9A-Za-z]{24,}' -e '\bwhsec_[0-9A-Za-z+/=]{24,}' \
  -e '\bgh[pousr]_[0-9A-Za-z]{36,}' -e '\bgithub_pat_[0-9A-Za-z_]{40,}' -e '\bAKIA[0-9A-Z]{16}\b' -e '\bxox[abprs]-[0-9A-Za-z-]{20,}' "$STAGE"; then
  die "pliki wyżej zawierają coś, co wygląda na sekret"
fi

(cd "$STAGE" && find . -type f -printf '%P\0' | LC_ALL=C sort -z | xargs -0 sha256sum) > "$WORK/SHA256SUMS"
mv "$WORK/SHA256SUMS" "$STAGE/SHA256SUMS"
pack_staging_tgz "$STAGE" "$OUT/$NAME" "$COMMIT_EPOCH"
printf '%s\n' "$BUILT_AT" > "$OUT/$NAME.built-at"
(cd "$OUT" && sha256sum "$NAME" > "$NAME.sha256")

# Kontrola gotowej paczki: układ, sumy i backend/ bajt w bajt jak git archive (jedyna różnica to web/)
V="$WORK/verify"; mkdir -p "$V/bundle" "$V/git"
tar -xzf "$OUT/$NAME" -C "$V/bundle"
[ "$(find "$V/bundle" -mindepth 1 -maxdepth 1 -printf '%P\n' | LC_ALL=C sort | tr '\n' ' ')" = "BUILD_INFO.json SHA256SUMS backend " ] || die "nieoczekiwany układ paczki"
grep -qx "$BUILT_AT" "$OUT/$NAME.built-at" || die "plik znacznika czasu"
node - "$V/bundle/BUILD_INFO.json" "$BUILT_AT" "$NAME.built-at" <<'EOF'
const fs = require('fs');
const info = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const stamp = process.argv[3];
const file = process.argv[4];
if (info.schemaVersion !== 2) { console.error('schemaVersion'); process.exit(1); }
if (Object.hasOwn(info, 'builtAt')) { console.error('BUILD_INFO.json ma pole builtAt'); process.exit(1); }
if (info.appEnv.APP_BUILT_AT !== null) { console.error('APP_BUILT_AT ma być null w archiwum'); process.exit(1); }
if (info.builtAtFile !== file) { console.error('builtAtFile'); process.exit(1); }
if (JSON.stringify(info).includes(stamp)) { console.error('znacznik czasu jest w BUILD_INFO.json'); process.exit(1); }
EOF
if [[ "$BUILT_AT" != "$COMMIT_DATE" ]] && grep -R -F -a -q "$BUILT_AT" "$V/bundle"; then
  die "builtAt jest w archiwum objętym SHA256SUMS"
fi
(cd "$V/bundle" && sha256sum --quiet --strict -c SHA256SUMS) || die "SHA256SUMS nie zgadza się z plikami"
[ "$(wc -l < "$V/bundle/SHA256SUMS")" -eq "$(cd "$V/bundle" && find . -type f ! -path ./SHA256SUMS | wc -l)" ] || die "SHA256SUMS nie obejmuje wszystkich plików"
git -C "$ROOT" archive --format=tar "$SHA" backend | tar -x -C "$V/git"
[ -f "$V/bundle/backend/deploy/staging/web/index.html" ] || die "paczka nie ma backend/deploy/staging/web/index.html"
mv "$V/bundle/backend/deploy/staging/web" "$V/web"
diff -r "$V/git/backend" "$V/bundle/backend" >&2 || die "backend/ (bez web/) różni się od git archive $SHA"

TGZ_SHA256="$(cut -d' ' -f1 "$OUT/$NAME.sha256")"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  { echo "sha=$SHA"; echo "short=$SHORT"; echo "file=$NAME"; echo "sha256=$TGZ_SHA256"; echo "built_at=$BUILT_AT"
    echo "node=$(node --version)"; echo "entry=$ENTRY"; echo "files=$(wc -l < "$V/bundle/SHA256SUMS")"; } >> "$GITHUB_OUTPUT"
fi
echo "Paczka: $OUT/$NAME ($(du -h "$OUT/$NAME" | cut -f1), $(wc -l < "$V/bundle/SHA256SUMS") plików, sha256 $TGZ_SHA256)"
echo "Commit $SHA, zbudowano $BUILT_AT, Node $(node --version), front $ENTRY"
