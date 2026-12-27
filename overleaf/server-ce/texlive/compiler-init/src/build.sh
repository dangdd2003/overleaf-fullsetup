#!/bin/sh
# Builds /compiler-init/compiler-init and /compiler-init/compiler-init.so: a step
# of the Dockerfiles. The library is loaded into the TeX engine, so it is built in
# the image that it runs in.
set -eu
cd "$(dirname "$0")"
mkdir -p /compiler-init
gcc -std=gnu11 -O2 -Wall -Wextra -Wno-format-truncation -shared -fPIC -fno-builtin preload.c -o /compiler-init/compiler-init.so -ldl
gcc -std=gnu11 -O2 -Wall -Wextra -Wno-format-truncation -static supervisor.c -o /compiler-init/compiler-init
strip /compiler-init/compiler-init.so /compiler-init/compiler-init
