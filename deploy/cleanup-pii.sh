#!/bin/bash
# Manual maintenance helper for clearing participant gender/reg_no 6+ months after the event.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "${DATABASE_URL_OWNER:-}" ]; then
  url="$DATABASE_URL_OWNER"
elif [ -r deploy/secrets/database_url_owner ]; then
  url=$(cat deploy/secrets/database_url_owner)
elif [ -r deploy/secrets/supabase_url_owner ]; then
  url=$(cat deploy/secrets/supabase_url_owner)
else
  echo "Set DATABASE_URL_OWNER or configure deploy/secrets/*_url_owner first." >&2
  exit 1
fi

psql "$url" -v ON_ERROR_STOP=1 -f deploy/cleanup-pii.sql
