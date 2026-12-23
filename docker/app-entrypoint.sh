#!/bin/sh
# Starts Grafito (and the mail-sync worker) as the unprivileged `node` user.
#
# The container starts as root only for this: installations made before this
# entrypoint wrote their secrets as root (mode 0600) in the grafito_secrets
# volume, and `node` could not read them. Giving them to `node` keeps every
# session and every encrypted token. The secrets folder is GRAFITO_SECRETS_DIR
# when it is set, as in server/install-secrets.ts. mail-sync mounts the volume
# read-only and skips the step; until the app has handed the files over it
# cannot read them, and it waits (adoptInstallSecrets).
set -eu

data=/app/.data
secrets="${GRAFITO_SECRETS_DIR:-$data/secrets}"
if [ "$(id -u)" = "0" ]; then
  calls="${GRAFITO_CALLS_DIR:-$data/calls}"
  mkdir -p "$data" "$secrets" "$calls" 2>/dev/null || true
  if [ -w "$data" ]; then
    chown node:node "$data"
  fi
  if [ -w "$secrets" ]; then
    chown -R node:node "$secrets"
  fi
  if [ -w "$calls" ]; then
    chown -R node:node "$calls"
  fi
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi
exec "$@"
