# Sourced by package.sh and verify.sh. Lock the project, not target/ (mvn clean removes it).
exec {build_fd}<"$ROOT/backend"
flock -n "$build_fd" || { echo 'Another build holds backend/; use a separate checkout.' >&2; exit 1; }
command -v mvn >/dev/null
command -v npm >/dev/null
[[ $(node --version) == v24.* ]] || { echo 'Node24 is required.' >&2; exit 1; }
