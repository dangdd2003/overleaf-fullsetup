#!/bin/sh
# Builds the latest release of PhiTeX from its source into /opt/phitex: a step of
# each Dockerfile, on the base of its image. See README.md.
set -eux
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends build-essential ca-certificates curl git

repository=https://github.com/accl-kaust/PhiTeX
# This address leads to that of the release, which ends with its tag. It leaves
# out the nightly builds
version=$(curl -fsSLI --retry 5 -o /dev/null -w '%{url_effective}' $repository/releases/latest)
version=${version##*/}
case $version in v[0-9]*) ;; *) exit 1 ;; esac
git clone -q --depth 1 --branch "$version" $repository /tmp/phitex
cd /tmp/phitex

# The source names the version of Rust that it needs, and parts of it for
# development, which this leaves out
curl -fsSL --retry 5 https://sh.rustup.rs -o /tmp/rustup.sh
export RUSTUP_HOME=/tmp/rustup CARGO_HOME=/tmp/cargo
RUSTUP_TOOLCHAIN=$(sed -n 's/^channel = "\(.*\)"$/\1/p' rust-toolchain.toml)
export RUSTUP_TOOLCHAIN
sh /tmp/rustup.sh -y --no-modify-path --profile minimal --default-toolchain "$RUSTUP_TOOLCHAIN"
. /tmp/cargo/env

# Its settings name clang and mold, which not every Ubuntu here has
export RUSTFLAGS='' CARGO_NET_RETRY=5
export CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=cc CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=cc
# Without debug data, most of the size of the program
export CARGO_PROFILE_RELEASE_DEBUG=false CARGO_PROFILE_RELEASE_STRIP=debuginfo
cargo build --release --locked -p phitex-cli

mkdir -p /opt/phitex/cache
cp target/release/phitex LICENSE /opt/phitex/
echo "PhiTeX $version, built from $repository/tree/$version" >/opt/phitex/NOTICE
/opt/phitex/phitex --version
# Gigabytes, which the cache of the build would keep
cd /
rm -rf /tmp/phitex /tmp/rustup.sh /tmp/rustup /tmp/cargo /var/lib/apt/lists/*
