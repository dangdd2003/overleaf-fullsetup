#!/bin/bash
set -e -o pipefail

# With reCAPTCHA on, a cookie encrypted with this secret lets browsers that
# logged in before skip the check. It is kept in the data volume so the cookies
# survive new containers.

if [ -z "$RECAPTCHA_SITE_KEY" ]; then
  exit 0
fi

SECRET_NAME=DEVICE_HISTORY_SECRET
ENV_FILE=/etc/container_environment/$SECRET_NAME
SECRETS_DIR=/var/lib/overleaf/secret
PERSISTENT_FILE=$SECRETS_DIR/$SECRET_NAME

# a secret set explicitly on the container takes precedence
if [ -s "$ENV_FILE" ]; then
  exit 0
fi

# 32 bytes in hex, as the A256GCMKW key in DeviceHistory.mjs needs
generate_secret () {
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
}

if [ ! -s "$PERSISTENT_FILE" ]; then
  (
    umask 077
    mkdir -p "$SECRETS_DIR"
    echo "generating device history secret"
    echo "$(generate_secret)" > "$PERSISTENT_FILE"
  )
fi

cat "$PERSISTENT_FILE" > "$ENV_FILE"
