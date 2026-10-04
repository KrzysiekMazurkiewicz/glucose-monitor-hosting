#!/usr/bin/env bash
# 07: front na stagingu. Buduje front LOKALNIE (Node 24+, w klonie repo na wydaniu) i wgrywa go do ISTNIEJĄCEGO katalogu web/ na QNAP-ie
# (kontener web trzyma inode tego katalogu, więc nie wolno go podmieniać). Kolejność bezpieczna dla użytkowników: kopia web.bak-front-<znacznik>,
# najpierw nowe pliki (assets/, favicon), index.html na końcu, potem usunięcie tylko przestarzałych plików z assets/.
#
# Użycie (z katalogu repo, ssh po kluczu bez hasła):
#   QNAP=krzymaz@192.168.68.140 backend/deploy/release/07-front.sh staging    # adresy instancji <nazwa>-gh.xyz-365.com (dzisiejszy układ)
#   QNAP=krzymaz@192.168.68.140 backend/deploy/release/07-front.sh cutover    # adresy instancji <nazwa>.glucarehub.com (dopiero przy cutoverze)
# Zmienne: QNAP (wymagana), STACK (katalog stosu na QNAP-ie), CHECK_URL (adres frontu stosu staging do sprawdzenia, domyślnie http://192.168.68.140:8089/; port 8088 to osobny kontener glucohost-preview).
set -euo pipefail

MODE="${1:-staging}"
QNAP="${QNAP:?ustaw QNAP=użytkownik@adres}"
STACK="${STACK:-/share/Container/glucohost-staging/backend/deploy/staging}"
CHECK_URL="${CHECK_URL:-http://192.168.68.140:8089/}"
HERE="$(cd "$(dirname "$0")" && pwd)"
STAGING_DIR="$HERE/../staging"
TS="$(date +%m%d-%H%M)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
rssh() { ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 "$QNAP" "$@"; }

case "$MODE" in
  staging) BUILD_ENV=() ;;
  cutover) BUILD_ENV=(INSTANCE_BASE_DOMAIN=glucarehub.com INSTANCE_HOST_SUFFIX=) ;;
  *) echo "Tryb: staging albo cutover" >&2; exit 2 ;;
esac

echo "=== 1/6 budowa frontu (tryb $MODE) w $STAGING_DIR/web"
( cd "$STAGING_DIR" && env ${BUILD_ENV[@]+"${BUILD_ENV[@]}"} ./build-front.sh )
WEB="$STAGING_DIR/web"
[ -f "$WEB/index.html" ] && [ -d "$WEB/assets" ] || { echo "Brak index.html albo assets/ po budowie" >&2; exit 1; }
( cd "$WEB" && find . -type f | LC_ALL=C sort ) > "$TMP/nowe.lista"
echo "plików w nowym froncie: $(wc -l < "$TMP/nowe.lista" | tr -d ' ')"

echo "=== 2/6 kopia obecnego web/ na QNAP-ie: web.bak-front-$TS"
rssh "cd '$STACK' && [ -d web ] && cp -a web 'web.bak-front-$TS' && echo OK"

echo "=== 3/6 nowe pliki (bez index.html)"
( cd "$WEB" && COPYFILE_DISABLE=1 tar -cf - $(find . -type f ! -name index.html | sed 's#^\./##' | LC_ALL=C sort) ) | rssh "tar -C '$STACK/web' -xf -"

echo "=== 4/6 index.html jako ostatni"
( cd "$WEB" && COPYFILE_DISABLE=1 tar -cf - index.html ) | rssh "tar -C '$STACK/web' -xf -"

echo "=== 5/6 usunięcie przestarzałych plików z assets/ (tylko te, których nie ma w nowym froncie)"
rssh "cd '$STACK/web' && find . -type f | LC_ALL=C sort" > "$TMP/stare.lista"
comm -13 "$TMP/nowe.lista" "$TMP/stare.lista" | grep '^\./assets/' > "$TMP/przestarzale.lista" || true
echo "przestarzałych: $(wc -l < "$TMP/przestarzale.lista" | tr -d ' ')"
if [ -s "$TMP/przestarzale.lista" ]; then rssh "cd '$STACK/web' && xargs rm -f" < "$TMP/przestarzale.lista"; fi

echo "=== 6/6 weryfikacja: suma index.html i tytuł strony"
L="$(shasum -a 256 "$WEB/index.html" | cut -d' ' -f1)"
R="$(rssh "sha256sum '$STACK/web/index.html'" | cut -d' ' -f1)"
[ "$L" = "$R" ] && echo "index.html: sumy zgodne" || { echo "index.html: SUMY NIEZGODNE (lokalnie $L, QNAP $R)"; exit 1; }
PAGE="$TMP/served.html"
curl -s --max-time 10 "$CHECK_URL" -o "$PAGE" || true
S="$(shasum -a 256 "$PAGE" | cut -d' ' -f1)"
[ "$S" = "$L" ] && echo "pod $CHECK_URL serwowany jest dokładnie zbudowany index.html" || { echo "UWAGA: pod $CHECK_URL serwowany jest INNY index.html (zły adres lub port, albo nginx widzi inny katalog)"; exit 1; }
grep -o '<title>[^<]*</title>' "$PAGE" || echo "(brak tytułu w odpowiedzi)"
echo "Gotowe. Kopia poprzedniego frontu: $STACK/web.bak-front-$TS (cofnięcie: skopiuj jej zawartość z powrotem do web/)."
