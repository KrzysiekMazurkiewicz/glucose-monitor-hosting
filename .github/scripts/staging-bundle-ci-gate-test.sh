#!/usr/bin/env bash
# Test negatywny bramki paczki stagingu (staging-bundle-ci-gate.sh): CI czerwone, anulowane, niedokończone, z PR-a albo z innego workflow => kod 1
# (brak paczki), zielone CI z pusha na main => 0. Część 1: atrapa gh z przygotowanymi przebiegami. Część 2: prawdziwe przebiegi CI repozytorium
# (gh z GH_TOKEN z actions: read, GITHUB_REPOSITORY). Uruchamia go job ci-gate-test w .github/workflows/staging-bundle.yml.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
GATE="$HERE/staging-bundle-ci-gate.sh"
REAL_REPO="${GITHUB_REPOSITORY:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"
FAILS=0

# expect 0|1 OPIS POLECENIE...
expect() {
  local want=$1 desc=$2 out got
  shift 2
  if out="$("$@" 2>&1)"; then got=0; else got=1; fi
  if [ "$got" = "$want" ]; then
    echo "ok   [$want] $desc"
  else
    echo "FAIL [oczekiwano $want, jest $got] $desc"; printf '%s\n' "$out" | sed 's/^/       /'; FAILS=$((FAILS + 1))
  fi
}

FAKE="$(mktemp -d)"; trap 'rm -rf "$FAKE"' EXIT
cat > "$FAKE/gh" <<'EOF'
#!/usr/bin/env bash
# atrapa `gh api ŚCIEŻKA [--jq WYRAŻENIE]`: lista przebiegów z $FAKE_LIST, pojedynczy przebieg z $FAKE_RUN (brak pliku = błąd API)
[ "$1" = api ] || exit 2
case "$2" in
  */actions/workflows/ci.yml/runs\?*) body="$(cat "$FAKE_LIST")" || exit 1 ;;
  */actions/runs/*) body="$(cat "$FAKE_RUN")" || exit 1 ;;
  *) exit 2 ;;
esac
if [ "${3:-}" = --jq ]; then jq -r "$4" <<<"$body"; else printf '%s\n' "$body"; fi
EOF
chmod +x "$FAKE/gh"

echo "== 1. atrapa gh"
SHA=1111111111111111111111111111111111111111
REPO=test-owner/test-repo
jq -n --arg sha "$SHA" --arg repo "$REPO" '{id: 1001, path: ".github/workflows/ci.yml", head_sha: $sha, event: "push", head_branch: "main",
  status: "completed", conclusion: "success", run_attempt: 1, html_url: "https://example.invalid/runs/1001", head_repository: {full_name: $repo}}' > "$FAKE/green.json"
echo '{"workflow_runs":[{"id":1001}]}' > "$FAKE/list.json"
echo '{"workflow_runs":[]}' > "$FAKE/empty.json"
fake_gate() { # fake_gate JQ_ZMIANA LISTA -- argumenty bramki
  local change=$1 list=$2; shift 3
  jq "$change" "$FAKE/green.json" > "$FAKE/run.json"
  PATH="$FAKE:$PATH" GITHUB_REPOSITORY=$REPO GITHUB_OUTPUT='' FAKE_RUN="$FAKE/run.json" FAKE_LIST="$FAKE/$list" "$GATE" "$@"
}
expect 0 "zielone CI z pusha na main (kontrola pozytywna)"           fake_gate . list.json -- "$SHA" 1001
for c in failure cancelled timed_out skipped action_required neutral startup_failure stale; do
  expect 1 "CI zakończone: $c"                                        fake_gate ".conclusion = \"$c\"" list.json -- "$SHA" 1001
done
expect 1 "CI w toku (in_progress, bez wyniku)"                        fake_gate '.status = "in_progress" | .conclusion = null' list.json -- "$SHA" 1001
expect 1 "CI w kolejce (queued)"                                      fake_gate '.status = "queued" | .conclusion = null' list.json -- "$SHA" 1001
expect 1 "zielone CI z pull_request"                                  fake_gate '.event = "pull_request"' list.json -- "$SHA" 1001
expect 1 "zielone CI z pusha na inną gałąź"                           fake_gate '.head_branch = "feature"' list.json -- "$SHA" 1001
expect 1 "zielone CI z innego repozytorium (fork)"                    fake_gate '.head_repository.full_name = "fork/test-repo"' list.json -- "$SHA" 1001
expect 1 "zielony przebieg innego workflow (staging-bundle.yml)"      fake_gate '.path = ".github/workflows/staging-bundle.yml"' list.json -- "$SHA" 1001
expect 1 "zielone CI innego commita"                                  fake_gate '.head_sha = "2222222222222222222222222222222222222222"' list.json -- "$SHA" 1001
expect 1 "błąd API przy odczycie przebiegu"                           env FAKE_RUN="$FAKE/brak.json" PATH="$FAKE:$PATH" GITHUB_REPOSITORY=$REPO GITHUB_OUTPUT='' FAKE_LIST="$FAKE/list.json" "$GATE" "$SHA" 1001
expect 1 "SHA skrócony"                                               fake_gate . list.json -- "${SHA:0:12}" 1001
expect 1 "SHA wielkimi literami"                                      fake_gate . list.json -- "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" 1001
expect 1 "numer przebiegu nie jest liczbą"                            fake_gate . list.json -- "$SHA" '1001;x'
expect 0 "bez numeru (dispatch): najnowsze CI zielone"                fake_gate . list.json -- "$SHA"
expect 1 "bez numeru (dispatch): najnowsze CI czerwone"               fake_gate '.conclusion = "failure"' list.json -- "$SHA"
expect 1 "bez numeru (dispatch): brak CI z pusha na main"             fake_gate . empty.json -- "$SHA"

echo "== 2. prawdziwe przebiegi CI ($REAL_REPO)"
real() { GITHUB_REPOSITORY=$REAL_REPO GITHUB_OUTPUT='' "$GATE" "$@"; }
pick() { # pick ZAPYTANIE => "id sha" najnowszego przebiegu CI
  gh api "repos/$REAL_REPO/actions/workflows/ci.yml/runs?$1&per_page=1" --jq '.workflow_runs[0] | select(.) | "\(.id) \(.head_sha)"'
}
read -r GREEN_ID GREEN_SHA <<<"$(pick 'event=push&branch=main&status=success')" || true
read -r RED_ID RED_SHA <<<"$(pick 'event=push&branch=main&status=failure')" || true
read -r CANC_ID CANC_SHA <<<"$(pick 'event=push&branch=main&status=cancelled')" || true
read -r PR_ID PR_SHA <<<"$(pick 'event=pull_request&status=success')" || true
[ -n "${GREEN_ID:-}" ] || { echo "FAIL: brak zielonego CI z pusha na main do kontroli pozytywnej"; FAILS=$((FAILS + 1)); }
[ -n "${RED_ID:-}" ] || { echo "FAIL: brak czerwonego CI z pusha na main w historii"; FAILS=$((FAILS + 1)); }
if [ -n "${GREEN_ID:-}" ]; then
  expect 0 "zielone CI $GREEN_ID (${GREEN_SHA:0:12}) z pusha na main"    real "$GREEN_SHA" "$GREEN_ID"
  expect 0 "dispatch: ${GREEN_SHA:0:12} (zielone CI)"                    real "$GREEN_SHA"
fi
if [ -n "${RED_ID:-}" ]; then
  expect 1 "czerwone CI $RED_ID (${RED_SHA:0:12}) z pusha na main"       real "$RED_SHA" "$RED_ID"
  expect 1 "dispatch: ${RED_SHA:0:12} (czerwone CI)"                     real "$RED_SHA"
  [ -z "${GREEN_ID:-}" ] || expect 1 "czerwony SHA z numerem zielonego CI $GREEN_ID"  real "$RED_SHA" "$GREEN_ID"
fi
[ -z "${CANC_ID:-}" ] || expect 1 "anulowane CI $CANC_ID (${CANC_SHA:0:12})"  real "$CANC_SHA" "$CANC_ID"
[ -z "${PR_ID:-}" ] || expect 1 "zielone CI z pull_request $PR_ID (${PR_SHA:0:12})"  real "$PR_SHA" "$PR_ID"
if [ -n "${GITHUB_RUN_ID:-}" ]; then
  THIS_SHA="$(gh api "repos/$REAL_REPO/actions/runs/$GITHUB_RUN_ID" --jq .head_sha)"
  expect 1 "ten przebieg Staging bundle $GITHUB_RUN_ID zamiast CI"       real "$THIS_SHA" "$GITHUB_RUN_ID"
fi
expect 1 "dispatch: SHA bez żadnego CI"                                  real 0000000000000000000000000000000000000000

if [ "$FAILS" -gt 0 ]; then echo "Bramka CI: $FAILS błędnych wyników"; exit 1; fi
echo "Bramka CI: wszystkie przypadki zgodne"
