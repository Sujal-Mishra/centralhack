#!/bin/sh
# Puts the settings for Vercel in one file to import there. It never holds the database owner's address.
set -eu
cd "$(dirname "$0")"
python3 - <<'P'
import os
def v(name):
    try: return open('secrets/' + name).read().strip()
    except FileNotFoundError: return ''
rows = [('SITE_URL', v('vercel_site') or 'https://centralhack-black.vercel.app'), ('PORT', '8000'), ('GOOGLE_CLIENT_ID', v('google_client_id')), ('GOOGLE_CLIENT_SECRET', v('google_client_secret')),
        ('DATABASE_URL_API', v('supabase_url_api')), ('SUPABASE_CA', v('supabase_ca').replace('\r', '').replace('\n', '\\n')), ('SMTP_URL', v('smtp_url'))]
with open(os.open('secrets/vercel.env', os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as f:
    for k, x in rows: f.write(f'{k}="{x}"\n' if x else f'# {k} is still missing\n')
P
echo "Settings for Vercel: deploy/secrets/vercel.env (send it to nobody)"
