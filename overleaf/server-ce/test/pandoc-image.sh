#!/bin/bash
# Builds the Pandoc image and converts documents with it, under the
# restrictions clsi's DockerRunner applies (and its conversions limits).
#
#   overleaf/server-ce/test/pandoc-image.sh [image to test instead of building]

set -euo pipefail

SERVER_CE=$(cd "$(dirname "$0")/.." && pwd)
SECCOMP="$SERVER_CE/../services/clsi/seccomp/clsi-profile.json"
IMAGE=${1:-}
if [[ -z $IMAGE ]]; then
  IMAGE=pandoc:smoke
  docker build -t "$IMAGE" - < "$SERVER_CE/Dockerfile.pandoc"
fi

DIR=$(mktemp -d "${TMPDIR:-/tmp}/pandoc-smoke.XXXXXX")
MOUNT_DIR=$DIR
if [[ -n ${HOST_TMPDIR:-} ]]; then
  MOUNT_DIR="${HOST_TMPDIR%/}/$(basename "$DIR")"
fi
cleanup() {
  # files the container wrote belong to its user, so it removes them itself
  run sh -c 'rm -rf /compile/*' 2> /dev/null || true
  rm -rf "$DIR" || true
}
trap cleanup EXIT
chmod 0777 "$DIR"

run() {
  docker run --rm --network none --cap-drop ALL \
    --security-opt no-new-privileges --security-opt "seccomp=$SECCOMP" \
    --memory 1g --memory-swap 1g --cpus 1 --pids-limit 256 \
    --user "${RUN_AS:-tex}" --env HOME=/tmp \
    --volume "$MOUNT_DIR:/compile" "$IMAGE" "$@"
}
fail() {
  echo "FAILED: $*" >&2
  exit 1
}
expect() {
  grep -q -- "$2" "$DIR/$1" || fail "'$2' is missing from $1"
}

echo '\input{chương}' > "$DIR/body.tex"
echo 'Xin chào $x^2$.' > "$DIR/chương.tex"
cat > "$DIR/main.tex" <<'TEX'
\documentclass{article}
\usepackage{graphicx}
\begin{document}
\section{Intro}\input{body}
\includegraphics{text.svg}
\end{document}
TEX
svg() {
  echo "<svg xmlns='http://www.w3.org/2000/svg' width='200' height='50'><text x='5' y='35' font-size='28'>$1</text></svg>"
}
svg 'Biểu đồ' > "$DIR/text.svg"
svg '' > "$DIR/blank.svg"
chmod a+r "$DIR"/*

# clsi deletes what the container wrote, so both user names need its uid
for user in tex www-data; do
  [[ $(RUN_AS=$user run id -u) == 33 ]] || fail "$user is not uid 33"
done

for type in docx markdown html; do
  run pandoc main.tex --output "out.$type" --from latex --to "$type" --standalone
done
expect out.markdown 'Xin chào'
expect out.html '<h1.*Intro'

run pandoc out.docx --output docx.tex --from docx+citations --to latex --standalone --extract-media=.
expect docx.tex 'section{Intro}'
expect docx.tex 'Xin chào'
run pandoc out.markdown --output md.tex --from markdown --to latex --standalone
expect md.tex 'section{Intro}'

# Word shows the PNG copy of an SVG, whose text is blank without a font
for name in text blank; do run rsvg-convert "$name.svg" --output "$name.png"; done
! cmp -s "$DIR/text.png" "$DIR/blank.png" || fail 'SVG text is not rendered'
run pandoc main.tex --output out.docx --from latex
run zip -qr out.zip out.docx docx.tex
[[ -s $DIR/out.zip ]] || fail 'zip wrote nothing'

if run pandoc out.zip --output bad.tex --from docx 2> "$DIR/error.txt" &&
  grep -q 'Intro' "$DIR/bad.tex"; then
  fail 'a file that is not a Word document was converted'
fi

echo "OK: $IMAGE ($(run pandoc --version | head -n 1), $(docker image inspect "$IMAGE" --format '{{.Architecture}}'))"
