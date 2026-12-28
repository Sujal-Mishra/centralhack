#!/bin/sh
# Connects the site to Supabase and Google. It asks for the secret parts here, hides them as you
# paste, and writes them only to the secrets folder. Run it again to change something.
set -eu
cd "$(dirname "$0")"
./setup.sh
umask 022
old=$(stty -g); trap 'stty "$old"; echo' EXIT INT TERM
ask() { printf '%s\n> ' "$1"; IFS= read -r reply; }
hidden() { printf '%s (nothing will show as you paste)\n> ' "$1"; stty -echo; IFS= read -r reply; stty "$old"; echo; }

echo "Press Return to leave anything as it is."
ask "Supabase session pooler address, starting with postgresql:// (Return: $( [ -s secrets/supabase_url_owner ] && echo keep the saved one || echo the CENTRAL HACK project))"
address=$reply
hidden "Supabase database password"
password=$reply
if [ -n "$password" ]; then
  [ -n "$address" ] || address='postgresql://postgres.hwvfjeeobbmicqxykavx:[YOUR-PASSWORD]@aws-0-eu-west-1.pooler.supabase.com:5432/postgres'
  # Python only takes the address apart; the password goes in through the environment, not the command line.
  ADDRESS=$address PASSWORD=$password API_PASSWORD=$(openssl rand -hex 32) python3 - <<'P'
import os, re, sys
from urllib.parse import quote
m = re.match(r'^postgres(?:ql)?://postgres\.([a-z0-9]+)[:@].*?([a-z0-9.-]+\.pooler\.supabase\.com):5432/postgres', os.environ['ADDRESS'])
if not m: sys.exit('That is not a session pooler address. In Supabase: Connect, Direct, Session pooler.')
# Changes to the tables use the session pooler. The site uses the transaction pooler (6543), which lets
# several copies of the backend share the plan's few connections.
end = lambda port: f'@{m[2]}:{port}/postgres?sslmode=verify-full&sslrootcert=/run/secrets/supabase_ca'
open('secrets/supabase_url_owner', 'w').write(f'postgres://postgres.{m[1]}:{quote(os.environ["PASSWORD"], safe="")}{end(5432)}')
open('secrets/supabase_url_api', 'w').write(f'postgres://yantra_api.{m[1]}:{os.environ["API_PASSWORD"]}{end(6543)}')
print('Saved the database addresses.')
P
fi
ask "Supabase certificate file. Drag the downloaded .crt file here"
[ -s secrets/supabase_ca ] && [ -z "$reply" ] && echo "Keeping the saved certificate."
cert=$(printf '%s' "$reply" | sed "s/^ *'//; s/' *\$//; s/\\\\ / /g; s/ *\$//")
if [ -n "$cert" ]; then
  if grep -q 'BEGIN CERTIFICATE' "$cert" && ! grep -q 'PRIVATE KEY' "$cert"; then cat "$cert" > secrets/supabase_ca; echo "Saved the certificate."; else echo "That is not a certificate file."; exit 1; fi
fi
hidden "Google client secret"
[ -z "$reply" ] || { printf '%s' "$reply" > secrets/google_client_secret; echo "Saved the Google secret."; }
ask "Email server for codes, as host:port, such as smtp.gmail.com:587 (Return: $( [ -s secrets/smtp_url ] && echo keep the saved one || echo set it up later))"
if [ -n "$reply" ]; then
  server=$reply; ask "Its username"; user=$reply; ask "The address the emails come from"; from=$reply; hidden "Its password"
  SERVER=$server MAILER=$user FROM=$from PASSWORD=$reply python3 - <<'P'
import os, re, sys
from urllib.parse import quote
s = os.environ['SERVER'].strip()
if not re.match(r'^[a-z0-9.-]+:\d+$', s): sys.exit('That is not a host and port.')
kind = 'smtps' if s.endswith(':465') else 'smtp'
open('secrets/smtp_url', 'w').write(f'{kind}://{quote(os.environ["MAILER"].strip(), safe="")}:{quote(os.environ["PASSWORD"], safe="")}@{s}?from={quote(os.environ["FROM"].strip(), safe="")}')
print('Saved the email server.')
P
fi
if [ ! -s secrets/default_admin_email ]; then
  ask "Default admin's VIT email. This is permanent once the site starts"
  if printf '%s' "$reply" | grep -Eqi '^[^@ ]+@(vit|vitstudent)\.ac\.in$'; then
    first=$reply; ask "Type it once more"
    if [ "$first" = "$reply" ]; then printf '%s' "$reply" > secrets/default_admin_email; echo "Saved the admin."; else echo "They differ, so nothing was saved."; fi
  elif [ -n "$reply" ]; then echo "Not a VIT address, so nothing was saved."; fi
fi
./vercel-env.sh
echo
for f in supabase_url_owner supabase_url_api supabase_ca google_client_id google_client_secret default_admin_email; do
  if [ -s "secrets/$f" ]; then echo "ready    $f"; else echo "MISSING  $f"; fi
done
[ -s secrets/smtp_url ] && echo "ready    smtp_url" || echo "later    smtp_url (needed for emailed codes)"
