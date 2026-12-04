#!/bin/sh
# Starts Grafito (and the mail-sync worker) as the unprivileged `node` user.
#
# The container starts as root only for this: installations made before this
# entrypoint wrote their secrets as root (mode 0600) in the grafito_secrets
# volume, and `node` could not read them. Giving them to `node` keeps every
# session and every encrypted token. mail-sync mounts the volume read-only and
# skips the step; it reads the files once the app has handed them over.
set -eu

data=/app/.data
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$data/secrets" 2>/dev/null || true
  if [ -w "$data/secrets" ]; then
    chown -R node:node "$data"
  fi
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi
exec "$@"
