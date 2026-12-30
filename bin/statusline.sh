#!/bin/sh
set -eu

# Resolve script directory (POSIX sh compatible; works without bash)
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ENTRY="$SCRIPT_DIR/../src/index.js"

# Respect user PATH first (nvm, fnm, volta, mise, system node)
if command -v node >/dev/null 2>&1; then
  exec node "$ENTRY" "$@"
fi

# Fallback to common non-interactive shell locations
for candidate in \
  /opt/homebrew/opt/node/bin/node \
  /opt/homebrew/bin/node \
  /usr/local/bin/node
do
  if [ -x "$candidate" ]; then
    exec "$candidate" "$ENTRY" "$@"
  fi
done

printf 'agy-solbar: node (>=20) not found in PATH\n' >&2
exit 127
