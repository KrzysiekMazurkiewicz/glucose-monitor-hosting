#!/usr/bin/env bash
# Składa plik nginx z set_real_ip_from i real_ip_header.
# Użycie:
#   ./render-real-ip.sh plik.env [plik.wyjściowy]
#   ./render-real-ip.sh - plik.wyjściowy     # REAL_IP_FROM i REAL_IP_HEADER ze środowiska
# Domyślne wyjście: real-ip.conf obok tego skryptu. Przy tym domyślnym wyjściu i podanym pliku.env
# ustawia w nim REAL_IP_CONF=./real-ip.conf.
# Puste REAL_IP_FROM = brak set_real_ip_from (nginx ignoruje nagłówek klienta).
# REAL_IP_HEADER: X-Real-IP (jeden adres proxy w sieci prywatnej) albo CF-Connecting-IP (lista CIDR Cloudflare).
# Odrzuca 0.0.0.0/0 i ::/0. Ryzyko zbyt szerokiego zakresu: README-STAGING.md.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${1:-}"
OUT="${2:-$HERE/real-ip.conf}"

die() { echo "BŁĄD: $*" >&2; exit 1; }

read_key() {
  local key="$1" line val=""
  [[ -n "$ENV_FILE" && -f "$ENV_FILE" ]] || die "brak pliku $ENV_FILE"
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    [[ "$line" =~ ^[[:space:]]*$ ]] && continue
    if [[ "$line" =~ ^${key}=(.*)$ ]]; then
      val="${BASH_REMATCH[1]}"
    fi
  done < "$ENV_FILE"
  if [[ "$val" == \"*\" && "$val" == *\" ]]; then
    val="${val:1:$((${#val} - 2))}"
  elif [[ "$val" == \'*\' && "$val" == *\' ]]; then
    val="${val:1:$((${#val} - 2))}"
  fi
  printf '%s' "$val"
}

if [[ -z "$ENV_FILE" || "$ENV_FILE" == "-" ]]; then
  FROM="${REAL_IP_FROM:-}"
  HEADER="${REAL_IP_HEADER:-X-Real-IP}"
else
  FROM="$(read_key REAL_IP_FROM)"
  HEADER="$(read_key REAL_IP_HEADER)"
fi
[[ -n "$HEADER" ]] || HEADER="X-Real-IP"

case "$HEADER" in
  X-Real-IP|CF-Connecting-IP) ;;
  *) die "REAL_IP_HEADER musi być X-Real-IP albo CF-Connecting-IP (jest: $HEADER)" ;;
esac

valid_ipv4() {
  local t="$1" o
  [[ "$t" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  for o in "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}"; do
    if ((10#$o > 255)); then return 1; fi
  done
}

valid_ipv6() {
  local addr="$1" p n=0 rest
  [[ "$addr" == *:*:* ]] || return 1
  [[ "$addr" == *:::* ]] && return 1
  [[ "$addr" == *::*::* ]] && return 1
  rest="${addr//::/:}"
  local -a parts=()
  IFS=':' read -r -a parts <<< "$rest"
  for p in "${parts[@]}"; do
    [[ -z "$p" ]] && continue
    [[ "$p" =~ ^[0-9A-Fa-f]{1,4}$ ]] || return 1
    n=$((n + 1))
  done
  if [[ "$addr" == *::* ]]; then
    ((n < 8)) || return 1
  else
    ((n == 8)) || return 1
  fi
}

valid_range() {
  local t="$1" addr prefix
  case "$t" in
    *[!0-9A-Fa-f:./]*) return 1 ;;
  esac
  [[ "$t" == "0.0.0.0/0" || "$t" == "::/0" ]] && die "odrzucam zakres obejmujący wszystkich ($t): każdy mógłby podstawić adres klienta"
  if [[ "$t" == */* ]]; then
    addr="${t%%/*}"
    prefix="${t#*/}"
    [[ "$prefix" =~ ^[0-9]+$ ]] || return 1
    [[ "$prefix" == "$t" || "$addr" == */* ]] && return 1
    if [[ "$addr" == *:* ]]; then
      valid_ipv6 "$addr" || return 1
      ((10#$prefix <= 128)) || return 1
    else
      valid_ipv4 "$addr" || return 1
      ((10#$prefix <= 32)) || return 1
    fi
  elif [[ "$t" == *:* ]]; then
    valid_ipv6 "$t" || return 1
  else
    valid_ipv4 "$t" || return 1
  fi
}

declare -a RANGES=()
FROM_NORM="${FROM//,/ }"
if [[ -n "${FROM_NORM//[[:space:]]/}" ]]; then
  declare -a TOKENS=()
  read -r -a TOKENS <<< "$FROM_NORM"
  for t in "${TOKENS[@]}"; do
    [[ -n "$t" ]] || continue
    valid_range "$t" || die "zły zakres REAL_IP_FROM: $t"
    RANGES+=("$t")
  done
fi

mkdir -p "$(dirname "$OUT")"
tmp="$(mktemp "${OUT}.XXXXXX")"
cleanup() { rm -f "$tmp"; }
trap cleanup EXIT
{
  echo "# Wygenerowane przez render-real-ip.sh. Nie commituj, jeśli są tu adresy tego hosta."
  if ((${#RANGES[@]} == 0)); then
    echo "# REAL_IP_FROM puste: brak set_real_ip_from, nagłówek klienta jest ignorowany."
  else
    for t in "${RANGES[@]}"; do
      printf 'set_real_ip_from %s;\n' "$t"
    done
  fi
  printf 'real_ip_header %s;\n' "$HEADER"
} > "$tmp"
chmod 644 "$tmp"
mv "$tmp" "$OUT"
trap - EXIT

if [[ -n "$ENV_FILE" && "$ENV_FILE" != "-" && "$OUT" == "$HERE/real-ip.conf" ]]; then
  if grep -q '^REAL_IP_CONF=' "$ENV_FILE"; then
    sed -i 's|^REAL_IP_CONF=.*|REAL_IP_CONF=./real-ip.conf|' "$ENV_FILE"
  fi
fi

if ((${#RANGES[@]})); then
  echo "Zapisano $OUT (${#RANGES[@]} zakresów, nagłówek $HEADER)."
else
  echo "Zapisano $OUT (brak zakresów, nagłówek $HEADER)."
fi
