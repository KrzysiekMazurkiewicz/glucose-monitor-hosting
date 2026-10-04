#!/usr/bin/env bash
# Deterministyczne pakowanie paczki stagingu.
# Sort nazw (LC_ALL=C), stały mtime (epoch argumentu), owner/group 0, znormalizowany mode,
# bez atime/ctime w nagłówkach pax, gzip -n (zerowy znacznik czasu w nagłówku gzip).
# Czas ściany NIE wchodzi do archiwum — wołający zapisuje go obok pliku .tgz.
# Użycie: source i pack_staging_tgz KATALOG PLIK.tgz EPOCH
#     albo: bundle-tar.sh KATALOG PLIK.tgz EPOCH
# KATALOG musi zawierać backend/, BUILD_INFO.json i SHA256SUMS. PLIK.tgz leży poza KATALOGIEM.
pack_staging_tgz() {
  local stage="$1" out="$2" epoch="$3"
  [[ "$epoch" =~ ^[0-9]+$ ]] || { echo "BŁĄD: zły epoch: $epoch" >&2; return 1; }
  stage="$(cd "$stage" && pwd)"
  out="$(cd "$(dirname "$out")" && pwd)/$(basename "$out")"
  [[ -d "$stage/backend" && -f "$stage/BUILD_INFO.json" && -f "$stage/SHA256SUMS" ]] || {
    echo "BŁĄD: w $stage brakuje backend/, BUILD_INFO.json albo SHA256SUMS" >&2
    return 1
  }
  (
    set -o pipefail
    cd "$stage"
    export LC_ALL=C
    find backend BUILD_INFO.json SHA256SUMS -print0 \
      | sort -z \
      | tar --no-recursion --null --verbatim-files-from -T - \
          --format=posix \
          --owner=0 --group=0 --numeric-owner \
          --mtime="@${epoch}" \
          --mode='u+rwX,go+rX,go-w' \
          --pax-option='exthdr.name=%d/PaxHeaders/%f,delete=atime,delete=ctime' \
          -cf - \
      | gzip -9n > "$out"
  )
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  [[ $# -eq 3 ]] || { echo "Użycie: bundle-tar.sh KATALOG PLIK.tgz EPOCH" >&2; exit 1; }
  pack_staging_tgz "$@"
fi
