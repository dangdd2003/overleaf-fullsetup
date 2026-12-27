#!/bin/sh
# Runs many documents, two at a time, and appends one JSON line each to <out>.
# usage: suite.sh <out> < jobs      job: <image> <document> <engine> <edits> <seed>
here=$(cd "$(dirname "$0")" && pwd)
export here out="$1"
xargs -P 2 -L 1 sh -c '
  r=$("$here/run.sh" "$@" 2>&1) && c=0 || c=$?
  j=$(printf "%s\n" "$r" | grep "^{" | tail -1)
  o=$(printf "%s\n" "$r" | grep -v "^{" | tail -3 | tr "\n" " " | tr "\"\\\\" "  ")
  printf "{\"image\": \"%s\", \"rc\": %s, \"job\": \"%s\", \"out\": \"%s\", \"r\": %s}\n" "$1" $c "$*" "$o" "${j:-null}" >> "$out"
' job
