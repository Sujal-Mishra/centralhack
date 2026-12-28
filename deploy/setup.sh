#!/bin/sh
# Creates the secrets folder. Safe to run again: it never replaces a file that is already there.
set -eu
cd "$(dirname "$0")"
mkdir -p secrets
chmod 700 secrets
# The folder is closed to other accounts; the files are readable so the containers' own user can open them.
umask 022
new() { [ -e "secrets/$1" ] || { printf '%s' "$2" > "secrets/$1"; echo "created secrets/$1"; }; }
random() { openssl rand -hex 32; }
new db_owner_password "$(random)"
new redis_password "$(random)"
new database_url_owner "postgres://yantra_owner:$(cat secrets/db_owner_password)@db:5432/yantra?sslmode=disable"
new database_url_api "postgres://yantra_api:$(random)@db:5432/yantra?sslmode=disable"
new redis_url "redis://:$(cat secrets/redis_password)@redis:6379/0"
# Filled in by hand; see docs/SETUP.md.
new google_client_id ""
new google_client_secret ""
new default_admin_email ""
new supabase_ca ""
new smtp_url ""
new backup_password "$(random)"
mkdir -p backups
