#!/bin/sh
# Installs TeX Live <year> with <scheme> (and any extra packages) under
# /usr/local/texlive, verifying the installer as Dockerfile-base does.
#
# Usage: install-texlive.sh <year> <mirror> <historic-mirror> <scheme> [package...]
#
# A CTAN mirror only serves the current release, so any other year is
# installed from TUG's frozen archive of that year (tlnet-final). <mirror> can
# also be a dated snapshot, which always installs the same packages.
# <historic-mirror> is the archive to try first, without the year ("" for Utah's).
# /usr/local/texlive/current links to the year and /usr/local/texlive/bin to
# its binaries for this architecture (amd64 or arm64).
set -eu

year=$1
mirror=${2%/}
historic=${3:-https://ftp.math.utah.edu/pub/tex/historic/systems/texlive}
historic=${historic%/}
scheme=$4
shift 4

# Retries any failure. curl's --retry-all-errors would do, but Ubuntu 18.04 and
# 20.04 have a curl without it
fetch() {
  for delay in 1 2 4 8 16; do
    curl -fsSL "$@" && return
    sleep "$delay"
  done
  curl -fsSL "$@"
}

tlpdb=$(mktemp)
fetch -o "$tlpdb" "$mirror/tlpkg/texlive.tlpdb.xz" || {
  echo "Cannot download the TeX Live release from $mirror" >&2
  exit 1
}
release=$(xz -dc "$tlpdb" |
  awk -F/ '/^depend release\// && !r { r = $2 } END { print r }')
rm "$tlpdb"
if [ -z "$release" ]; then
  echo "Cannot read the TeX Live release of $mirror" >&2
  exit 1
fi
if [ "$release" != "$year" ]; then
  mirror=
  for archive in \
    "$historic" \
    https://ftp.tu-chemnitz.de/pub/tug/historic/systems/texlive; do
    if fetch -I -o /dev/null "$archive/$year/tlnet-final/install-tl-unx.tar.gz"; then
      mirror="$archive/$year/tlnet-final"
      break
    fi
  done
  if [ -z "$mirror" ]; then
    echo "No archive of TeX Live $year found" >&2
    exit 1
  fi
fi
echo "Installing TeX Live $year from $mirror"

case "$(dpkg --print-architecture)" in
  amd64) arch=x86_64-linux ;;
  arm64) arch=aarch64-linux ;;
  *) echo "Unsupported architecture $(dpkg --print-architecture)" >&2; exit 1 ;;
esac

work=$(mktemp -d)
export GNUPGHOME="$work/gnupg"
mkdir -m 700 "$GNUPGHOME"
cd "$work"
fetch -O https://tug.org/texlive/files/texlive.asc
gpg --import texlive.asc
for file in install-tl-unx.tar.gz install-tl-unx.tar.gz.sha512 install-tl-unx.tar.gz.sha512.asc; do
  fetch -O "$mirror/$file"
done
gpg --verify install-tl-unx.tar.gz.sha512.asc install-tl-unx.tar.gz.sha512
sha512sum -c install-tl-unx.tar.gz.sha512

mkdir install-tl
tar -xz -C install-tl --strip-components=1 -f install-tl-unx.tar.gz
cat > install-tl/texlive.profile <<EOF
selected_scheme $scheme
tlpdbopt_autobackup 0
tlpdbopt_install_docfiles 0
tlpdbopt_install_srcfiles 0
EOF
install-tl/install-tl -profile install-tl/texlive.profile -repository "$mirror"

ln -sfn "$year" /usr/local/texlive/current
ln -sfn "current/bin/$arch" /usr/local/texlive/bin
tlmgr=/usr/local/texlive/bin/tlmgr
"$tlmgr" update --self --all --repository "$mirror"
if [ "$#" -gt 0 ]; then
  "$tlmgr" install --repository "$mirror" "$@"
fi

# What TeX Live's own arm64 packages lack: biber before 2023 and asymptote in
# 2026. Taken from the archive of a year that has it, or built from source
if [ "$arch" = aarch64-linux ]; then
  root="/usr/local/texlive/$year"
  # unpack <year> <package> <sha256> <directory>
  unpack() {
    fetch -o package.tar.xz \
      "$historic/$1/tlnet-final/archive/$2.tar.xz"
    echo "$3  package.tar.xz" | sha256sum -c -
    tar -xJ -C "$4" --exclude=tlpkg -f package.tar.xz
  }
  biber_source=
  case "$year" in
    2019) biber_source=ed1b9acf213711dfdb698ed57c31f0574a19abe7571d9842de7b05af7cb71019 ;;
    2020) biber_source=7ccd096c4a1ed8afec1e51c17cf4fbff305d72bf63d3a051d29c10c6a9985c2d ;;
    2021) biber_source=e7cfb24ef6228250d012c13c447b94c1d563dffb2b13931996306b10cc8dac99 ;;
    # TeX Live 2022 and 2023 have the same biber, 2.19
    2022) unpack 2023 biber.aarch64-linux bcdaa9ce51a2658ad25bbd6c169b13abc6702f5cc4c17621305576f428375d5b "$root" ;;
  esac
  if [ -n "$biber_source" ]; then
    unpack "$year" biber.source "$biber_source" "$work"
    mkdir biber
    tar -xz -C biber --strip-components=1 \
      -f texmf-dist/source/bibtex/biber/biblatex-biber.tar.gz
    # The Perl libraries of Ubuntu's biber, without its other version of biber
    apt-get update
    apt-get install -y --no-install-recommends \
      libmodule-build-perl libparse-recdescent-perl \
      $(apt-cache depends biber | awk '/ Depends: lib/ { print $2 }')
    apt-get clean
    rm -rf /var/lib/apt/lists/*
    # Newer Perl rejects this line, which lacks its semicolon
    sed -i 's/{everykey} = undef$/&;/' biber/lib/Biber/Section.pm
    (cd biber && perl Build.PL && ./Build install)
  fi
  PAR_GLOBAL_TMPDIR="$work" biber --version

  if [ "$scheme" = scheme-full ]; then
    if [ "$year" = 2026 ]; then
      # A program and its modules must match, so both are of 2025
      rm -r "$root/texmf-dist/asymptote"
      unpack 2025 asymptote bd5f0eb58c63108c18e70f51d873f9573f2ffb0e47fe0cff8bd9f5b92ef3dff9 "$root"
      unpack 2025 asymptote.aarch64-linux e44f0773b19c34aceaa1cd112e7a41422ebaa309487bb125647d15814704a925 "$root"
    fi
    # Those of 2020 to 2022 were built with readline 7, which their Ubuntu lacks
    case "$year" in
      2020|2021|2022)
        ln -s libreadline.so.8 "/lib/aarch64-linux-gnu/libreadline.so.7" ;;
    esac
    "$root/bin/$arch/asy" --version
  fi
fi

"$tlmgr" path add

# shell escape as in the Overleaf images; system fonts for LuaTeX by name
cat >> "/usr/local/texlive/$year/texmf.cnf" <<EOF
shell_escape = t
OSFONTDIR = /usr/share/fonts//
EOF

cd /
rm -rf "$work"
