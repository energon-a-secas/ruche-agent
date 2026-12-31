#!/usr/bin/env bash
# The command `ruche watch --exec` runs for each claimed item: one AI step, one finding.
#
#   ruche watch --queue my-team --for 12h --max 5 --timeout 45m --exec "exec ./watch-exec.sh"
#   ADAPTER=stub ruche watch --queue my-team --max 1 --exec "exec ./watch-exec.sh"   # no model
#
# The "exec" makes the shell that ruche watch starts become this script, so the one SIGTERM watch
# sends on --timeout or lease_lost reaches it whatever your shell is.
#
# ruche watch hands the claim JSON on stdin and RUCHE_CLAIM_ID in the environment, heartbeats
# while this runs, stops it on lease_lost or --timeout, and releases the item when this exits
# without submitting (worker-contract.md has the whole contract). So this script only has to: pass
# the item to an AI runtime as data, check the finding locally, and submit it. Any failure is an
# exit 1, and the item goes back to the queue.
#
# The AI runtime sits behind an adapter, adapters/<name>.sh, chosen with ADAPTER:
#   claude  Claude Code, claude -p (the default)
#   codex   OpenAI Codex CLI, codex exec (written from its documentation: read its header first)
#   stub    no model at all: a fixed finding, for tests and for checking the wiring
# ADAPTER may also be the path of an adapter of your own. An adapter reads the item JSON on stdin
# and prints the finding as JSON on stdout; worker-contract.md, "Adapters", says the rest.
#
# Lending your agent to a team (ruche watch --max-usd, --daily-usd, --mode review) adds three
# variables, all optional, and this script honours each:
#   RUCHE_BUDGET_USD  the most this item may cost: handed to the adapter as BUDGET_USD
#   RUCHE_SPENT_FILE  where the run's cost goes ({"usd", "minutes", "tokens"}, as the runtime
#                     reported it), so watch can count it against --daily-usd; the finding declares
#                     it too
#   RUCHE_HOLD_DIR    review mode: the finding is written to finding.json there for a person to
#                     approve, instead of being submitted
#
# Settings: ADAPTER (claude), AI_CMD (the adapter's binary), MODEL, BUDGET_USD (1.00 when ruche
# watch sets no RUCHE_BUDGET_USD; when it does, a BUDGET_USD you set yourself still caps it),
# MAX_TURNS (12), RULES and SCHEMA (the files next to this script). Needs Node 18+, the ruche CLI on
# PATH (or RUCHE_CLI), and the adapter's runtime.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ADAPTER=${ADAPTER:-claude}
MODEL=${MODEL:-}
BUDGET_USD=${BUDGET_USD:-}
MAX_TURNS=${MAX_TURNS:-12}
RULES=${RULES:-$HERE/worker-rules.txt}
SCHEMA=${SCHEMA:-$HERE/finding.schema.json}
RUCHE=${RUCHE_CLI:-ruche}
: "${RUCHE_CLAIM_ID:?run this from ruche watch --exec}"

case "$ADAPTER" in
  */*)
    adapter=$ADAPTER
    name=$(basename "$ADAPTER" .sh)
    ;;
  "" | *[!a-z0-9_-]*)
    echo "ADAPTER is a name such as claude, codex or stub, or the path of an adapter" >&2
    exit 1
    ;;
  *)
    adapter=$HERE/adapters/$ADAPTER.sh
    name=$ADAPTER
    ;;
esac
[ -f "$adapter" ] || { echo "no adapter at $adapter" >&2; exit 1; }

# The item's budget from ruche watch wins over the default, and never over a cap you set here.
if [ -n "${RUCHE_BUDGET_USD:-}" ]; then
  if [ -n "$BUDGET_USD" ]; then
    BUDGET_USD=$(node -e 'console.log(String(Math.min(Number(process.argv[1]), Number(process.argv[2]))))' "$BUDGET_USD" "$RUCHE_BUDGET_USD")
  else
    BUDGET_USD=$RUCHE_BUDGET_USD
  fi
fi
BUDGET_USD=${BUDGET_USD:-1.00}

WORK=$(mktemp -d)
child=""
trap 'rm -rf "$WORK"' EXIT
# ruche watch stops this script with one SIGTERM (on --timeout, on lease_lost, or when the watcher
# itself is stopped) and sends nothing harder. A runtime left in the foreground would outlive this
# script and keep spending, so the adapter runs in the background and the signal is passed on.
stop() {
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  exit 143
}
trap stop TERM INT
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let v=JSON.parse(s);for(const k of process.argv[1].split("."))v=v?.[k];process.stdout.write(v===undefined||v===null?"":typeof v==="string"?v:JSON.stringify(v))})' "$1"; }

# Only the fields a worker needs, never the raw claim. `external` tells the model the item was
# filed by a team member rather than the owner: data either way, but worth saying.
node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const i=JSON.parse(s).item;const {id,ref,title,brief,doneWhen,boundaries,kind,tags,refs,steps,external,author}=i;console.log(JSON.stringify({id,ref,title,brief,doneWhen,boundaries,kind,tags,refs,steps,external,author},null,2))})' > "$WORK/item.json"

export RULES SCHEMA BUDGET_USD MAX_TURNS MODEL
if [ -x "$adapter" ]; then run=("$adapter"); else run=(bash "$adapter"); fi
# The adapter, and the runtime it starts, get no Ruche key, passphrase or claim id: talking to Ruche
# is this script's job, and a model that keeps a shell can read its own environment. This covers the
# environment only. A key saved in ~/.config/ruche is still a file this user can read.
(
  unset RUCHE_KEY RUCHE_OWNER_KEY RUCHE_PASSPHRASE RUCHE_CLAIM_ID PLANNER_KEY
  exec "${run[@]}"
) < "$WORK/item.json" > "$WORK/out.json" &
child=$!
ai=0
wait "$child" || ai=$?
child=""

# What the run cost, as the runtime reported it through the adapter ("spent" in its output). It was
# spent whether or not a finding comes out, so it is written before any check below. No report, no
# file: nothing here estimates.
spent=$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let o;try{o=JSON.parse(s)}catch{return}const out={};for(const k of ["usd","minutes","tokens"]){const v=o?.spent?.[k];if(typeof v==="number"&&Number.isFinite(v)&&v>=0)out[k]=k==="usd"?v:Math.round(v)}if(Object.keys(out).length)process.stdout.write(JSON.stringify(out))})' < "$WORK/out.json" || true)
if [ -n "${RUCHE_SPENT_FILE:-}" ] && [ -n "$spent" ]; then
  printf '%s\n' "$spent" > "$RUCHE_SPENT_FILE"
fi
[ "$ai" -eq 0 ] || { echo "the $name adapter exited $ai" >&2; exit 1; }

# The finding is the adapter's output without the cost.
node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let o;try{o=JSON.parse(s)}catch{return}if(!o||typeof o!=="object"||Array.isArray(o)||typeof o.summary!=="string"||!o.summary.trim())return;const {spent,...f}=o;process.stdout.write(JSON.stringify(f))})' < "$WORK/out.json" > "$WORK/finding.json"
[ -s "$WORK/finding.json" ] || { echo "the $name adapter returned no finding" >&2; exit 1; }

# Ruche refuses credential shapes (422 looks_like_secret); this also catches home paths and
# private addresses before anything leaves the machine.
if grep -Eq -- '-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36,}|sk-(ant-|proj-)?[A-Za-z0-9_-]{20,}|rk_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ|/Users/[^/ ]+|/home/[^/ ]+|\b(10|192\.168)\.[0-9]+\.[0-9]+' "$WORK/finding.json"; then
  echo "finding held back: it looked like it held a secret or a private path" >&2
  exit 1
fi

cost=$(node -e 'const s=process.argv[1]?JSON.parse(process.argv[1]):{};const p=[];if(s.usd!==undefined)p.push(s.usd+" USD");if(s.minutes!==undefined)p.push(s.minutes+" min");if(s.tokens!==undefined)p.push(s.tokens+" tokens");process.stdout.write(p.join(", ")||"not reported")' "$spent")

# The finding says which runtime wrote it, unless you declared that yourself.
export RUCHE_HARNESS="${RUCHE_HARNESS:-watch-exec/$name}"
if [ -n "$MODEL" ]; then export RUCHE_MODEL="${RUCHE_MODEL:-$MODEL}"; fi

# Review mode: hold the finding exactly as it would be submitted (https evidence only, the declared
# cost and the declared runtime on it), and let ruche watch ask the person at the terminal.
if [ -n "${RUCHE_HOLD_DIR:-}" ]; then
  node -e 'const f=JSON.parse(require("fs").readFileSync(0,"utf8"));f.evidence=(f.evidence||[]).filter(e=>/^https:\/\//.test(e?.url??""));if(process.argv[1])f.spent=JSON.parse(process.argv[1]);f.agent={harness:process.env.RUCHE_HARNESS,model:process.env.RUCHE_MODEL||undefined};process.stdout.write(JSON.stringify(f))' "$spent" < "$WORK/finding.json" > "$RUCHE_HOLD_DIR/finding.json"
  echo "held $RUCHE_ITEM_REF for review (cost: $cost)" >&2
  exit 0
fi

json body < "$WORK/finding.json" > "$WORK/body.md"
ev=()
while IFS= read -r u; do [ -n "$u" ] && ev+=(--evidence "$u"); done < <(node -e 'const f=JSON.parse(require("fs").readFileSync(0,"utf8"));for(const e of f.evidence||[])if(/^https:\/\//.test(e?.url??""))console.log(e.url)' < "$WORK/finding.json")
sp=()
if [ -n "$spent" ]; then
  u=$(printf '%s' "$spent" | json usd)
  m=$(printf '%s' "$spent" | json minutes)
  t=$(printf '%s' "$spent" | json tokens)
  [ -n "$u" ] && sp+=(--spent-usd "$u")
  [ -n "$m" ] && sp+=(--spent-minutes "$m")
  [ -n "$t" ] && sp+=(--spent-tokens "$t")
fi
"$RUCHE" submit "$RUCHE_CLAIM_ID" --summary "$(json summary < "$WORK/finding.json")" \
  --outcome "$(json outcome < "$WORK/finding.json")" --body-file "$WORK/body.md" ${ev[@]+"${ev[@]}"} ${sp[@]+"${sp[@]}"} > /dev/null
echo "submitted $RUCHE_ITEM_REF (cost: $cost)" >&2
