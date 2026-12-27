#!/bin/sh
# usage: lifecycle.sh <image> <engine> [cpu seconds] [script]
here=$(cd "$(dirname "$0")" && pwd)
init=$(dirname "$here")
clsi=$(dirname "$(dirname "$(dirname "$init")")")/services/clsi
bin=; [ ! -d "$init/bin" ] || bin="-v $init/bin:/compiler-init:ro"
id=compiler-init-check-life-$$
trap 'docker rm -f $id >/dev/null 2>&1; sleep 1; docker volume rm -f $id-w $id-c >/dev/null 2>&1' EXIT
path='for d in /usr/local/texlive/*/bin/*; do PATH=$d:$PATH; done; export PATH;'
docker run --rm --name $id --network none -u 0 --entrypoint sh -v $id-w:/compile -v $id-c:/ctl "$1" \
  -c "touch /compile/keep /ctl/keep; chmod 0777 /compile /ctl"
docker run -d --rm --name $id --network none --cap-drop ALL --security-opt no-new-privileges \
  --security-opt "seccomp=$clsi/seccomp/clsi-profile.json" -u 1000:1000 -e HOME=/tmp -e PYTHONDONTWRITEBYTECODE=1 \
  --ulimit cpu=${3:-60}:$((${3:-60} + 5)) --pids-limit 256 --memory 2g --memory-swap 2g \
  -v $id-w:/compile -v $id-c:/ctl $bin -v "$here:/harness:ro" -w /compile \
  --entrypoint sh "$1" -c "$path exec /compiler-init/compiler-init serve /ctl /compile" >/dev/null
(while sleep .5 && docker exec $id sh -c '[ ! -s /ctl/kill ] || { kill -9 $(cat /ctl/kill); rm -f /ctl/kill; }' 2>/dev/null; do :; done) &
docker exec -u 0 $id sh -c "$path exec python3 /harness/${4:-lifecycle.py} $2"
n=0
while docker ps --format '{{.Names}}' | grep -q "^$id\$"; do
  n=$((n + 1))
  [ $n -lt 100 ] || { echo "BAD: container still running"; docker top $id; exit 1; }
  sleep .1
done
echo "container ended with its client after $n x 0.1 s"
