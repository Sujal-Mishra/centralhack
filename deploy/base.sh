#!/bin/bash
# Runs inside the base container, next to a database on this server. Keeps a week of daily starting points.
set -uo pipefail
while :; do
  to="/archive/base-$(date -u +%Y%m%d-%H%M%S)"
  if pg_basebackup -U yantra_owner -D "$to.part" -Ft -z -Xs --checkpoint=fast 2>/tmp/why; then
    mv "$to.part" "$to"; echo "saved $(basename "$to")"
    ls -d /archive/base-*[0-9] | sort -r | tail -n +8 | xargs -r rm -rf
    # Changes older than the oldest starting point are no longer needed.
    oldest=$(ls -d /archive/base-*[0-9] | sort | head -1); find /archive/wal -type f ! -newermt "$(date -u -r "$oldest" '+%F %T') - 1 hour" -delete
    sleep 86400
  else [ -s /tmp/why ] && cat /tmp/why >&2; rm -rf "$to.part"; echo "FAILED: no starting point was saved"; sleep 120; fi
done
