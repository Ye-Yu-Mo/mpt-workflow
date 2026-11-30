#!/usr/bin/env bash
# Safe, read-only preflight for the ops example. Run through evidence_run so the
# output and exit code are recorded.
set -euo pipefail

echo "host=$(hostname)"
echo "date=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "whoami=$(whoami)"
echo "pwd=$(pwd)"
echo "git_head=$(git rev-parse --short HEAD 2>/dev/null || echo '(no git)')"
df -h . | tail -n 1
