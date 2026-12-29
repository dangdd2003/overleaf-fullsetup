#!/bin/sh
# Compiles a document with each Typst of the image, with fonts by name: the last
# step of the Dockerfile, so an image that cannot compile it is not published. A
# font that is missing is a warning, which fails too. Shows the log as Typst
# writes it. Also fails when a version of versions.txt is not in the image.
#
# Usage: sh test-compile.sh <versions.txt>
set -u

work=$(mktemp -d)
failed=0

while read -r version checksums || [ -n "$version" ]; do
  if ! [ -x "/usr/local/bin/typst-$version" ]; then
    echo "MISSING: typst-$version"
    failed=1
  fi
done < "$1"

cat > "$work/main.typ" <<'TYP'
#set text(font: "Times New Roman")
= Tiếng Việt
#text(font: "Be Vietnam Pro")[Chữ] #text(font: "Source Serif 4")[Nghiêng]
#show math.equation: set text(font: "Fira Math")
#text(font: "Noto Sans CJK SC")[中文] $x^2$
TYP
cd "$work" || exit
for path in /usr/local/bin/typst*; do
  typst=${path##*/}
  if "$typst" compile --root . --font-path . -- main.typ "$typst.pdf" 2> output.log &&
    [ -s "$typst.pdf" ] && ! [ -s output.log ]; then
    echo "ok: $typst"
  else
    echo "FAILED: $typst"
    cat output.log
    failed=1
  fi
done

rm -rf "$work"
exit "$failed"
