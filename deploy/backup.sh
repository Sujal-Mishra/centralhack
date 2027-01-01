#!/bin/bash
# Runs inside the backup container. Copies the database, encrypts the copy, checks it opens, and tidies up:
# every copy is kept for two days, then the last one of each day for 60 days.
set -uo pipefail
umask 077
# Splits the database address, so that the password never stands in a command, where other accounts could read it.
connect() {
  local all rest auth pass
  all=$(cat /run/secrets/database_url_owner); rest=${all#*://}; auth=${rest%%/*}; auth=${auth%@*}; pass=${auth#*:}; pass=${pass//\\/\\\\}
  printf -v PGPASSWORD '%b' "${pass//%/\\x}"; export PGPASSWORD
  url="${all%%://*}://${auth%%:*}@${rest#"$auth"@}"
}
connect
# The check reads each copy to its end: stopping early would make a good copy look like a failed one.
once() {
  local out="/backups/yantra-$(date -u +%Y%m%d-%H%M%S).dump.enc"
  PGCONNECT_TIMEOUT=20 pg_dump "$url" --format=custom --schema=app --schema=migrations 2>/tmp/why \
    | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass file:/run/secrets/backup_password -out "$out.part" \
    && openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass file:/run/secrets/backup_password -in "$out.part" 2>/dev/null | { pg_restore --list 2>/dev/null; cat >/dev/null; } | grep 'TABLE DATA app users' >/dev/null \
    && mv "$out.part" "$out" && echo "saved $(basename "$out")" || { [ -s /tmp/why ] && cat /tmp/why >&2; rm -f "$out.part"; echo "FAILED: the database was not copied"; return 1; }
  find /backups -name 'yantra-*.dump.enc' -mtime +60 -delete
  # Older than two days: keep only the last of each day.
  local day last=""
  for f in $(find /backups -name 'yantra-*.dump.enc' -mtime +1 | sort -r); do
    day=$(basename "$f" | cut -c8-15); [ "$day" = "$last" ] && rm -f "$f"; last=$day
  done
}
if [ "${1:-}" = once ]; then once; exit; fi
# Waits by the clock in short steps: on a laptop that slept, one long wait would start counting again from where it stopped.
while :; do
  if once; then next=$(($(date +%s) + EVERY)); while [ "$(date +%s)" -lt "$next" ]; do sleep 20; done; else sleep 120; fi
done
