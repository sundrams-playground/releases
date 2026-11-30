#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Node.js 22.13 or newer is required. Install Node.js, then run this command again.' >&2
  exit 1
fi
exec node "$script_dir/scripts/release.mjs" "$@"
