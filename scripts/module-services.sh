#!/bin/sh
# Stops the services of the modules that are off, which is where their memory
# is, and starts those of the ones that are on. Nothing is deleted.
#
#   sh scripts/module-services.sh              do what the administration says
#   sh scripts/module-services.sh office       start those of one, to turn it on
#
# A module cannot be turned on without its service, so that one is started
# first. `docker compose up -d` starts them all again: run this after it.
# COMPOSE is the command, if it is not `docker compose` (`podman compose`).
set -eu
cd "$(dirname "$0")/.."
compose=${COMPOSE:-docker compose}

services() {
  case $1 in
    office) echo collabora ;;
    latex) echo latex ;;
    videollamadas) echo "livekit call-recorder" ;;
    correo) echo mail-sync ;;
    *) ;;
  esac
}
# Those this installation has: some are only in one of its files.
here=$($compose config --services)
known() {
  for name in $(services "$1"); do
    if echo "$here" | grep -qx "$name"; then echo "$name"; fi
  done
}

if [ $# -gt 0 ]; then
  names=$(known "$1")
  [ -n "$names" ] || { echo "$1 has no service of its own."; exit 0; }
  # shellcheck disable=SC2086
  exec $compose up -d --no-deps $names
fi

# shellcheck disable=SC2016
states=$($compose exec -T postgres sh -c \
  'psql -qAt -F " " -U "$POSTGRES_USER" "$POSTGRES_DB" -c "select id, enabled from app_plugin"')
[ -n "$states" ] || { echo "The modules could not be read." >&2; exit 1; }
for module in office latex videollamadas correo; do
  names=$(known "$module")
  [ -n "$names" ] || continue
  case $(echo "$states" | sed -n "s/^$module //p") in
    # shellcheck disable=SC2086
    f) echo "$module is off: stopping" $names; $compose stop $names ;;
    # shellcheck disable=SC2086
    t) $compose up -d --no-deps $names ;;
    *) ;;
  esac
done
