#!/bin/bash
# Rehearses both kinds of recovery, about two minutes, on a separate throwaway copy of the platform.
set -euo pipefail
cd "$(dirname "$0")/../deploy"
export COMPOSE_PROJECT_NAME=yantra2027-recover COMPOSE_EXTRA="-f compose.local.yml -f ../tests/recover.yml"
dc() { docker compose -f compose.yml $COMPOSE_EXTRA --profile database "$@"; }
sql() { dc exec -T db psql -qAtU yantra_owner -d yantra -c "$1"; }
export BACKUPS=$(mktemp -d /tmp/yantra-recover.XXXXXX)
trap 'dc down -v -t 1 >/dev/null 2>&1; rm -rf "$BACKUPS"' EXIT
is() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: got $2, want $3"; exit 1; fi; }
dc up -d --no-build >/dev/null 2>&1
until dc logs base 2>/dev/null | grep -q 'saved base'; do sleep 1; done
add() { sql "insert into app.tracks (name, position) values ('$1', 0)" >/dev/null; }
have() { sql "select coalesce(string_agg(name, ',' order by name), 'none') from app.tracks"; }
add kept
sleep $((60 - $(date +%s) % 60)); then=$(TZ=Asia/Kolkata date '+%F %H:%M'); sleep 2
add mistake; is "both are there" "$(have)" kept,mistake
from=$(date +%s); echo YES | ./restore.sh minute "$then" | tail -3
is "back to the chosen minute" "$(have)" kept
echo "      took $(($(date +%s) - from)) seconds"
dc run --rm --no-deps -T --entrypoint bash backup /backup.sh once
made=$(ls "$BACKUPS"/*.dump.enc | tail -1)
sql "delete from app.tracks" >/dev/null; is "the track is gone" "$(have)" none
from=$(date +%s); echo YES | ./restore.sh copy "$made" | tail -2
is "back from the hourly copy" "$(have)" kept
echo "      took $(($(date +%s) - from)) seconds"
for _ in $(seq 30); do [ "$(dc ps api --format '{{.Health}}' | sort -u)" = healthy ] && break; sleep 1; done
is "the site is healthy again" "$(dc ps api --format '{{.Health}}' | sort -u)" healthy
