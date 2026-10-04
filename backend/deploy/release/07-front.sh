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

echo "=== 1/7 budowa frontu (tryb $MODE) w $STAGING_DIR/web"
( cd "$STAGING_DIR" && env ${BUILD_ENV[@]+"${BUILD_ENV[@]}"} ./build-front.sh )
WEB="$STAGING_DIR/web"
[ -f "$WEB/index.html" ] && [ -d "$WEB/assets" ] || { echo "Brak index.html albo assets/ po budowie" >&2; exit 1; }
( cd "$WEB" && find . -type f | LC_ALL=C sort ) > "$TMP/nowe.lista"
echo "plików w nowym froncie: $(wc -l < "$TMP/nowe.lista" | tr -d ' ')"

echo "=== 2/7 kopia obecnego web/ na QNAP-ie: web.bak-front-$TS"
rssh "cd '$STACK' && [ -d web ] && cp -a web 'web.bak-front-$TS' && echo OK"

# Bez atrybutów rozszerzonych macOS w archiwum (GNU tar na QNAP-ie ostrzega o nich przy każdym pliku).
TAROPT=(); tar --no-xattrs -cf /dev/null "$WEB/index.html" 2>/dev/null && TAROPT=(--no-xattrs)

echo "=== 3/7 nowe pliki (bez index.html)"
( cd "$WEB" && COPYFILE_DISABLE=1 tar ${TAROPT[@]+"${TAROPT[@]}"} -cf - $(find . -type f ! -name index.html | sed 's#^\./##' | LC_ALL=C sort) ) | rssh "tar -C '$STACK/web' -xf -"

echo "=== 4/7 index.html jako ostatni"
( cd "$WEB" && COPYFILE_DISABLE=1 tar ${TAROPT[@]+"${TAROPT[@]}"} -cf - index.html ) | rssh "tar -C '$STACK/web' -xf -"

echo "=== 5/7 usunięcie przestarzałych plików z assets/ (tylko te, których nie ma w nowym froncie)"
rssh "cd '$STACK/web' && find . -type f | LC_ALL=C sort" > "$TMP/stare.lista"
# comm musi porównywać w TYM SAMYM porządku co sort (LC_ALL=C). Bez tego, przy innym języku systemu, uznaje nowe pliki za przestarzałe i je kasuje
# (tak zepsuło front przy pierwszym wdrożeniu: 58 nowych plików zniknęło, strona dostała 404 na skrypty).
LC_ALL=C comm -13 "$TMP/nowe.lista" "$TMP/stare.lista" | grep '^\./assets/' > "$TMP/przestarzale.lista" || true
# Bezpiecznik: żaden plik nowej budowy nie może trafić na listę do skasowania.
if [ -s "$TMP/przestarzale.lista" ] && grep -Fxq -f "$TMP/nowe.lista" "$TMP/przestarzale.lista"; then
  echo "STOP: lista do skasowania zawiera pliki nowej budowy (błąd porównania list). Niczego nie kasuję; front ma już wszystkie nowe pliki."; exit 1
fi
echo "przestarzałych: $(wc -l < "$TMP/przestarzale.lista" | tr -d ' ')"
if [ -s "$TMP/przestarzale.lista" ]; then rssh "cd '$STACK/web' && xargs rm -f" < "$TMP/przestarzale.lista"; fi

echo "=== 6/7 weryfikacja: KAŻDY plik nowej budowy serwowany bajt w bajt (SHA-256 przez ${CHECK_URL%/})"
bad=0; n=0
while IFS= read -r f; do
  f=${f#./}; n=$((n + 1))
  A="$(shasum -a 256 "$WEB/$f" | cut -d' ' -f1)"
  B="$(curl -s --max-time 20 "${CHECK_URL%/}/$f" | shasum -a 256 | cut -d' ' -f1)"
  [ "$A" = "$B" ] || { echo "  NIEZGODNY (404 albo inna treść): $f"; bad=$((bad + 1)); }
done < "$TMP/nowe.lista"
if [ "$bad" -ne 0 ]; then
  echo "UWAGA: $bad z $n plików niezgodnych: front jest uszkodzony. Cofnięcie: skopiuj zawartość $STACK/web.bak-front-$TS z powrotem do web/ albo wgraj pliki ponownie."; exit 1
fi
echo "wszystkie $n plików serwowane identycznie"

echo "=== 7/7 tytuł strony"
curl -s --max-time 10 "$CHECK_URL" | grep -o '<title>[^<]*</title>' || echo "(brak tytułu w odpowiedzi z $CHECK_URL)"
echo "Gotowe. Kopia poprzedniego frontu: $STACK/web.bak-front-$TS (cofnięcie: skopiuj jej zawartość z powrotem do web/)."
