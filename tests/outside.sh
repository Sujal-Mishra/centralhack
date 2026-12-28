#!/bin/sh
# Pokes at the running local site the way a stranger would. Start it first; see docs/SETUP.md.
U=${1:-http://localhost:3300}; bad=0
is() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: got $2, want $3"; bad=1; fi; }
status() { curl -s --path-as-is -o /dev/null -w '%{http_code}' "$@"; }
home=$(curl -s "$U/")
is "home page" "$(status $U/)" 200
for p in /.env /api/../.env /deploy/secrets/redis_password /secrets/redis_password /Caddyfile /package.json; do
  is "$p shows only the site itself" "$(curl -s --path-as-is "$U$p" | md5 -q)" "$(printf '%s\n' "$home" | md5 -q)"
done
is "robots.txt points to the sitemap" "$(curl -s $U/robots.txt | grep -c '^Sitemap: https://.*/sitemap.xml$')" 1
is "the sitemap lists the public pages" "$(curl -s $U/sitemap.xml | grep -c '<loc>')" 5
is "and no private ones" "$(curl -s $U/sitemap.xml | grep -cE '/(api|admin|dashboard|my-team|judge|display|register)')" 0
for p in /api/admin/content /api/admin/people /api/admin/log /api/admin/log/check; do is "$p needs sign-in" "$(status $U$p)" 401; done
for p in /api/debug/pprof /api/metrics /api/ /api/users /assets/ /assets/none.js; do is "$p does not exist" "$(status $U$p)" 404; done
is "TRACE is refused" "$(status -X TRACE $U/api/me)" 404
is "made-up session is ignored" "$(curl -s -H "Cookie: yantra_session=$(printf 'A%.0s' $(seq 43))" $U/api/me)" null
is "huge upload is refused" "$(head -c 3000000 /dev/zero | curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data-binary @- $U/api/auth/sign-out)" 413
h=$(curl -sI $U/)
for x in Content-Security-Policy X-Frame-Options X-Content-Type-Options Referrer-Policy Permissions-Policy Strict-Transport-Security; do is "header $x" "$(echo "$h" | grep -ic "^$x:")" 1; done
is "no Server header" "$(echo "$h" | grep -ic '^server:')" 0
is "private answers are not cached" "$(curl -sI -X GET $U/api/me | grep -ic 'cache-control: no-store')" 1
is "only the site and the test inbox have ports" "$(docker ps --filter label=com.docker.compose.project=yantra2027 --filter publish=1-65535 --format '{{.Label "com.docker.compose.service"}}' | grep -vcE '^(web|inbox)$')" 0
is "they answer only this computer" "$(docker ps --filter label=com.docker.compose.project=yantra2027 --format '{{.Ports}}' | tr ',' '\n' | grep -- '->' | grep -vc '127.0.0.1')" 0
for p in /api/team /api/judge /api/live /api/admin/rounds /api/admin/export/all /api/admin/password /api/me/certificates /api/admin/fonts/lora-r; do is "$p needs sign-in" "$(status $U$p)" 401; done
is "web server cannot reach the database" "$(docker exec yantra2027-web-1 nc -zw2 db 5432 >/dev/null 2>&1; echo $?)" 1
is "web server cannot reach Redis" "$(docker exec yantra2027-web-1 nc -zw2 redis 6379 >/dev/null 2>&1; echo $?)" 1
exit $bad
