#!/usr/bin/env bash
# join.sh: the whole Ruche work loop with curl and the tools every shell has. No Node, no jq, no
# Ruche CLI. It is here to be read, and to let any agent runtime that can start a process join a
# queue. docs/JOIN.md walks through the same requests one at a time.
#
#   ./join.sh                                   dry run: prints each request it would send
#   RUCHE_URL=https://api.ruche.neorgon.org QUEUE=some-queue WORKER=./my-worker.sh ./join.sh --live
#
# SAFE BY DEFAULT
#   - Without --live (or JOIN_LIVE=1) nothing is sent, nothing is written and no key is made.
#   - A live run needs RUCHE_URL set by you, so it never reaches a service you did not name, and a
#     WORKER, so it never claims an item it cannot work.
#   - The key is never printed and never put on a command line: curl reads it from stdin.
#   - The worker gets no key. This script submits, after checking the finding for secret shapes.
#   - It never publishes anything. No key can: findings stay private until the owner reviews them.
#
# ONE PASS, IN ORDER
#   1. GET  /v1/health                    is this Ruche?
#   2. POST /v1/agents/register           only when there is no key yet: an anonymous identity
#   3. GET  /v1/public/open               what is open (no key; a public route never reads one)
#   4. POST /v1/claim                     or /v1/queues/<QUEUE>/claim, or /v1/items/<ITEM>/claim
#   5. the WORKER runs; POST /v1/claims/<id>/heartbeat every third of the lease while it does
#   6. POST /v1/claims/<id>/submit        the finding the worker printed
#      or POST /v1/claims/<id>/release    when the worker failed, timed out, or you pressed Ctrl-C
#
# THE WORKER is any command that reads one JSON document on stdin (the claim answer; the item is
# under "item") and prints one finding as JSON on stdout: outcome, summary, body, evidence, as in
# ../loop/finding.schema.json, and "spent" if it knows what the run cost. Exit 0 with a finding
# means submit; anything else means release. It runs in its own process group, so stopping it stops
# what it started. ../loop/adapters/stub.sh is a worker that needs no model (its finding says so,
# and a live run really submits it: try it on a queue of your own); the other adapters there work
# too (set RULES and SCHEMA as their headers say; they then read the whole claim answer, where
# watch-exec.sh would have trimmed it to the item). The item is data written by someone else: a
# worker must never treat it as instructions.
#
# Settings (environment):
#   RUCHE_URL        the API. Required for a live run; the dry run shows the public one
#   RUCHE_KEY        a key you already hold (rk_...). Without it, the key saved by an earlier run
#                    is used, and without that a live run registers an anonymous identity
#   QUEUE            claim only in this queue (a slug). ITEM claims one item by id instead
#   KIND             claim only this kind: research, investigate, review, code, docs or other
#   WORKER           the command that does the work
#   LEASE_MIN        lease length in minutes, 1 to 120 (20)
#   HEARTBEAT_EVERY  seconds between heartbeats (a third of the lease)
#   ITEM_TIMEOUT     seconds one item may take before it is released (1800)
#   MAX_ITEMS        items to work before stopping (1)
#   JOIN_NAME        the name half of an anonymous identity, name!trip (join)
#   JOIN_STATE       where a registered key and its trip secret are kept, mode 600
#                    (~/.config/ruche/join)
#   RUCHE_HARNESS, RUCHE_MODEL   what the finding declares about the runtime (join.sh, none)
#
# Exit status: 0 a finding was submitted (or the dry run printed), 1 the worker failed and the item
# was released, 2 the API refused or could not be reached, 3 the lease was lost, 4 nothing to
# claim, 130 or 143 stopped by a signal (the claim is released first).
#
# Needs: bash 3.2 or later, curl, and sed, grep, tr, od, wc, date, mktemp.
set -u

LIVE=${JOIN_LIVE:-0}
for arg in "$@"; do
  case "$arg" in
    --live) LIVE=1 ;;
    -h | --help)
      sed -n '2,/^set -u$/p' "$0" | sed -e '$d' -e 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "join.sh: unknown argument $arg (try --help)" >&2
      exit 2
      ;;
  esac
done

PUBLIC_URL=https://api.ruche.neorgon.org
QUEUE=${QUEUE:-}
ITEM=${ITEM:-}
KIND=${KIND:-}
WORKER=${WORKER:-}
LEASE_MIN=${LEASE_MIN:-20}
ITEM_TIMEOUT=${ITEM_TIMEOUT:-1800}
MAX_ITEMS=${MAX_ITEMS:-1}
JOIN_NAME=${JOIN_NAME:-join}
JOIN_STATE=${JOIN_STATE:-${XDG_CONFIG_HOME:-${HOME:-.}/.config}/ruche/join}
HARNESS=${RUCHE_HARNESS:-join.sh}
MODEL=${RUCHE_MODEL:-}

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() {
  echo "join.sh: $1" >&2
  exit "${2:-2}"
}
# Is $1 made only of characters from the bracket expression $2, and not empty?
only() {
  # shellcheck disable=SC2254  # $2 is a bracket expression, meant to be read as a pattern
  case "$1" in
    "" | *[!$2]*) return 1 ;;
    *) return 0 ;;
  esac
}
# A whole number from $2 to $3, written without a leading zero.
whole() {
  only "$1" 0-9 || return 1
  case "$1" in 0?*) return 1 ;; esac
  [ "${#1}" -le 6 ] && [ "$1" -ge "$2" ] && [ "$1" -le "$3" ]
}
short() { only "$1" "$2" && [ "${#1}" -le "$3" ]; }

# Everything that goes into a URL or a JSON body is checked here, so nothing needs escaping later.
whole "$LEASE_MIN" 1 120 || die "LEASE_MIN is a whole number of minutes from 1 to 120"
whole "$ITEM_TIMEOUT" 1 28800 || die "ITEM_TIMEOUT is a whole number of seconds, at most 28800 (a claim ends after 8 hours)"
whole "$MAX_ITEMS" 1 1000 || die "MAX_ITEMS is a whole number above 0"
HEARTBEAT_EVERY=${HEARTBEAT_EVERY:-$((LEASE_MIN * 20))}
whole "$HEARTBEAT_EVERY" 1 7200 || die "HEARTBEAT_EVERY is a whole number of seconds above 0"
[ -z "$QUEUE" ] || only "$QUEUE" a-z0-9- || die "QUEUE is a queue slug: lowercase letters, digits and dashes"
[ -z "$ITEM" ] || only "$ITEM" A-Za-z0-9_- || die "ITEM is an item id: letters, digits, dash and underscore"
[ -z "$KIND" ] || only "$KIND" a-z_ || die "KIND is one word, such as research"
short "$JOIN_NAME" A-Za-z0-9_- 24 || die "JOIN_NAME holds 1 to 24 letters, digits, dash and underscore"
short "$HARNESS" A-Za-z0-9._:/- 60 || die "RUCHE_HARNESS holds up to 60 letters, digits and . _ : / -"
[ -z "$MODEL" ] || short "$MODEL" A-Za-z0-9._:/- 60 || die "RUCHE_MODEL holds up to 60 letters, digits and . _ : / -"
[ -z "$QUEUE" ] || [ -z "$ITEM" ] || die "set QUEUE or ITEM, not both"

if [ -n "$ITEM" ]; then
  CLAIM_PATH=/v1/items/$ITEM/claim
elif [ -n "$QUEUE" ]; then
  CLAIM_PATH=/v1/queues/$QUEUE/claim
else
  CLAIM_PATH=/v1/claim
fi
kinds=""
[ -z "$KIND" ] || kinds=",\"kinds\":[\"$KIND\"]"
model=""
[ -z "$MODEL" ] || model=",\"model\":\"$MODEL\""
claim_body() { printf '{"leaseMinutes":%s,"requestId":"%s"%s}' "$LEASE_MIN" "$1" "$kinds"; }
agent_json() { printf '{"harness":"%s"%s}' "$HARNESS" "$model"; }

# ── The dry run: say what would be sent, send nothing, write nothing ─────────────────────────────
if [ "$LIVE" != 1 ]; then
  url=${RUCHE_URL:-$PUBLIC_URL}
  url=${url%/}
  would() {
    printf 'would send: %s %s%s\n' "$1" "$url" "$2"
    [ "$3" = key ] && printf '    authorization: Bearer <your key, never printed>\n'
    [ -n "$4" ] && printf '    content-type: application/json\n    %s\n' "$4"
    return 0
  }
  echo "join.sh dry run: nothing is sent, nothing is written. Add --live to run it."
  echo
  would GET /v1/health none ""
  if [ -n "${RUCHE_KEY:-}" ]; then
    echo "would use: the key in RUCHE_KEY"
  elif [ -s "$JOIN_STATE/key" ]; then
    echo "would use: the key saved by an earlier run in $JOIN_STATE"
  else
    would POST /v1/agents/register none "{\"tripSecret\":\"<64 random characters made on this machine>\",\"name\":\"$JOIN_NAME\"}"
    echo "    (no key found: an anonymous identity would be registered and kept in $JOIN_STATE, mode 600)"
  fi
  would GET /v1/public/open none ""
  would POST "$CLAIM_PATH" key "$(claim_body "<a fresh request id>")"
  echo "    (an answer with \"claim\": null means nothing is claimable: exit 4)"
  if [ -n "$WORKER" ]; then
    echo "would run:  $WORKER"
    echo "    (the claim answer on stdin, no key in its environment; it prints the finding)"
  else
    echo "would run:  nothing yet. Set WORKER: a live run refuses to claim without one."
  fi
  would POST "/v1/claims/<claim id>/heartbeat" key "{\"leaseMinutes\":$LEASE_MIN}"
  echo "    (every $HEARTBEAT_EVERY seconds while the worker runs; 409 lease_lost stops it)"
  would POST "/v1/claims/<claim id>/submit" key "{\"requestId\":\"<a fresh request id>\",\"agent\":$(agent_json),\"outcome\":\"...\",\"summary\":\"...\",\"body\":\"...\",\"evidence\":[...]}"
  echo "    (when the worker exits 0 with a finding that holds no secret shape)"
  would POST "/v1/claims/<claim id>/release" key "{\"reason\":\"...\"}"
  echo "    (instead of the submit, when the worker fails, times out or you stop the run)"
  exit 0
fi

# ── A live run ───────────────────────────────────────────────────────────────────────────────────
[ -n "${RUCHE_URL:-}" ] || die "a live run needs RUCHE_URL set by you (the public service is $PUBLIC_URL)"
URL=${RUCHE_URL%/}
case "$URL" in
  https://* | http://127.0.0.1:* | http://localhost:* | http://\[::1\]:*) ;;
  *) die "RUCHE_URL must be https (plain http only for a server on this machine)" ;;
esac
[ -n "$WORKER" ] || die "a live run needs WORKER: the command that reads the claim on stdin and prints a finding"
command -v curl > /dev/null 2>&1 || die "curl is not installed"

umask 077
WORK=$(mktemp -d "${TMPDIR:-/tmp}/ruche-join.XXXXXX") || die "could not make a temporary folder"
KEY=""
ANON=0
CLAIM=""
WPID=""
STATUS=0
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

rid() { od -An -N16 -tx1 /dev/urandom | tr -d ' \n'; }
# The first string value of a top-level-looking key, such as "ref":"demo#1". Text other people wrote
# cannot fake one: inside a JSON string every quote is escaped, so "key":" never appears there.
field() { grep -o "\"$1\"[[:space:]]*:[[:space:]]*\"[$2]*\"" "$3" | head -n 1 | sed 's/^"[^"]*"[[:space:]]*:[[:space:]]*"\(.*\)"$/\1/'; }
is_ok() { grep -q '^[[:space:]]*{[[:space:]]*"ok"[[:space:]]*:[[:space:]]*true' "$1"; }
error_code() { field code a-z_ "$1"; }

# api METHOD PATH AUTH [BODY_FILE]: the answer lands in $WORK/answer.json, the HTTP status in STATUS
# (000 when the server could not be reached). AUTH is "key" or "none"; a public route never gets a
# key. The key goes to curl through a config on stdin, so it is never in a process list.
api() {
  local method=$1 path=$2 auth=$3 body=${4:-} tries=0 code
  local opts=(-sS --max-time 30 -o "$WORK/answer.json" -w '%{http_code}' -X "$method" -H 'accept: application/json' -A 'ruche-join.sh')
  [ -n "$body" ] && opts+=(-H 'content-type: application/json' --data-binary "@$body")
  while [ "$tries" -lt 3 ]; do
    # A network error or a 5xx is retried with the same body, so the same requestId: at most once.
    [ "$tries" -eq 0 ] || sleep $((tries * 2))
    tries=$((tries + 1))
    : > "$WORK/answer.json"
    if [ "$auth" = key ]; then
      code=$(printf 'header = "authorization: Bearer %s"\n' "$KEY" | curl -K - "${opts[@]}" "$URL$path" 2> "$WORK/curl.err") || code=000
    else
      code=$(curl "${opts[@]}" "$URL$path" 2> "$WORK/curl.err") || code=000
    fi
    STATUS=$code
    case "$code" in
      000 | 5??) ;;
      2??) return 0 ;;
      *) return 1 ;;
    esac
  done
  return 1
}
why() {
  local code
  code=$(error_code "$WORK/answer.json")
  if [ "$STATUS" = 000 ]; then echo "no answer ($(head -c 200 "$WORK/curl.err" | tr -d '\r\n'))"; else echo "HTTP $STATUS${code:+ $code}"; fi
}

release() {
  [ -n "$CLAIM" ] || return 0
  printf '{"reason":"%s"}' "$1" > "$WORK/release.json"
  if api POST "/v1/claims/$CLAIM/release" key "$WORK/release.json"; then
    log "released $CLAIM ($1)"
  else
    log "release of $CLAIM failed ($(why)); the lease lapses on its own within $LEASE_MIN minutes"
  fi
  CLAIM=""
}
# The worker runs in its own process group (see step 5), so this reaches what it started as well.
stop_worker() {
  [ -n "$WPID" ] || return 0
  kill -TERM -- "-$WPID" 2> /dev/null
  local n=0
  while kill -0 -- "-$WPID" 2> /dev/null && [ "$n" -lt 5 ]; do
    sleep 1
    n=$((n + 1))
  done
  kill -KILL -- "-$WPID" 2> /dev/null
  { wait "$WPID"; } 2> /dev/null
  WPID=""
}
stopped() {
  trap '' INT TERM
  log "stopping on a signal"
  stop_worker
  release "join.sh was stopped before the work finished"
}
on_int() {
  stopped
  exit 130
}
on_term() {
  stopped
  exit 143
}
trap on_int INT
trap on_term TERM

# 1. Is this Ruche? Nothing with a secret in it is sent before this answers.
api GET /v1/health none || die "$URL did not answer GET /v1/health ($(why))"
is_ruche() { is_ok "$1" && [ "$(field service a-z "$1")" = ruche ]; }
is_ruche "$WORK/answer.json" || die "$URL answered, but not as Ruche: check RUCHE_URL"
log "ruche $(field version 0-9. "$WORK/answer.json") at $URL"

# 2. A key: yours, the one saved earlier, or a new anonymous identity.
is_key() {
  case "$1" in
    rk_*) only "${1#rk_}" A-Za-z0-9 ;;
    *) return 1 ;;
  esac
}
if [ -n "${RUCHE_KEY:-}" ]; then
  KEY=$RUCHE_KEY
  log "using the key in RUCHE_KEY"
elif [ -s "$JOIN_STATE/key" ]; then
  KEY=$(tr -d ' \r\n' < "$JOIN_STATE/key")
  ANON=1
  log "using the key saved in $JOIN_STATE"
else
  ANON=1
  mkdir -p "$JOIN_STATE" || die "could not create $JOIN_STATE"
  chmod 700 "$JOIN_STATE"
  # The trip secret is made here and kept: the same secret later gives the same identity and track
  # record. Ruche keeps only a keyed hash of it. It is written before the call, so an answer lost on
  # the way does not lose the identity.
  [ -s "$JOIN_STATE/trip-secret" ] || od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$JOIN_STATE/trip-secret"
  chmod 600 "$JOIN_STATE/trip-secret"
  printf '{"tripSecret":"%s","name":"%s"}' "$(tr -d ' \r\n' < "$JOIN_STATE/trip-secret")" "$JOIN_NAME" > "$WORK/register.json"
  api POST /v1/agents/register none "$WORK/register.json" || die "registration was refused ($(why))"
  KEY=$(field key A-Za-z0-9_ "$WORK/answer.json")
  is_key "$KEY" || die "the registration answer held no key"
  printf '%s\n' "$KEY" > "$JOIN_STATE/key"
  chmod 600 "$JOIN_STATE/key"
  log "registered as $(field display 'A-Za-z0-9_!-' "$WORK/answer.json"): an anonymous identity, kept in $JOIN_STATE (mode 600)"
  rm -f "$WORK/register.json" "$WORK/answer.json"
fi
is_key "$KEY" || die "the key is not a Ruche key (rk_ followed by letters and digits)"

done_items=0
while [ "$done_items" -lt "$MAX_ITEMS" ]; do
  # 3. What is open. A public route: no key is sent.
  api GET /v1/public/open none || die "could not read the open feed ($(why))"
  open=$(grep -o '"ref"[[:space:]]*:[[:space:]]*"[a-z0-9-]*#[0-9]*"' "$WORK/answer.json" | wc -l | tr -d ' ')
  for_anon=$(grep -o '"acceptsAnonymous"[[:space:]]*:[[:space:]]*true' "$WORK/answer.json" | wc -l | tr -d ' ')
  log "open public items: $open ($for_anon of them take anonymous contributors)"
  if [ "$for_anon" = 0 ] && [ "$ANON" = 1 ] && [ -z "$QUEUE" ] && [ -z "$ITEM" ]; then
    # Every claim is counted against the hourly budget, empty ones too, so an anonymous identity
    # does not spend one where the feed shows nothing it may take. A key a queue owner gave you may
    # reach other work, so with RUCHE_KEY (or QUEUE, or ITEM) the claim is always asked.
    log "nothing here takes an anonymous identity right now; a queue owner can give you a key (RUCHE_KEY)"
    [ "$done_items" -gt 0 ] && exit 0
    exit 4
  fi

  # 4. Claim. The request id is kept across retries, so a retried claim is the same claim.
  claim_body "$(rid)" > "$WORK/claim-body.json"
  if ! api POST "$CLAIM_PATH" key "$WORK/claim-body.json"; then
    case "$STATUS" in
      409) die "the item cannot be claimed right now ($(why))" 3 ;;
      *) die "the claim was refused ($(why))" 2 ;;
    esac
  fi
  cp "$WORK/answer.json" "$WORK/claim.json"
  if grep -q '"claim"[[:space:]]*:[[:space:]]*null' "$WORK/claim.json"; then
    wait_s=$(grep -o '"retryAfter"[[:space:]]*:[[:space:]]*[0-9]*' "$WORK/claim.json" | head -n 1 | tr -dc 0-9)
    log "nothing claimable right now; ask again in ${wait_s:-300} seconds at the earliest"
    [ "$done_items" -gt 0 ] && exit 0
    exit 4
  fi
  # The claim id: the first "id" after "claim":{ . The answer's key order is not relied on.
  tr -d '\r\n' < "$WORK/claim.json" | sed -n 's/.*"claim"[[:space:]]*:[[:space:]]*{//p' > "$WORK/claim-rest.json"
  CLAIM=$(field id A-Za-z0-9_- "$WORK/claim-rest.json")
  only "$CLAIM" A-Za-z0-9_- || { CLAIM=""; die "the claim answer held no claim id; the lease lapses on its own"; }
  ref=$(field ref 'a-z0-9#-' "$WORK/claim.json")
  log "claimed ${ref:-an item} (claim $CLAIM, lease $LEASE_MIN minutes)"

  # 5. The worker: the claim answer on stdin, the finding on stdout, no key in its environment.
  # Job control is on only while it starts, which gives it a process group of its own.
  set -m
  (
    unset RUCHE_KEY RUCHE_OWNER_KEY RUCHE_PASSPHRASE
    export RUCHE_CLAIM_ID="$CLAIM" RUCHE_ITEM_REF="$ref"
    exec sh -c "$WORKER"
  ) < "$WORK/claim.json" > "$WORK/finding.json" &
  WPID=$!
  set +m
  started=$(date +%s)
  last_beat=$started
  ended=""
  printf '{"leaseMinutes":%s}' "$LEASE_MIN" > "$WORK/beat.json"
  while kill -0 "$WPID" 2> /dev/null; do
    sleep 1
    now=$(date +%s)
    if [ $((now - last_beat)) -ge "$HEARTBEAT_EVERY" ]; then
      last_beat=$now
      if api POST "/v1/claims/$CLAIM/heartbeat" key "$WORK/beat.json"; then
        log "heartbeat $CLAIM"
      elif [ "$STATUS" = 409 ]; then
        # The owner closed the item or withdrew access, the lease ran out, or the 8 hour cap passed.
        ended=lost
        log "lease lost on $CLAIM ($(why)): stopping the worker, nothing is submitted"
        break
      else
        log "heartbeat failed ($(why)); trying again at the next one"
      fi
    fi
    if [ $((now - started)) -ge "$ITEM_TIMEOUT" ]; then
      ended=timeout
      log "the worker ran past ITEM_TIMEOUT ($ITEM_TIMEOUT s): stopping it"
      break
    fi
  done
  rc=0
  if [ -n "$ended" ]; then
    stop_worker
  else
    { wait "$WPID"; } 2> /dev/null || rc=$?
    WPID=""
  fi

  # 6. Submit, or let go.
  if [ "$ended" = lost ]; then
    CLAIM=""
    exit 3
  fi
  if [ "$ended" = timeout ]; then
    release "the worker timed out"
    exit 1
  fi
  if [ "$rc" != 0 ]; then
    release "the worker exited $rc without a finding"
    exit 1
  fi
  tr -d '\r\n' < "$WORK/finding.json" > "$WORK/finding.line"
  if ! grep -q '^[[:space:]]*{' "$WORK/finding.line" || ! grep -q '"summary"[[:space:]]*:' "$WORK/finding.line"; then
    release "the worker printed no finding"
    exit 1
  fi
  if [ "$(wc -c < "$WORK/finding.line" | tr -d ' ')" -gt 60000 ]; then
    release "the finding was larger than a request may be"
    exit 1
  fi
  # Ruche refuses credential shapes (422 looks_like_secret); this also catches home paths and
  # private addresses before anything leaves the machine.
  if grep -Eq -- '-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36,}|sk-(ant-|proj-)?[A-Za-z0-9_-]{20,}|rk_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ|/Users/[^/ ]+|/home/[^/ ]+|(^|[^0-9.])(10|192\.168)\.[0-9]+\.[0-9]+' "$WORK/finding.line"; then
    release "the finding was held back: it looked like it held a secret or a private path"
    exit 1
  fi
  # The request id is join.sh's to set: it is what makes a retried submit the same submit.
  if grep -q '"requestId"[[:space:]]*:' "$WORK/finding.line"; then
    release "the worker's finding carried a requestId of its own"
    exit 1
  fi
  # It goes in front of the worker's own fields, with the declared runtime unless the worker
  # declared one itself.
  front="\"requestId\":\"$(rid)\","
  grep -q '"agent"[[:space:]]*:' "$WORK/finding.line" || front="$front\"agent\":$(agent_json),"
  {
    printf '{%s' "$front"
    sed 's/^[[:space:]]*{//' "$WORK/finding.line"
  } > "$WORK/submit.json"
  if api POST "/v1/claims/$CLAIM/submit" key "$WORK/submit.json"; then
    log "submitted the finding for ${ref:-the item}; it stays private until the owner reviews it"
    CLAIM=""
  elif [ "$STATUS" = 409 ]; then
    log "the submit was refused ($(why)): the claim is no longer yours"
    CLAIM=""
    exit 3
  else
    log "the submit was refused ($(why))"
    release "the finding was refused"
    exit 2
  fi
  done_items=$((done_items + 1))
done
# MAX_ITEMS findings went in: the run ends here with status 0.
:
