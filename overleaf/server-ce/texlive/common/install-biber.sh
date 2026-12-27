#!/bin/sh
# Builds biber for arm64, which TeX Live lacks before 2024, from the source of
# the same snapshot (/tlnet): biber and biblatex must match
set -eu

work=$(mktemp -d)
cd "$work"
tar -xJf /tlnet/archive/biber.source.tar.xz
mkdir biber
tar -xzf texmf-dist/source/bibtex/biber/biblatex-biber.tar.gz -C biber --strip-components=1
# The Perl libraries of Ubuntu's biber, without its other version of biber
apt-get update
apt-get install -y --no-install-recommends libmodule-build-perl libparse-recdescent-perl \
  $(apt-cache depends biber | awk '/ Depends: lib/ { print $2 }')
apt-get clean
rm -rf /var/lib/apt/lists/*
cd biber
# Newer Perl rejects this line, which lacks its semicolon
sed -i 's/{everykey} = undef$/&;/' lib/Biber/Section.pm
perl Build.PL
./Build install
cd /
rm -rf "$work"
biber --version
