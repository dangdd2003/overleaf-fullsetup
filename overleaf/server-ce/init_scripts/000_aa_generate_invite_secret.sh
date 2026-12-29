#!/bin/bash
set -e -o pipefail

# Persist the invite token encryption secret in the data volume when unset so
# first boot does not crash-loop and sharing link tokens survive restarts.

SECRET_NAME=OVERLEAF_INVITE_TOKEN_SECRET
ENV_FILE=/etc/container_environment/$SECRET_NAME
SECRETS_DIR=/var/lib/overleaf/secret
PERSISTENT_FILE=$SECRETS_DIR/$SECRET_NAME

# An explicit environment value takes precedence
if [ -n "${!SECRET_NAME:-}" ]; then
  exit 0
fi

if [ -s "$ENV_FILE" ]; then
  exit 0
fi

generate_secret () {
  dd if=/dev/urandom bs=1 count=32 2>/dev/null | base64 -w 0 | tr -d '\n'
}

if [ ! -s "$PERSISTENT_FILE" ]; then
  (
    umask 077
    mkdir -p "$SECRETS_DIR"
    echo "generating invite token encryption secret"
    generate_secret > "$PERSISTENT_FILE"
  )
fi

cat "$PERSISTENT_FILE" > "$ENV_FILE"
export "$SECRET_NAME=$(cat "$PERSISTENT_FILE")"
