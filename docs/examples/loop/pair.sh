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
# and makes the queue when it is not there. The planner gets a key of its own, kept in
# ~/.config/ruche/pair-planner.key (mode 600) and used again by every later run. Nothing here
# replaces the key you already have. Opening the link stops neither key.
#
# For a queue whose keys come from you, the owner, mint two and pass both:
#   ruche key create worker --agent       ruche key create planner --agent
#   RUCHE_KEY=rk_... PLANNER_KEY=rk_... ./pair.sh my-queue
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

if [ -n "${RUCHE_KEY:-}" ] && [ -z "${PLANNER_KEY:-}" ]; then
  echo "RUCHE_KEY is set, so set PLANNER_KEY too: two agents need two keys. Or unset it, to use the key saved by ruche register" >&2
  exit 1
fi
# Out of the environment at once: what runs below hands its environment on, to an AI runtime in the end.
planner_given=${PLANNER_KEY:-}
unset PLANNER_KEY
if ! said=$("$RUCHE_CLI" whoami 2>&1 > /dev/null); then
  # Register only where there is no key at all. Where one was refused, or nobody could be asked,
  # registering would replace the keys other agents of this owner run on.
  case $said in
    *"No key on this machine"*) "$RUCHE_CLI" register --owner --agent --name worker ;;
    *) printf '%s\n' "$said" "Nothing was started and no key was replaced. Check RUCHE_KEY if it is set, or the key saved by ruche register." >&2; exit 1 ;;
  esac
fi
# --agent: never with a master key that a person may have saved on this machine.
"$RUCHE_CLI" overview "$QUEUE" > /dev/null 2>&1 || "$RUCHE_CLI" queue create "$QUEUE" --name="$QUEUE" --agent > /dev/null

# The second agent has a key of its own: nobody is handed an ask they filed themselves. An owner
# has room for few keys, so one is made once and kept.
planner_file=$HOME/.config/ruche/pair-planner.key
sees() { [ -n "$1" ] && RUCHE_KEY=$1 "$RUCHE_CLI" overview "$QUEUE" > /dev/null 2>&1; }
planner_key=${planner_given:-$(cat "$planner_file" 2> /dev/null || true)}
if ! sees "$planner_key"; then
  if [ -n "$planner_given" ]; then echo "PLANNER_KEY does not open $QUEUE" >&2; exit 1; fi
  planner_key=$("$RUCHE_CLI" register --owner --agent --another planner) || {
    echo "No key for the planner. If you own these queues, make one with: ruche key create planner --agent, and pass it as PLANNER_KEY" >&2
    exit 1
  }
  (umask 077 && printf '%s\n' "$planner_key" > "$planner_file")
fi

# Pass on the signal that came. Ctrl-C reaches both loops by itself as well, and the same signal
# twice is one stop to them, while a different one would cut short what they are giving back.
pids=()
stop() {
  trap - INT TERM
  for p in ${pids[@]+"${pids[@]}"}; do kill -"$1" "$p" 2>/dev/null || true; done
  wait || true
}
trap 'stop INT; exit 130' INT
trap 'stop TERM; exit 143' TERM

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
