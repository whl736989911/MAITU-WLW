#!/usr/bin/env bash
set -euo pipefail
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
source "$ROOT/scripts/runtime-env.sh"
[[ $# -eq 0 || ( $# -eq 1 && $1 == --skip-install ) ]] || { printf '%s\n' 'Usage: bash scripts/package.sh [--skip-install]' >&2; exit 2; }
source "$ROOT/scripts/build-lock.sh"
if [[ $# -eq 0 ]]; then
    npm ci --prefix "$ROOT/scripts/codec-sandbox"
    (cd "$ROOT/frontend" && npm ci)
fi
(cd "$ROOT/frontend" && npm test && npm run build)
(cd "$ROOT/backend" && mvn -B clean package)
python3 "$ROOT/scripts/check-package-assets.py" "$ROOT/frontend/dist" "$ROOT"/backend/target/*.jar
printf '%s\n' 'Packaged Java21 executable JAR with frontend assets and full backend tests under backend/target.'
