#!/bin/bash
# Hourly encrypted copies of the live Supabase database, kept in deploy/backups/live on this computer.
#   ./live-backup.sh start     start them; they come back by themselves whenever Docker starts
#   ./live-backup.sh status    is it working, and when was the last copy
#   ./live-backup.sh check     open the newest copy in a throwaway database and count what is in it
#   ./live-backup.sh restore FILE   replace the live database with a copy (asks first, and saves the present state)
#   ./live-backup.sh stop
set -euo pipefail
cd "$(dirname "$0")"
export BACKUPS=./backups/live
dc() { docker compose -p yantra2027-live-backup -f compose.yml -f compose.supabase.yml "$@"; }
newest() { ls -1 backups/live/*.dump.enc 2>/dev/null | tail -1; }
case "${1:-}" in
start) mkdir -p backups/live; dc up -d --no-deps backup ;;
stop) dc stop backup ;;
status) dc ps -a --format '{{.Service}}: {{.Status}}'; dc logs --no-log-prefix --tail 3 backup; echo "$(ls -1 backups/live/*.dump.enc 2>/dev/null | wc -l | tr -d ' ') copies, newest: $(newest)" ;;
check) f=$(newest); [ -n "$f" ] || { echo "There is no copy yet."; exit 1; }; echo "$f"; ./restore.sh check "$f" ;;
restore) DATABASE_ONLY=1 COMPOSE_PROJECT_NAME=yantra2027-live-backup COMPOSE_EXTRA="-f compose.supabase.yml" ./restore.sh copy "${2:-}" ;;
*) sed -n '2,7p' "$0" ;;
esac
