#!/bin/bash
# Used by launchd. Usage: run-check.sh [daily]
cd "$(dirname "$0")/.." || exit 1
export PATH=/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin
export HEADED=1 OFFSCREEN=1
[ "$1" = "daily" ] && export REPORT_NO_SLOTS=1
exec npm run check --silent
