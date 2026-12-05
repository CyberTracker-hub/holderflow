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
