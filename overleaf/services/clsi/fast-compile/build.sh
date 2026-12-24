#!/bin/sh
# Builds bin/<arch>/fcp and fcp.so in a throwaway container. An old glibc is
# used on purpose, so that the library loads in every TeX Live image.
set -e
cd "$(dirname "$0")"
arch=$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')
mkdir -p "bin/$arch"
docker run --rm -v "$PWD/src:/src:ro" -v "$PWD/bin/$arch:/out" ubuntu:18.04 sh -ec "
  apt-get -qq update >/dev/null
  apt-get -qq install -y --no-install-recommends gcc libc6-dev >/dev/null 2>&1
  cd /src
  gcc -std=gnu11 -O2 -Wall -Wextra -Werror -shared -fPIC -fno-builtin preload.c -o /out/fcp.so -ldl
  gcc -std=gnu11 -O2 -Wall -Wextra -Werror -static supervisor.c -o /out/fcp
  strip /out/fcp.so /out/fcp
  chown $(id -u):$(id -g) /out/fcp /out/fcp.so"
