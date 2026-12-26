#!/bin/sh
# Platform-friendly entrypoint.
#
# Railway, Fly and most container platforms mount a volume owned by root. The app
# runs unprivileged, so when this script starts as root it fixes ownership of the
# data directory once and then drops to the `node` user. Started as non-root
# (docker run --user 1000), it simply execs the command.
set -e

DATA_DIR="$(dirname "${HRM_DB:-/data/hrm.sqlite}")"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -R node:node "$DATA_DIR" 2>/dev/null || true
  exec su-exec node "$@"
fi

mkdir -p "$DATA_DIR" 2>/dev/null || true
exec "$@"
