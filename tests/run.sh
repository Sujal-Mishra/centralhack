#!/bin/sh
# Runs the backend, database and access tests against a throwaway database.
cd "$(dirname "$0")"
docker volume create yantra2027-go >/dev/null
docker compose run --rm -e RUN="${1:-}" backend; code=$?
docker compose down -t 1 >/dev/null 2>&1
exit $code
