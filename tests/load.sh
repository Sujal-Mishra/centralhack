#!/bin/sh
# Load, load-balancing and failover tests, about two and a half minutes. They run on a separate throwaway copy of
# the platform with its own database, so the local site and its data are not touched.
# Build the local site first; see README.md.
#   CORES=2 tests/load.sh         the whole site shares 2 processor cores, like a small server; the crowd uses the others
#   CORES=2 tests/load.sh climb   more and more people at once, to see where it slows down
if [ -n "${CORES:-}" ]; then
  all=$(docker info --format '{{.NCPU}}'); [ "$CORES" -lt "$all" ] || { echo "Docker has only $all cores."; exit 1; }
  export SITE_CPUS="0-$((CORES - 1))" LOAD_CPUS="$CORES-$((all - 1))"; echo "The site has $CORES cores."
fi
cd "$(dirname "$0")/../deploy"
LOAD_CADDYFILE=$(mktemp -d /tmp/yantra-load.XXXXXX)/Caddyfile; export LOAD_CADDYFILE
# The limits count requests per visitor address. Here every pretend visitor needs an address of their own.
sed 's/{remote_host}/{http.request.header.X-Test-IP}/' ../frontend/Caddyfile > "$LOAD_CADDYFILE"
dc() { docker compose -p yantra2027-load -f compose.yml -f compose.local.yml -f ../tests/load/compose.yml --profile database "$@"; }
trap 'dc --profile load down -v -t 1 >/dev/null 2>&1; rm -r "$(dirname "$LOAD_CADDYFILE")"' EXIT
dc up -d --no-build >/dev/null 2>&1 || { echo "It did not start."; exit 1; }
sleep 2
run() { dc --profile load run --rm -T load go run . "$@"; }
bad=0
if [ "${1:-}" = climb ]; then
  for n in 2000 4000 6000 8000 12000; do
    echo "$((n * 4 / 5)) visitors and $((n / 5)) students at once:"
    ( sleep 9; docker stats --no-stream --format '  {{.Name}} {{.CPUPerc}} {{.MemUsage}}' $(dc ps -q web api db redis) ) &
    run 13 $((n * 4 / 5)) $((n / 5)) 5 || bad=1; wait $!
  done
  exit $bad
fi
if [ "${1:-}" != rush ]; then   # "tests/load.sh rush" runs only the last part
echo "2,000 visitors and 500 students at once:"
( sleep 14; docker stats --no-stream --format '  {{.Name}} {{.CPUPerc}} {{.MemUsage}}' $(dc ps -q) ) &
run 20 2000 500 0 || bad=1; wait $!
echo "One backend copy is killed under load, then comes back; then the other:"
( sleep 6; docker kill yantra2027-load-api-1; sleep 5; docker start yantra2027-load-api-1; sleep 6; docker kill yantra2027-load-api-2 ) >/dev/null 2>&1 &
run 22 1000 300 5 || bad=1; wait $!
docker start yantra2027-load-api-2 >/dev/null
echo "Redis stops under load:"
( sleep 6; docker stop -t 1 yantra2027-load-redis-1 ) >/dev/null 2>&1 &
run 15 1000 300 5 || bad=1; wait $!
docker start yantra2027-load-redis-1 >/dev/null; sleep 3
fi
echo "8,000 people sign in, 1,500 teams form, and every team submits in the last seconds:"
( sleep 25; docker stats --no-stream --format '  {{.Name}} {{.CPUPerc}} {{.MemUsage}}' $(dc ps -q) ) &
run rush || bad=1; wait $!
exit $bad
