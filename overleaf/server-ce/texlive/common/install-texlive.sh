#!/bin/sh
# Installs TeX Live from the packages mounted at /tlnet (data/tlnet)
#
# Usage: install-texlive.sh <year> <scheme> [package...]
#
# /usr/local/texlive/current links to the year and /usr/local/texlive/bin to
# its binaries for this architecture (amd64 or arm64).
set -eu

year=$1
scheme=$2
shift 2

profile=$(mktemp)
cat > "$profile" <<EOF
selected_scheme $scheme
tlpdbopt_autobackup 0
tlpdbopt_install_docfiles 0
tlpdbopt_install_srcfiles 0
EOF
# fetch-tlnet.py has checked the packages
/tlnet/install-tl/install-tl -profile "$profile" -repository /tlnet -no-verify-downloads
rm "$profile"

root=/usr/local/texlive/$year
arch=$(uname -m)-linux
ln -sfn "$year" /usr/local/texlive/current
ln -sfn "current/bin/$arch" /usr/local/texlive/bin
if [ "$#" -gt 0 ]; then
  "$root/bin/$arch/tlmgr" --verify-repo=none install --repository /tlnet "$@"
fi
"$root/bin/$arch/tlmgr" option repository "$(cat /tlnet/repository)"
"$root/bin/$arch/tlmgr" path add

# Shell escape and files outside the current folder as in the Overleaf images
# (each compile has its own container); system fonts for LuaTeX by name. minted
# loads its settings only from files that TeX cannot write, and asks kpsewhich
cat >> "$root/texmf.cnf" <<EOF
shell_escape = t
openout_any = a
openout_any.kpsewhich = p
openin_any = a
OSFONTDIR = /usr/share/fonts//
EOF
