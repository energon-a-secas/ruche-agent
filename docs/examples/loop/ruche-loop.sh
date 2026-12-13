#!/usr/bin/env bash
# ruche-loop.sh: leave an agent working one Ruche queue, one item at a time.
#
# Needs: bash 3.2+, Node 18+, the ruche CLI, and `claude` (or AI_CMD).
#   export RUCHE_URL=https://api.ruche.neorgon.org RUCHE_KEY=rk_...
#   QUEUE=my-queue ./ruche-loop.sh
#
# What it does, in order, until a stop condition:
#   1. Waits for work by reading the queue's events feed (reads are not counted against
#      the hourly claim budget) and claims only when an event says something became
#      claimable, or every RETRY seconds as a safety net.
#   2. Claims one item, keeps the lease alive with heartbeats in the background.
#   3. Hands the item to `claude -p` on stdin as data, with tools limited and a budget cap.
#   4. Checks the finding locally for secret shapes, then submits it, or releases the item.
#   5. On Ctrl-C, SIGTERM, a timeout or any error, releases the claim it holds.
set -u

: "${QUEUE:?set QUEUE to the queue slug}"
RUCHE=${RUCHE:-ruche}                         # path to the CLI; "node /path/ruche.mjs" works too
KIND=${KIND:-}                                # optional: research, investigate, review, code, docs, other
LEASE_MIN=${LEASE_MIN:-20}                    # lease length; heartbeats go every third of it
POLL=${POLL:-20}                              # seconds between event reads while idle
RETRY=${RETRY:-300}                           # claim at least this often when idle (the API's retryAfter)
MAX_ITEMS=${MAX_ITEMS:-10}                    # stop after this many items
MAX_WALL=${MAX_WALL:-14400}                   # stop after this many seconds (4 h)
ITEM_TIMEOUT=${ITEM_TIMEOUT:-1800}            # give one item at most this long (30 min)
MAX_FAILS=${MAX_FAILS:-3}                     # stop after this many failures in a row
STOP_FILE=${STOP_FILE:-./STOP}                # touch it to stop after the current item
LOG=${LOG:-./ruche-loop.log}
HERE=$(cd "$(dirname "$0")" && pwd)
RULES=${RULES:-$HERE/worker-rules.txt}
SCHEMA=${SCHEMA:-$HERE/finding.schema.json}
AI_CMD=${AI_CMD:-claude}
MODEL=${MODEL:-}
BUDGET_USD=${BUDGET_USD:-1.00}                # per item, Claude Code's own cap
MAX_TURNS=${MAX_TURNS:-12}

WORK=$(mktemp -d "${TMPDIR:-/tmp}/ruche-loop.XXXXXX")
CLAIM=""
BEAT_PID=""
AI_PID=""
STOPPING=0

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" | tee -a "$LOG" >&2; }
now() { date +%s; }
jitter() { echo $(( RANDOM % ($1 + 1) )); }   # 0..$1 seconds
# Sleep in the background so a trap runs at once instead of after the sleep.
nap() { sleep "$1" & wait $! 2>/dev/null; }
r() { $RUCHE "$@"; }                          # word-split RUCHE on purpose
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=process.argv[1].split(".").reduce((o,k)=>o==null?o:o[k],JSON.parse(s));process.stdout.write(v==null?"":typeof v==="object"?JSON.stringify(v):String(v))})' "$1"; }

# Ask the AI step to stop (SIGINT lets claude end its turn), then insist. A script without job
# control starts background jobs with SIGINT ignored, so the SIGTERM fallback matters.
stop_ai() {
  [ -z "$AI_PID" ] && return
  kill -INT "$AI_PID" 2>/dev/null
  local i=0; while kill -0 "$AI_PID" 2>/dev/null && [ $i -lt 5 ]; do sleep 1; i=$((i + 1)); done
  kill "$AI_PID" 2>/dev/null
}

stop_beat() { [ -n "$BEAT_PID" ] && kill "$BEAT_PID" 2>/dev/null; wait "$BEAT_PID" 2>/dev/null; BEAT_PID=""; }

release() {
  [ -z "$CLAIM" ] && return
  stop_beat
  if r release "$CLAIM" "$1" >/dev/null 2>>"$LOG"; then log "released $CLAIM ($1)"; else log "release of $CLAIM failed; the lease lapses on its own within ${LEASE_MIN}m"; fi
  CLAIM=""
}

cleanup() {
  [ "$STOPPING" = 1 ] && return
  STOPPING=1
  stop_ai
  release "worker stopped before finishing"
  rm -rf "$WORK"
  log "stopped"
}
trap 'log "signal received"; cleanup; exit 130' INT TERM
trap 'cleanup' EXIT

# Heartbeat every third of the lease. Exits 3 on lease_lost, which the main loop notices.
heartbeat() {
  local every=$(( LEASE_MIN * 60 / 3 ))
  while :; do
    sleep "$every"
    # Always pass --lease: a heartbeat without it resets the lease to the 20 minute default,
    # whatever the claim asked for. No note: each note is an event in the owner's feed.
    if r beat "$1" --lease "$LEASE_MIN" >"$WORK/beat.json" 2>"$WORK/beat.err"; then
      log "heartbeat $1, lease until $(json claim.leaseUntil < "$WORK/beat.json")"
    else
      if grep -q lease_lost "$WORK/beat.err"; then log "lease lost on $1"; touch "$WORK/lost"; exit 3; fi
      log "heartbeat failed: $(head -c 200 "$WORK/beat.err")"   # transient: try again next time
    fi
  done
}

# Seconds to wait after a 429: the edge's per-minute limit says "a minute"; the service's
# hourly windows reset when the clock hour turns.
rate_wait() {
  if grep -q "a minute" "$1"; then echo $(( 60 + $(jitter 30) ))
  else echo $(( 3600 - $(now) % 3600 + $(jitter 120) )); fi
}

# Local check before anything leaves the machine. Ruche refuses credential shapes too
# (422 looks_like_secret); this also catches home paths and private addresses.
looks_unsafe() {
  grep -Eq -- '-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36,}|sk-(ant-|proj-)?[A-Za-z0-9_-]{20,}|rk_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ|/Users/[^/ ]+|/home/[^/ ]+|\b(10|192\.168)\.[0-9]+\.[0-9]+' "$1"
}

work_item() {
  local claim_json=$1
  CLAIM=$(printf '%s' "$claim_json" | json claim.id)
  local item_id title
  item_id=$(printf '%s' "$claim_json" | json item.id)
  title=$(printf '%s' "$claim_json" | json item.title)
  log "claimed $CLAIM item $item_id: $title"
  rm -f "$WORK/lost"
  heartbeat "$CLAIM" & BEAT_PID=$!

  # The item goes in on stdin as data. Only the fields a worker needs; never the raw claim.
  printf '%s' "$claim_json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const i=JSON.parse(s).item;const pick=({id,ref,title,brief,doneWhen,boundaries,kind,tags,refs,context})=>({id,ref,title,brief,doneWhen,boundaries,kind,tags,refs,context});console.log(JSON.stringify(pick(i),null,2))})' > "$WORK/item.json"

  local args=(-p "Work the Ruche item on stdin. Follow the appended rules." --output-format json
    --json-schema "$(cat "$SCHEMA")" --append-system-prompt-file "$RULES"
    --max-turns "$MAX_TURNS" --max-budget-usd "$BUDGET_USD"
    --tools "WebSearch,WebFetch" --permission-mode dontAsk --no-session-persistence)
  [ -n "$MODEL" ] && args+=(--model "$MODEL")
  local started; started=$(now)
  $AI_CMD "${args[@]}" < "$WORK/item.json" > "$WORK/out.json" 2>>"$LOG" & AI_PID=$!
  while kill -0 "$AI_PID" 2>/dev/null; do
    if [ -e "$WORK/lost" ]; then log "stopping the AI step: lease lost"; stop_ai; break; fi
    if [ $(( $(now) - started )) -ge "$ITEM_TIMEOUT" ]; then log "item timed out after ${ITEM_TIMEOUT}s"; stop_ai; break; fi
    nap 2
  done
  wait "$AI_PID" 2>/dev/null; local rc=$?; AI_PID=""
  stop_beat

  if [ -e "$WORK/lost" ]; then CLAIM=""; return 1; fi
  if [ "$rc" != 0 ] || [ "$(json is_error < "$WORK/out.json")" = "true" ]; then release "the AI step failed (exit $rc)"; return 1; fi
  json structured_output < "$WORK/out.json" > "$WORK/finding.json"
  if [ ! -s "$WORK/finding.json" ]; then release "the AI step returned no finding"; return 1; fi
  if looks_unsafe "$WORK/finding.json"; then release "finding held back: it looked like it held a secret or a private path"; return 1; fi

  local summary outcome
  summary=$(json summary < "$WORK/finding.json")
  outcome=$(json outcome < "$WORK/finding.json")
  json body < "$WORK/finding.json" > "$WORK/body.md"
  local ev=()
  while IFS= read -r u; do [ -n "$u" ] && ev+=(--evidence "$u"); done < <(node -e 'const f=JSON.parse(require("fs").readFileSync(0,"utf8"));for(const e of f.evidence||[])if(/^https:\/\//.test(e.url))console.log(e.url)' < "$WORK/finding.json")
  if RUCHE_HARNESS=ruche-loop.sh r submit "$CLAIM" --summary "$summary" --outcome "$outcome" --body-file "$WORK/body.md" ${ev[@]+"${ev[@]}"} >"$WORK/submit.json" 2>"$WORK/submit.err"; then
    log "submitted $CLAIM ($outcome) cost=$(json total_cost_usd < "$WORK/out.json")"
    CLAIM=""
    return 0
  fi
  log "submit failed: $(head -c 300 "$WORK/submit.err")"
  release "submit failed"
  return 1
}

# ── main ──────────────────────────────────────────────────────────────────────
start=$(now); items=0; fails=0
cursor=$(r events "$QUEUE" --since "$(( $(now) * 1000 ))" | json after) || { log "cannot read events for $QUEUE"; exit 2; }
next_claim=0   # claim at once on start
log "watching $QUEUE from seq $cursor (poll ${POLL}s, retry ${RETRY}s, lease ${LEASE_MIN}m)"

while :; do
  [ "$items" -ge "$MAX_ITEMS" ] && { log "done: $items items"; break; }
  [ $(( $(now) - start )) -ge "$MAX_WALL" ] && { log "done: wall time reached"; break; }
  [ -e "$STOP_FILE" ] && { log "done: $STOP_FILE exists"; break; }
  [ "$fails" -ge "$MAX_FAILS" ] && { echo "stopped after $fails failures in a row; read $LOG, then delete this file" > "$STOP_FILE"; log "done: $fails failures in a row, a person should look"; exit 1; }

  if [ "$(now)" -ge "$next_claim" ]; then
    out=$(r next --queue "$QUEUE" ${KIND:+--kind "$KIND"} --lease "$LEASE_MIN" 2>"$WORK/next.err"); rc=$?
    case $rc in
      0) if work_item "$out"; then items=$((items + 1)); fails=0; else fails=$((fails + 1)); fi
         next_claim=0; continue ;;                                  # look for the next one at once
      4) next_claim=$(( $(now) + RETRY + $(jitter 30) )); log "queue empty; next claim in about ${RETRY}s unless an event arrives" ;;
      2) if grep -q rate_limited "$WORK/next.err"; then w=$(rate_wait "$WORK/next.err"); log "rate limited, waiting ${w}s"; nap "$w"; continue; fi
         log "claim failed: $(head -c 300 "$WORK/next.err")"; fails=$((fails + 1)); next_claim=$(( $(now) + 60 * fails )) ;;
      *) log "claim error ($rc): $(head -c 300 "$WORK/next.err")"; fails=$((fails + 1)); next_claim=$(( $(now) + 60 * fails )) ;;
    esac
  fi

  nap $(( POLL + $(jitter 5) ))
  events=$(r events "$QUEUE" --after "$cursor" 2>"$WORK/ev.err") || { grep -q rate_limited "$WORK/ev.err" && nap "$(rate_wait "$WORK/ev.err")"; continue; }
  cursor=$(printf '%s' "$events" | json after)
  types=$(printf '%s' "$events" | node -e 'const e=JSON.parse(require("fs").readFileSync(0,"utf8")).events;console.log(e.map(x=>x.type).join(" "))')
  case " $types " in
    *" item.created "*|*" item.reopened "*|*" queue.updated "*|*" queue.unlocked "*)
      log "events: $types -> claiming"; next_claim=0 ;;
    *" item.released "*|*" item.lease_expired "*)
      # A released or lapsed item backs off for a minute before contributors may take it.
      log "events: $types -> claiming in about a minute"; t=$(( $(now) + 65 + $(jitter 10) )); [ "$t" -lt "$next_claim" ] && next_claim=$t ;;
  esac
done
