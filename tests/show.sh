#!/bin/sh
# Fills a separate local copy with a big made-up event, shows every feature working and refusing, and records it.
#   sh tests/show.sh          run it; the copy stays open at http://localhost:3330
#   sh tests/show.sh remove   take the copy and its made-up data away
cd "$(dirname "$0")/../deploy"
export EVENT_PORT=3330 EVENT_INBOX=3331
dc() { docker compose -p yantra2027-show -f compose.yml -f compose.local.yml -f ../tests/event/compose.yml --profile database "$@"; }
dc down -v -t 1 >/dev/null 2>&1
[ "$1" = remove ] && exit 0
dc up -d --no-build >/dev/null 2>&1 || { echo "It did not start."; exit 1; }
for i in $(seq 1 60); do curl -sf -o /dev/null http://localhost:3330/api/content && break; sleep 1; done
OUT=${OUT:-../demo-video}; mkdir -p "$OUT/frames"; rm -f "$OUT"/frames/*
SITE=http://localhost:3330 INBOX=http://localhost:3331 node ../tests/show/show.mjs "$OUT/frames"; code=$?
[ -x "$OUT/video" ] && [ "$OUT/video" -nt ../tests/show/video.swift ] || swiftc -O -suppress-warnings -o "$OUT/video" ../tests/show/video.swift || exit 1
"$OUT/video" "$OUT/frames" "$OUT/yantra-all-features.mp4"
exit $code
