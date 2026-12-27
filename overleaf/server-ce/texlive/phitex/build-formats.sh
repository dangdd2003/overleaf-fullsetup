#!/bin/sh
# Builds the formats and the font list of PhiTeX, which take up to a minute, so
# that a compile finds them: a step of the Dockerfiles.
set -eu
export PHITEX_CACHE_DIR=/opt/phitex/cache PHITEX_NO_UPDATE_CHECK=1
dir=$(mktemp -d)
cd "$dir"
for package in amsmath fontspec; do
  printf '\\documentclass{article}\n\\usepackage{%s}\n\\begin{document}\nx\n\\end{document}\n' $package >$package.tex
  /opt/phitex/phitex build $package.tex -y
  test -s $package.pdf
done
rm -rf "$dir" "$PHITEX_CACHE_DIR/docs"
