#!/bin/bash
# Brings the database back. Read docs/RECOVERY.md first.
#   ./restore.sh list                            what there is to go back to
#   ./restore.sh check FILE                      open a copy in a throwaway database and count what is in it
#   ./restore.sh minute "2027-02-01 10:30"       (database on this server) go back to a minute, Indian time
#   ./restore.sh copy FILE                       replace the database with an hourly copy, here or on Supabase
set -euo pipefail
cd "$(dirname "$0")"
dc() { docker compose -f compose.yml ${COMPOSE_EXTRA:-} --profile database "$@"; }   # COMPOSE_EXTRA="-f compose.desk.yml", for example
sure() { read -r -p "$1 Type YES to go on: " a; [ "$a" = YES ] || { echo "Nothing was changed."; exit 1; }; }
unlock() { openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass file:/run/secrets/backup_password -in "$1"; }
# Turns a copy into plain commands. Supabase marks its columns with a setting of its own that ordinary PostgreSQL refuses, so that is left out.
plain() { pg_restore --no-owner -f - | sed -E '/^ALTER TABLE ONLY [^ ]+ ALTER COLUMN [^ ]+ SET \(pg_attver=[0-9]+\);$/d'; }
COUNTS="select 'people ' || (select count(*) from app.users) || ', teams ' || (select count(*) from app.teams) || ', submissions ' || (select count(*) from app.submissions) || ', marks ' || (select count(*) from app.scores) || ', log entries ' || (select count(*) from app.audit_log)"
case "${1:-}" in
list)
  echo "Hourly copies:"; ls -1 "${BACKUPS:-backups}"/*.dump.enc 2>/dev/null | tail -20 || true
  echo "Starting points for going back to a minute (UTC):"; dc run --rm --no-deps -T --entrypoint bash base -c 'ls -d /archive/base-*[0-9] 2>/dev/null; echo "changes saved up to: $(ls -t /archive/wal | head -1 | xargs -I{} date -u -r /archive/wal/{})"' ;;
check)
  [ -f "$2" ] || { echo "No such file: $2"; exit 1; }
  name=yantra-check-$$; trap 'docker rm -f $name >/dev/null 2>&1' EXIT
  docker run -d --name $name -e POSTGRES_PASSWORD=x -v "$(cd "$(dirname "$2")" && pwd)/$(basename "$2"):/copy:ro" -v "$PWD/secrets/backup_password:/run/secrets/backup_password:ro" postgres:17 >/dev/null
  until docker exec $name pg_isready -q -h 127.0.0.1 -U postgres; do sleep 1; done
  docker exec $name bash -c "psql -qU postgres -c 'create role yantra_api' -c 'create schema extensions' -c 'create extension pgcrypto schema extensions'; set -o pipefail; $(declare -f unlock plain); unlock /copy | plain | psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q --single-transaction >/dev/null"
  docker exec $name psql -qAtU postgres -c "$COUNTS" ;;
minute)
  [ -n "${2:-}" ] || { echo 'Give the time, such as "2027-02-01 10:30".'; exit 1; }
  sure "The site stops, and everything after $2 (Indian time) is set aside."
  dc stop api backup base web >/dev/null 2>&1 || true
  dc exec -T db psql -qU yantra_owner -d yantra -c 'select pg_switch_wal()' >/dev/null 2>&1 || true; sleep 3
  dc stop db >/dev/null 2>&1
  keep="before-restore-$(date -u +%Y%m%d-%H%M%S)"
  dc run --rm --no-deps -T -e WHEN="$2:00+05:30" -e KEEP="$keep" --user root --entrypoint bash db -c '
    set -e
    at=$(date -d "$WHEN" +%s); from=
    for b in $(ls -d /archive/base-*[0-9] | sort); do [ "$(date -r "$b" +%s)" -le "$at" ] && from=$b; done
    [ -n "$from" ] || { echo "There is no starting point before that time."; exit 1; }
    echo "Starting from $(basename "$from")"
    d=/var/lib/postgresql/data; mkdir -p "/archive/$KEEP"; mv $d/* "/archive/$KEEP/"
    tar xzf "$from/base.tar.gz" -C $d; mkdir -p $d/pg_wal; tar xzf "$from/pg_wal.tar.gz" -C $d/pg_wal
    q=$(printf "\\047")
    { echo "restore_command = ${q}cp /archive/wal/%f %p${q}"; echo "recovery_target_time = ${q}$WHEN${q}"; echo "recovery_target_action = promote"; } >> $d/postgresql.auto.conf
    touch $d/recovery.signal; chown -R postgres $d; chmod 700 $d' || { echo "The old database was not changed."; dc up -d >/dev/null 2>&1; exit 1; }
  dc up -d --no-build db >/dev/null 2>&1
  tries=0
  until [ "$(dc exec -T db psql -qAtU yantra_owner -d yantra -c 'select pg_is_in_recovery()' 2>/dev/null)" = f ]; do
    tries=$((tries + 1)); [ $tries -lt 1800 ] || { echo "The database has not come back after half an hour. Its messages:"; dc logs --tail 5 db; echo "The old one is safe in the archive as $keep."; exit 1; }
    sleep 1
  done
  dc exec -T db psql -qAtU yantra_owner -d yantra -c "alter system reset recovery_target_time" -c "alter system reset restore_command" -c "alter system reset recovery_target_action"
  dc exec -T db psql -qAtU yantra_owner -d yantra -c "$COUNTS"
  dc up -d --no-build >/dev/null 2>&1
  echo "Done. The database from before is kept in the archive as $keep. Delete it once you are sure." ;;
copy)
  [ -f "$2" ] || { echo "No such file: $2"; exit 1; }
  file=$(basename "$2")
  sure "Everything in the database is replaced with $file."
  [ -n "${DATABASE_ONLY:-}" ] || dc stop api >/dev/null 2>&1 || true   # DATABASE_ONLY: the site itself runs elsewhere
  dc run --rm --no-deps -T --entrypoint bash backup /backup.sh once || sure "The present database could not be copied first."
  dc run --rm --no-deps -T --entrypoint bash backup -c "set -euo pipefail; $(declare -f unlock plain); $(sed -n '/^connect()/,/^}/p' backup.sh)
    connect
    psql \"\$url\" -qc 'create schema if not exists extensions' -c 'create extension if not exists pgcrypto schema extensions'
    unlock '/backups/$file' > /tmp/copy
    (echo 'set client_min_messages = warning; drop schema if exists app cascade; drop schema if exists migrations cascade;'; plain < /tmp/copy) | psql \"\$url\" -v ON_ERROR_STOP=1 -q --single-transaction >/dev/null
    psql \"\$url\" -qAtc \"$COUNTS\""
  [ -n "${DATABASE_ONLY:-}" ] || dc up -d --no-build api >/dev/null 2>&1
  echo "Done." ;;
*) sed -n '2,7p' "$0" ;;
esac
