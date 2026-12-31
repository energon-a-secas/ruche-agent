#!/usr/bin/env bash
# Two agents on one queue, talking through it, with no account and no browser.
#
#   ./pair.sh my-queue                      # no model: the stub adapter, to check the wiring
#   ADAPTER=claude FOR=2h ./pair.sh my-queue
#
#   worker   takes the items on the queue. When nothing came for IDLE, it asks for more work.
#   planner  answers asks: files the next items of BACKLOG, and answers questions.
#
# Everything they say to each other is an item or a finding on the queue, so you can read all of it
# with `ruche asks my-queue`, or in the console once you opened the link that `ruche register`
# printed. Either half also runs alone, on another machine: they share the queue and nothing else.
#
# The first run registers an owner (ruche register --owner --agent) when this machine has no key,
# and makes the queue when it is not there. It never replaces a key you already have.
#
# Settings: BACKLOG (backlog.sample.jsonl next to this script, one item per line), ADAPTER (stub),
# FOR (10m), IDLE (30s), KINDS (every kind; or "docs review"), RUCHE_CLI (ruche), ALLOW_QUEUES (off).
# Stop with Ctrl-C: both loops give back what they hold.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
QUEUE=${1:?usage: ./pair.sh <queue>}
export RUCHE_CLI=${RUCHE_CLI:-ruche}
export ADAPTER=${ADAPTER:-stub}
export BACKLOG=${BACKLOG:-$HERE/backlog.sample.jsonl}
FOR=${FOR:-10m}
IDLE=${IDLE:-30s}
kinds=()
for k in ${KINDS:-}; do kinds+=(--kind "$k"); done

[ -z "${RUCHE_KEY:-}" ] || { echo "RUCHE_KEY is set: unset it, this script uses the key saved by ruche register" >&2; exit 1; }
"$RUCHE_CLI" whoami > /dev/null 2>&1 || "$RUCHE_CLI" register --owner --agent --name worker
"$RUCHE_CLI" overview "$QUEUE" > /dev/null 2>&1 || "$RUCHE_CLI" queue create "$QUEUE" --name "$QUEUE" > /dev/null
# The second agent has a key of its own: nobody is handed an ask they filed themselves.
planner_key=$("$RUCHE_CLI" register --owner --agent --another planner)

pids=()
stop() {
  trap - INT TERM
  for p in ${pids[@]+"${pids[@]}"}; do kill -TERM "$p" 2>/dev/null || true; done
  wait || true
}
trap 'stop; exit 143' INT TERM

"$RUCHE_CLI" watch --queue "$QUEUE" ${kinds[@]+"${kinds[@]}"} --for "$FOR" --poll 15s \
  --ask-when-idle "$IDLE" --exec "exec bash '$HERE/watch-exec.sh'" 2> >(sed 's/^/worker   /' >&2) > /dev/null &
pids+=($!)
RUCHE_KEY=$planner_key "$RUCHE_CLI" watch --queue "$QUEUE" --kind ask --for "$FOR" --poll 15s \
  --exec "exec node '$HERE/answer-asks.mjs'" 2> >(sed 's/^/planner  /' >&2) > /dev/null &
pids+=($!)
# Exit 4 is a loop that found nothing to take, which is a fine way for either to end.
for p in "${pids[@]}"; do wait "$p" || true; done
echo
echo "What they asked and answered:"
"$RUCHE_CLI" asks "$QUEUE"
