#!/bin/sh
set -e

if [ "$(id -u)" = "0" ]; then
  DATA_DIR="$(dirname "${DB_PATH:-/data/wealth-deck.db}")"
  mkdir -p "$DATA_DIR"
  chown -R node:node "$DATA_DIR"
  # Backup folder outside the data folder (#55), e.g. a separate volume
  if [ -n "$BACKUP_DIR" ]; then
    mkdir -p "$BACKUP_DIR"
    chown -R node:node "$BACKUP_DIR" || echo "Warning: could not change the owner of $BACKUP_DIR" >&2
  fi
  exec su-exec node "$@"
fi

exec "$@"