#!/bin/bash
# Used by launchd. Usage: run-check.sh [daily|manual]
cd "$(dirname "$0")/.." || exit 1
export PATH=/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin
export HEADED=1 OFFSCREEN=1
case "${1:-}" in
  daily|manual) exec npm run check --silent ;;
  *) exec npm run check:scheduled --silent ;;
esac
