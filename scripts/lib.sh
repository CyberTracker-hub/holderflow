# Shared helpers for the deployment scripts. Sourced, not executed.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
note() { printf '  %s\n' "$*"; }
die()  { printf '\n\033[31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }

# ask VAR "Question" [default]  — keeps a value already present in the environment (for unattended runs).
ask() {
  local var="$1" question="$2" default="${3-}" answer
  if [ -n "${!var-}" ]; then return; fi
  if [ -n "$default" ]; then read -rp "$question [$default]: " answer; else read -rp "$question: " answer; fi
  printf -v "$var" '%s' "${answer:-$default}"
}

need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not installed. See docs/DEPLOYMENT.md, 'Before you start'."; }
random_hex()    { openssl rand -hex "$1"; }
random_base64() { openssl rand -base64 "$1" | tr -d '\n'; }

# First private (RFC 1918, 10.x) address on this machine; waits for the private network interface.
private_ip() {
  local ip
  for _ in $(seq 1 60); do
    ip="$(ip -4 -o addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | grep -E '^10\.' | head -1 || true)"
    [ -n "$ip" ] && { printf '%s' "$ip"; return 0; }
    sleep 2
  done
  return 1
}
