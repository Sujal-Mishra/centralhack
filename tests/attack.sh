#!/bin/sh
# Attacks a separate throwaway copy of the platform: open endpoints, crossing roles, script and SQL injection, forged
# sessions, bad files, password guessing and floods. About two minutes. The local site and its data are not touched.
# Build the local site first; see README.md. Run it alone, since the floods use the whole computer.
cd "$(dirname "$0")/../deploy"
LOAD_CADDYFILE=$(mktemp -d /tmp/yantra-attack.XXXXXX)/Caddyfile; export LOAD_CADDYFILE
# So that one computer can pretend to be many attackers, each with an address of its own.
sed 's/{remote_host}/{http.request.header.X-Test-IP}/' ../frontend/Caddyfile > "$LOAD_CADDYFILE"
dc() { docker compose -p yantra2027-attack -f compose.yml -f compose.local.yml -f ../tests/attack/compose.yml --profile database "$@"; }
trap 'dc down -v -t 1 >/dev/null 2>&1; rm -r "$(dirname "$LOAD_CADDYFILE")"' EXIT
dc down -v -t 1 >/dev/null 2>&1
dc up -d --no-build >/dev/null 2>&1 || { echo "It did not start."; exit 1; }
SITE=http://localhost:3312 node ../tests/attack/attack.mjs "$@"
