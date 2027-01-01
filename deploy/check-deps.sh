#!/bin/sh
# Runs read-only dependency vulnerability checks for frontend and backend without modifying lockfiles.
set -eu
cd "$(dirname "$0")/.."

echo "Checking frontend dependencies..."
(cd frontend && npm audit --audit-level=high)

echo "Checking backend dependencies..."
(cd backend && (command -v govulncheck >/dev/null 2>&1 && govulncheck ./... || go run golang.org/x/vuln/cmd/govulncheck@latest ./...))
