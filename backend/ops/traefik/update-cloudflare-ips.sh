#!/bin/sh
# Cloudflare IP ranges -> Traefik configuration of the Traefik-only edge (backend/deploy/TRAEFIK-ONLY-QNAP.md).
#
# Downloads https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6, validates them and writes a dynamic configuration file with one
# middleware (ipAllowList, default name `cloudflare-only`). With --static it also rewrites forwardedHeaders.trustedIPs of a static Traefik file
# (the lines between "# BEGIN cloudflare-ips" and "# END cloudflare-ips"). Any problem (download error, empty or HTML answer, a line that is not
# an IPv4/IPv6 CIDR, too few ranges, a missing marker) = exit 1 and NO file is changed. Unchanged ranges = files left as they are (Traefik does not reload).
#
# Usage:
#   update-cloudflare-ips.sh [--out FILE] [--name NAME] [--extra CIDR]... [--chain MW[,MW]] [--static FILE]... [--from DIR]
#     --out FILE     dynamic file to write (default: backend/deploy/staging/traefik-only/dynamic/cloudflare-ips.yml next to this script)
#     --name NAME    middleware name (default: cloudflare-only); e.g. only-npm for the switch period on the QNAP (runbook, step 2)
#     --extra CIDR   one more allowed source range, not from Cloudflare (repeatable), e.g. the NPM container during the switch
#     --chain MWS    NAME becomes a chain: the allowlist (as NAME-ips) followed by these middlewares (comma-separated, defined elsewhere),
#                    e.g. --name only-npm --chain platform-noindex,gh-headers gives the instance routers noindex and header hygiene (runbook, step 4.2)
#     --static FILE  also update trustedIPs in this static Traefik file (repeatable); Cloudflare ranges only, never --extra; restart Traefik afterwards
#     --from DIR     read DIR/ips-v4 and DIR/ips-v6 instead of downloading (a host without internet access, tests)
# Exit codes: 0 = written or unchanged, 1 = nothing changed because of an error, 2 = wrong usage.
# Needs: sh, awk, curl (unless --from), mktemp. Prints only counts and file names.
set -euf   # -f: no pathname expansion (the --extra values are split on spaces, never globbed)
umask 022
LC_ALL=C
export LC_ALL

HERE=$(cd "$(dirname "$0")" && pwd)
OUT="$( (cd "$HERE/../../deploy/staging/traefik-only/dynamic" 2>/dev/null && pwd) || echo "$HERE/../../deploy/staging/traefik-only/dynamic")/cloudflare-ips.yml"
NAME=cloudflare-only
CHAIN=""
EXTRA=""
STATICS=""
FROM=""
URL4=https://www.cloudflare.com/ips-v4
URL6=https://www.cloudflare.com/ips-v6
# Cloudflare publishes 15 IPv4 and 7 IPv6 ranges (2026-10); a much shorter answer is a broken download, not a real change.
MIN_V4=${MIN_V4:-10}
MIN_V6=${MIN_V6:-5}

die() { echo "update-cloudflare-ips: $*" >&2; exit 1; }
usage() { echo "usage: update-cloudflare-ips.sh [--out FILE] [--name NAME] [--extra CIDR]... [--chain MW[,MW]] [--static FILE]... [--from DIR]" >&2; exit 2; }

while [ $# -gt 0 ]; do
  case "$1" in
    --out) [ $# -ge 2 ] || usage; OUT=$2; shift 2 ;;
    --name) [ $# -ge 2 ] || usage; NAME=$2; shift 2 ;;
    --chain) [ $# -ge 2 ] || usage; CHAIN=$2; shift 2 ;;
    --extra) [ $# -ge 2 ] || usage; EXTRA="$EXTRA $2"; shift 2 ;;
    --static) [ $# -ge 2 ] || usage; STATICS="$STATICS
$2"; shift 2 ;;
    --from) [ $# -ge 2 ] || usage; FROM=$2; shift 2 ;;
    -h|--help) usage ;;
    *) echo "update-cloudflare-ips: unknown argument: $1" >&2; usage ;;
  esac
done
printf '%s' "$NAME" | grep -Eq '^[A-Za-z0-9_-]{1,60}$' || { echo "update-cloudflare-ips: --name must be [A-Za-z0-9_-]" >&2; exit 2; }
[ -z "$CHAIN" ] || printf '%s' "$CHAIN" | grep -Eq '^[A-Za-z0-9_@-]+(,[A-Za-z0-9_@-]+)*$' || { echo "update-cloudflare-ips: --chain must be a comma-separated list of middleware names" >&2; exit 2; }
[ -d "$(dirname "$OUT")" ] || die "directory of --out does not exist: $(dirname "$OUT")"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
trap 'exit 1' INT TERM

if [ -n "$FROM" ]; then
  [ -f "$FROM/ips-v4" ] && [ -f "$FROM/ips-v6" ] || die "--from $FROM: ips-v4 and ips-v6 expected there"
  cp "$FROM/ips-v4" "$TMP/v4.raw"
  cp "$FROM/ips-v6" "$TMP/v6.raw"
  SOURCE="local copies of $URL4 and $URL6"
  SRC4="$FROM/ips-v4"; SRC6="$FROM/ips-v6"
else
  command -v curl >/dev/null 2>&1 || die "curl not found (or use --from DIR)"
  curl -fsS --max-time 30 --retry 2 --proto '=https' -o "$TMP/v4.raw" "$URL4" || die "download failed: $URL4"
  curl -fsS --max-time 30 --retry 2 --proto '=https' -o "$TMP/v6.raw" "$URL6" || die "download failed: $URL6"
  SOURCE="$URL4 and $URL6"
  SRC4=$URL4; SRC6=$URL6
fi

# One CIDR per line (CR and surrounding blanks removed, blank lines skipped). Prefix required and not wider than /8 (IPv4) or /16 (IPv6):
# a /0 from a broken source would let the whole internet past the allowlist.
VALIDATE='
function v4(s,   p, a, n, i) {
  if (split(s, p, "/") != 2 || p[2] !~ /^[0-9]+$/ || p[2] + 0 < 8 || p[2] + 0 > 32) return 0
  n = split(p[1], a, ".")
  if (n != 4) return 0
  for (i = 1; i <= 4; i++) if (a[i] !~ /^(0|[1-9][0-9]?[0-9]?)$/ || a[i] + 0 > 255) return 0
  return 1
}
function v6(s,   p, addr, g, n, i, dbl, groups) {
  if (split(s, p, "/") != 2 || p[2] !~ /^[0-9]+$/ || p[2] + 0 < 16 || p[2] + 0 > 128) return 0
  addr = tolower(p[1])
  if (addr !~ /^[0-9a-f:]+$/ || addr ~ /:::/) return 0
  dbl = gsub(/::/, "::", addr)
  if (dbl > 1) return 0
  if ((addr ~ /^:[^:]/) || (addr ~ /[^:]:$/)) return 0
  n = split(addr, g, ":")
  groups = 0
  for (i = 1; i <= n; i++) {
    if (g[i] == "") continue
    if (g[i] !~ /^[0-9a-f][0-9a-f]?[0-9a-f]?[0-9a-f]?$/) return 0
    groups++
  }
  return dbl ? groups <= 7 : groups == 8
}
{ sub(/\r$/, ""); gsub(/^[ \t]+|[ \t]+$/, "") }
$0 == "" { next }
{ ok = (fam == 4) ? v4($0) : v6($0); if (!ok) { bad++; if (bad <= 3) printf "invalid line (IPv%s): %.60s\n", fam, $0 > "/dev/stderr"; next } print; count++ }
END { if (bad) exit 1; if (count < min) { printf "only %d IPv%s ranges (expected at least %d)\n", count, fam, min > "/dev/stderr"; exit 1 } }'

awk -v fam=4 -v min="$MIN_V4" "$VALIDATE" "$TMP/v4.raw" > "$TMP/v4" || die "IPv4 list rejected ($SRC4), no file changed"
awk -v fam=6 -v min="$MIN_V6" "$VALIDATE" "$TMP/v6.raw" > "$TMP/v6" || die "IPv6 list rejected ($SRC6), no file changed"
: > "$TMP/extra"
for e in $EXTRA; do
  case "$e" in
    *:*) printf '%s\n' "$e" | awk -v fam=6 -v min=1 "$VALIDATE" >> "$TMP/extra" ;;
    *) printf '%s\n' "$e" | awk -v fam=4 -v min=1 "$VALIDATE" >> "$TMP/extra" ;;
  esac || die "--extra $e is not an IPv4/IPv6 CIDR (with a /prefix)"
done
N4=$(wc -l < "$TMP/v4" | tr -d ' ')
N6=$(wc -l < "$TMP/v6" | tr -d ' ')
NX=$(wc -l < "$TMP/extra" | tr -d ' ')

# The "Generated ..." line carries the date; it is the only line that differs between two runs on unchanged ranges.
STAMP_RE='^# Generated by backend/ops/traefik/update-cloudflare-ips.sh'
{
  echo "# Cloudflare IP ranges for the Traefik-only edge (backend/deploy/TRAEFIK-ONLY-QNAP.md): middleware \`$NAME\` ($([ -n "$CHAIN" ] && echo "chain: allowlist $NAME-ips, then $CHAIN" || echo ipAllowList))."
  echo "# Generated by backend/ops/traefik/update-cloudflare-ips.sh on $(date -u +%Y-%m-%dT%H:%MZ) from $SOURCE."
  echo "# Do not edit by hand: run the script again (it leaves this file untouched when the ranges did not change)."
  if [ "$NX" -gt 0 ]; then echo "# Extra ranges (--extra, not Cloudflare): $(tr '\n' ' ' < "$TMP/extra" | sed 's/ $//')"; fi
  echo "http:"
  echo "  middlewares:"
  if [ -n "$CHAIN" ]; then
    echo "    $NAME:"
    echo "      chain:"
    printf '        middlewares: ["%s-ips", "%s"]\n' "$NAME" "$(printf '%s' "$CHAIN" | sed 's/,/", "/g')"
    echo "    $NAME-ips:"
  else
    echo "    $NAME:"
  fi
  echo "      ipAllowList:"
  echo "        sourceRange:"
  cat "$TMP/v4" "$TMP/v6" "$TMP/extra" | sed 's/.*/          - "&"/'
} > "$TMP/dynamic.yml"

same_dynamic() { [ -f "$1" ] && [ "$(grep -v "$STAMP_RE" "$1")" = "$(grep -v "$STAMP_RE" "$2")" ]; }

# Static files: exactly one BEGIN and one END marker; the block between them becomes trustedIPs with the Cloudflare ranges.
BEGIN_RE='^[ ]*# BEGIN cloudflare-ips'
END_RE='^[ ]*# END cloudflare-ips'
i=0
printf '%s\n' "$STATICS" | while IFS= read -r f; do if [ -n "$f" ]; then printf '%s\n' "$f"; fi; done > "$TMP/statics"
while IFS= read -r f; do
  i=$((i + 1))
  [ -f "$f" ] || die "--static $f: file not found, no file changed"
  [ "$(grep -c "$BEGIN_RE" "$f")" = 1 ] && [ "$(grep -c "$END_RE" "$f")" = 1 ] || die "--static $f: expected exactly one '# BEGIN cloudflare-ips' and one '# END cloudflare-ips' line, no file changed"
  cat "$TMP/v4" "$TMP/v6" > "$TMP/ranges"
  awk -v begin="$BEGIN_RE" -v end="$END_RE" '
    FNR == NR { r[++n] = $0; next }
    $0 ~ begin { print; ind = $0; sub(/#.*/, "", ind); print ind "trustedIPs:"; for (k = 1; k <= n; k++) print ind "  - \"" r[k] "\""; skip = 1; next }
    $0 ~ end { if (!skip) exit 3; skip = 0; print; next }
    !skip { print }
    END { if (skip) exit 3 }' "$TMP/ranges" "$f" > "$TMP/static.$i" || die "--static $f: END marker before BEGIN, no file changed"
  printf '%s\t%s\n' "$f" "$TMP/static.$i" >> "$TMP/static.map"
done < "$TMP/statics"

# Everything is validated: replace files (copy next to the target, then rename: Traefik never sees half a file; .tmp is not a .yml it would load).
# Mode 644 whatever the umask: Traefik runs as root WITHOUT CAP_DAC_OVERRIDE (cap_drop ALL), so a 600 file of the NAS user is unreadable for it
# and the file provider would load nothing (no allowlist → every instance router broken). Nothing secret in these files.
install_file() {
  cp "$2" "$1.tmp.$$" && chmod 644 "$1.tmp.$$" && mv -f "$1.tmp.$$" "$1" || { rm -f "$1.tmp.$$"; die "could not write $1"; }
}
echo "$NAME: $N4 IPv4 + $N6 IPv6 Cloudflare ranges$([ "$NX" -gt 0 ] && echo " + $NX extra")"
if same_dynamic "$OUT" "$TMP/dynamic.yml"; then echo "unchanged: $OUT"; else install_file "$OUT" "$TMP/dynamic.yml"; echo "written: $OUT"; fi
if [ -f "$TMP/static.map" ]; then
  while IFS="$(printf '\t')" read -r f t; do
    if cmp -s "$f" "$t"; then echo "unchanged: $f"; else install_file "$f" "$t"; echo "updated: $f (trustedIPs; restart Traefik to apply)"; fi
  done < "$TMP/static.map"
fi
