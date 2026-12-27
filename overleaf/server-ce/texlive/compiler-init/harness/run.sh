#!/bin/sh
# Runs one document in the sandbox of DockerRunner.js.
# usage: run.sh <image> <document> <engine> <edits> <seed> [corrupt]
set -e
here=$(cd "$(dirname "$0")" && pwd)
init=$(dirname "$here")
clsi=$(dirname "$(dirname "$(dirname "$init")")")/services/clsi
# Binaries built from changed sources, instead of those of the image
bin=; [ ! -d "$init/bin" ] || bin="-v $init/bin:/compiler-init:ro"
image=$1
shift
id=compiler-init-check-$$
work=$id-work ctl=$id-ctl ref=$id-ref
clean() {
  docker rm -f "$id" "$id-h" >/dev/null 2>&1 || true
  docker volume rm -f $work $ctl $ref >/dev/null 2>&1 || true
}
trap clean EXIT INT TERM
docker run --rm --name "$id-h" --network none -u 0 --entrypoint sh \
  -v $work:/work -v $ctl:/ctl -v $ref:/compile "$image" \
  -c 'touch /work/keep /ctl/keep /compile/keep; chmod 0777 /work /ctl /compile' 
sandbox="--network none --cap-drop ALL --security-opt no-new-privileges
  --security-opt seccomp=$clsi/seccomp/clsi-profile.json -u 1000:1000 -e HOME=/tmp -e CLSI=1
  -e SOURCE_DATE_EPOCH=1700000000 --ulimit cpu=605:610 --log-driver none"
path='for d in /usr/local/texlive/*/bin/*; do PATH=$d:$PATH; done; export PATH;'
docker run -d --rm --name "$id" $sandbox --pids-limit 256 --memory 2g --memory-swap 2g \
  -v $work:/compile -v $ctl:/ctl $bin -w /compile \
  --entrypoint sh "$image" -c "$path exec /compiler-init/compiler-init serve /ctl /compile" >/dev/null
code=0
docker run --rm --name "$id-h" $sandbox --memory 6g \
  -v $work:/work -v $ctl:/ctl -v $ref:/compile $bin -v "$here:/harness:ro" \
  -v "$clsi/test/acceptance/fixtures/examples:/fixtures:ro" -w /tmp -e PYTHONDONTWRITEBYTECODE=1 \
  --entrypoint sh "$image" -c "$path exec python3 /harness/gate.py \"\$@\"" gate "$@" || code=$?
# The compile service went away: the container has to end by itself.
sleep 1
left=$(docker ps -q --filter "name=^$id\$")
[ -z "$left" ] || { echo "PROBLEM: container still running"; docker top "$id"; code=1; }
exit $code
