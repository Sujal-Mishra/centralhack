#!/bin/sh
# Runs a whole event through the real pages, from creating a team to downloading a certificate, on a separate
# throwaway copy of the platform. Build the local site first; see README.md.
cd "$(dirname "$0")/../deploy"
export EVENT_PORT="${EVENT_PORT:-3310}" EVENT_INBOX="${EVENT_INBOX:-3311}"
dc() { docker compose -p yantra2027-event -f compose.yml -f compose.local.yml -f ../tests/event/compose.yml --profile database "$@"; }
trap 'dc down -v -t 1 >/dev/null 2>&1' EXIT
dc up -d --no-build >/dev/null 2>&1 || { echo "It did not start."; exit 1; }
SITE=http://localhost:$EVENT_PORT INBOX=http://localhost:$EVENT_INBOX node ../tests/event/walk.mjs "$@"; code=$?
[ $code = 0 ] || dc logs --no-log-prefix api 2>/dev/null | grep -E '"level":"(ERROR|WARN)"' | tail -20
exit $code
