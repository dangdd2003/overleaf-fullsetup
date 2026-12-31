#!/bin/sh
set -e

# Same switch as settings.js: DOCKER_RUNNER, else SANDBOXED_COMPILES
if [ "${DOCKER_RUNNER:-$SANDBOXED_COMPILES}" != "true" ]; then
  exit 0
fi

# Auto-pull is off by default: then only warn about TeX Live images missing
# from the Docker host (a quick check, logged with the startup output). When it
# is on, clsi pulls the images itself: AutoPullManager.js
if [ "$TEX_LIVE_AUTO_PULL_ENABLED" != "true" ]; then
  timeout 60 node /overleaf/services/clsi/bin/auto-pull-texlive.mjs || true
fi
