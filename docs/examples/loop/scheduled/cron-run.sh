#!/usr/bin/env bash
# One bounded run of ruche-loop.sh, for cron or launchd. Skips the run when the previous one
# is still going (mkdir is atomic everywhere; macOS has no flock).
set -u
LOCK=${LOCK:-$HOME/.cache/ruche-loop.lock}
mkdir -p "$(dirname "$LOCK")"
if ! mkdir "$LOCK" 2>/dev/null; then
  # A lock older than 2 hours is from a run that died without cleaning up.
  if [ -n "$(find "$LOCK" -maxdepth 0 -mmin +120 2>/dev/null)" ]; then rm -rf "$LOCK"; mkdir "$LOCK" || exit 0; else exit 0; fi
fi
trap 'rm -rf "$LOCK"' EXIT
# Secrets come from a file only you can read, never from the crontab line.
# shellcheck disable=SC1091
. "$HOME/.config/ruche/loop.env"        # RUCHE_URL, RUCHE_KEY, QUEUE, ANTHROPIC_API_KEY if needed
export PATH="$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"
cd "$HOME/.cache" || exit 1
# Bounded: at most 3 items and 25 minutes, so runs every 30 minutes never overlap.
MAX_ITEMS=${MAX_ITEMS:-3} MAX_WALL=${MAX_WALL:-1500} ITEM_TIMEOUT=${ITEM_TIMEOUT:-1200} \
  exec "$(dirname "$0")/../ruche-loop.sh"
