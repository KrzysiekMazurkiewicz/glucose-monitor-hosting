#!/usr/bin/env bash
# 00: wgranie kopii commita z gita na QNAP-a (git archive) do NOWEGO katalogu i weryfikacja SHA-256 KAŻDEGO pliku względem drzewa gita.
# Nic nie nadpisuje (mkdir bez -p). Na QNAP-ie powstaje $BASE/release-<sha>/ (backend/ w środku), z którego buduje 03-budowa-obrazow.sh.
#
# Użycie (z katalogu repo, ssh po kluczu bez hasła):
#   QNAP=krzymaz@192.168.68.140 backend/deploy/release/00-wgraj-kopie.sh <ref>     # np. origin/main albo SHA commita; bez refa: kod 2
# Ref jest wymagany: dawny domyślny `origin/claude/release-candidate` wgrywał po cichu stary commit, gdy wdrażany był main.
# Zmienne: QNAP (wymagana), BASE (katalog roboczy na QNAP-ie, domyślnie /share/Container/glucohost-test).
set -euo pipefail

QNAP="${QNAP:?ustaw QNAP=użytkownik@adres}"
[ "$#" -ge 1 ] && [ -n "$1" ] || { echo "Podaj ref do wgrania, np.: QNAP=... $0 origin/main  (albo SHA commita)" >&2; exit 2; }
REF="$1"
BASE="${BASE:-/share/Container/glucohost-test}"
git rev-parse --verify -q "$REF^{commit}" >/dev/null || { echo "Brak refa: $REF (zrób najpierw: git fetch origin)" >&2; exit 2; }
SHA="$(git rev-parse --short=7 "$REF^{commit}")"
DIR="$BASE/release-$SHA"
if command -v shasum >/dev/null 2>&1; then SHA256=(shasum -a 256); else SHA256=(sha256sum); fi
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
rssh() { ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 "$QNAP" "$@"; }

echo "ref $REF = commit $(git rev-parse "$REF^{commit}")"
mkdir -p "$TMP/src"
git archive --format=tar "$REF" | tar -x -C "$TMP/src"
( cd "$TMP/src" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 "${SHA256[@]}" | LC_ALL=C sort ) > "$TMP/local.sha"
echo "plików w drzewie gita: $(wc -l < "$TMP/local.sha" | tr -d ' ')"

git archive --format=tar "$REF" \
  | rssh "set -e; mkdir '$DIR'; cd '$DIR'; tar -xf -; find . -type f | LC_ALL=C sort | while read -r f; do sha256sum \"\$f\"; done" \
  | LC_ALL=C sort > "$TMP/remote.sha"

if diff -q "$TMP/local.sha" "$TMP/remote.sha" >/dev/null; then
  echo "ZGODNOŚĆ: wszystkie sumy SHA-256 identyczne ($(wc -l < "$TMP/remote.sha" | tr -d ' ') plików)"
else
  echo "ROZBIEŻNOŚĆ kopii na QNAP-ie:"; diff "$TMP/local.sha" "$TMP/remote.sha" | head -10; exit 1
fi
echo "Kopia: $DIR   (backend: $DIR/backend)   SHA=$SHA"
