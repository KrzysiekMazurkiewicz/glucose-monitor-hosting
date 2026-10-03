#!/usr/bin/env bash
# Bramka paczki stagingu: paczka powstaje tylko dla SHA, którego przebieg CI (.github/workflows/ci.yml, push na main w tym repozytorium)
# ma teraz stan completed/success; przy ponowionym CI liczy się ostatnia próba. Kod 1 = dla tego SHA nie ma paczki.
#   staging-bundle-ci-gate.sh SHA [CI_RUN_ID]    bez CI_RUN_ID: najnowszy przebieg CI z pusha na main dla SHA
# Wymaga gh (GH_TOKEN z actions: read), jq i GITHUB_REPOSITORY. Sprawdzone pola ci_* idą na stdout i do GITHUB_OUTPUT.
set -euo pipefail
die() { echo "::error::Brak paczki: $*" >&2; exit 1; }
SHA="${1:-}"
RUN_ID="${2:-}"
REPO="${GITHUB_REPOSITORY:?ustaw GITHUB_REPOSITORY (owner/repo)}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || die "SHA musi mieć 40 małych znaków hex: '$SHA'"
if [ -z "$RUN_ID" ]; then
  RUN_ID="$(gh api "repos/$REPO/actions/workflows/ci.yml/runs?head_sha=$SHA&event=push&branch=main&per_page=1" --jq '.workflow_runs[0].id // empty')" \
    || die "nie można odczytać przebiegów CI dla $SHA"
  [ -n "$RUN_ID" ] || die "nie ma przebiegu CI z pusha na main dla $SHA"
fi
[[ "$RUN_ID" =~ ^[0-9]+$ ]] || die "zły numer przebiegu CI: '$RUN_ID'"
RUN="$(gh api "repos/$REPO/actions/runs/$RUN_ID")" || die "nie można odczytać przebiegu CI $RUN_ID"
f() { jq -r "$1 // \"\"" <<<"$RUN"; }
[ "$(f .path)" = .github/workflows/ci.yml ] || die "przebieg $RUN_ID to '$(f .path)', nie .github/workflows/ci.yml"
[ "$(f .head_sha)" = "$SHA" ] || die "przebieg CI $RUN_ID dotyczy '$(f .head_sha)', nie $SHA"
[ "$(f .head_repository.full_name)" = "$REPO" ] || die "przebieg CI $RUN_ID pochodzi z '$(f .head_repository.full_name)'"
[ "$(f .event)" = push ] && [ "$(f .head_branch)" = main ] || die "przebieg CI $RUN_ID to '$(f .event)' na '$(f .head_branch)', nie push na main"
[ "$(f .status)" = completed ] && [ "$(f .conclusion)" = success ] || die "CI $RUN_ID dla $SHA ma stan $(f .status)/$(f .conclusion)"

out() { echo "$1=$2"; [ -z "${GITHUB_OUTPUT:-}" ] || echo "$1=$2" >> "$GITHUB_OUTPUT"; }
out ci_run_id "$RUN_ID"
out ci_run_attempt "$(f .run_attempt)"
out ci_run_url "$(f .html_url)"
out ci_event push
out ci_head_branch main
out ci_conclusion success
