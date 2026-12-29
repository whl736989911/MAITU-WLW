#!/usr/bin/env bash
set -euo pipefail
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
source "$ROOT/scripts/runtime-env.sh"
[[ $# -eq 0 || ( $# -eq 1 && $1 == --skip-install ) ]] || { printf '%s\n' 'Usage: bash scripts/verify.sh [--skip-install]' >&2; exit 2; }
source "$ROOT/scripts/build-lock.sh"
if [[ $# -eq 0 ]]; then npm ci --prefix "$ROOT/scripts/codec-sandbox"; fi
(cd "$ROOT/backend" && mvn -B verify)
if [[ $# -eq 0 ]]; then (cd "$ROOT/frontend" && npm ci); fi
(cd "$ROOT/frontend" && npm test && npm run build)
