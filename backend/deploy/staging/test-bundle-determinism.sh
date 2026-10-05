#!/usr/bin/env bash
# QA 8: dwa pakowania tej samej treści dają ten sam SHA-256.
# Domyślnie fixture (bez frontu). --full: dwa razy build-bundle.sh na tym samym commicie.
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=bundle-tar.sh
source ./bundle-tar.sh

gz_mtime() {
  python3 -c 'import pathlib,sys; b=pathlib.Path(sys.argv[1]).read_bytes(); print(int.from_bytes(b[4:8], "little"))' "$1"
}

fixture() {
  local tmp
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN
  mkdir -p "$tmp/stage/backend/z" "$tmp/stage/backend/a" "$tmp/stage/backend/m files"
  printf 'z\n' > "$tmp/stage/backend/z/z.txt"
  printf 'a\n' > "$tmp/stage/backend/a/a.txt"
  printf 'q\n' > "$tmp/stage/backend/m files/x.txt"
  printf '{"schemaVersion":2,"builtAtFile":"fixture.built-at","appEnv":{"APP_BUILT_AT":null}}\n' > "$tmp/stage/BUILD_INFO.json"
  printf 'dummy\n' > "$tmp/stage/SHA256SUMS"
  pack_staging_tgz "$tmp/stage" "$tmp/1.tgz" 1700000000
  printf '2099-01-01T00:00:00Z\n' > "$tmp/1.tgz.built-at"
  sleep 1
  touch -a -m "$tmp/stage/backend/a/a.txt" "$tmp/stage/BUILD_INFO.json"
  umask 077
  printf 'a\n' > "$tmp/stage/backend/a/a.txt"
  printf 'z\n' > "$tmp/stage/backend/z/z.txt"
  pack_staging_tgz "$tmp/stage" "$tmp/2.tgz" 1700000000
  printf '2099-01-02T00:00:00Z\n' > "$tmp/2.tgz.built-at"
  cmp -s "$tmp/1.tgz" "$tmp/2.tgz"
  [[ "$(gz_mtime "$tmp/1.tgz")" == "0" ]]
  [[ "$(sha256sum "$tmp/1.tgz" | awk '{print $1}')" == "$(sha256sum "$tmp/2.tgz" | awk '{print $1}')" ]]
  tar -tzf "$tmp/1.tgz" | LC_ALL=C sort -c
  if tar -tvzf "$tmp/1.tgz" | awk '{print $2}' | grep -vx '0/0'; then
    echo "BŁĄD: owner nie jest 0/0" >&2
    exit 1
  fi
  if tar -xOzf "$tmp/1.tgz" | grep -F -q '2099-01-01T00:00:00Z'; then
    echo "BŁĄD: znacznik czasu jest w archiwum" >&2
    exit 1
  fi
  echo "fixture sha256 $(sha256sum "$tmp/1.tgz" | awk '{print $1}')"
}

full() {
  local a b sha1 sha2
  a="$(mktemp -d)"
  b="$(mktemp -d)"
  trap 'rm -rf "$a" "$b"' RETURN
  ./build-bundle.sh HEAD "$a"
  sleep 1
  ./build-bundle.sh HEAD "$b"
  sha1="$(sha256sum "$a"/*.tgz | awk '{print $1}')"
  sha2="$(sha256sum "$b"/*.tgz | awk '{print $1}')"
  [[ "$sha1" == "$sha2" ]] || { echo "BŁĄD: sumy paczek się różnią: $sha1 $sha2" >&2; exit 1; }
  cmp -s "$a"/*.tgz "$b"/*.tgz
  cmp -s "$a"/*.tgz.sha256 "$b"/*.tgz.sha256
  tar -xOf "$a"/*.tgz SHA256SUMS > "$a/sums"
  tar -xOf "$b"/*.tgz SHA256SUMS > "$b/sums"
  cmp -s "$a/sums" "$b/sums"
  echo "full sha256 $sha1"
  echo "built-at A $(cat "$a"/*.tgz.built-at) B $(cat "$b"/*.tgz.built-at)"
}

if [[ "${1:-}" == "--full" ]]; then
  full
else
  fixture
fi
echo "OK determinism"
