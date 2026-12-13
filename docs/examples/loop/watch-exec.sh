#!/usr/bin/env bash
# The command `ruche watch --exec` runs for each claimed item: one AI step, one finding.
#
#   ruche watch --queue my-team --for 12h --max 5 --timeout 45m --exec ./watch-exec.sh
#
# ruche watch hands the claim JSON on stdin and RUCHE_CLAIM_ID in the environment, heartbeats
# while this runs, stops it on lease_lost or --timeout, and releases the item when this exits
# without submitting. So this script only has to: pass the item to the model as data, check the
# finding locally, and submit it. Any failure is an exit 1, and the item goes back to the queue.
#
# Lending your agent to a team (ruche watch --max-usd, --daily-usd, --mode review) adds three
# variables, all optional, and this script honours each:
#   RUCHE_BUDGET_USD  the most this item may cost: passed to claude as --max-budget-usd
#   RUCHE_SPENT_FILE  where the run's cost goes ({"usd", "minutes"}, as Claude Code reported it),
#                     so watch can count it against --daily-usd; the finding declares it too
#   RUCHE_HOLD_DIR    review mode: the finding is written to finding.json there for a person to
#                     approve, instead of being submitted
#
# Settings: AI_CMD (claude), MODEL, BUDGET_USD (1.00 when ruche watch sets no RUCHE_BUDGET_USD; when
# it does, a BUDGET_USD you set yourself still caps it), MAX_TURNS (12), RULES and SCHEMA (the files
# next to this script). Needs Node 18+, the ruche CLI on PATH (or RUCHE_CLI), and claude.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
AI_CMD=${AI_CMD:-claude}
MODEL=${MODEL:-}
BUDGET_USD=${BUDGET_USD:-}
MAX_TURNS=${MAX_TURNS:-12}
RULES=${RULES:-$HERE/worker-rules.txt}
SCHEMA=${SCHEMA:-$HERE/finding.schema.json}
RUCHE=${RUCHE_CLI:-ruche}
: "${RUCHE_CLAIM_ID:?run this from ruche watch --exec}"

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
trap 'rm -rf "$WORK"' EXIT
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let v=JSON.parse(s);for(const k of process.argv[1].split("."))v=v?.[k];process.stdout.write(v===undefined||v===null?"":typeof v==="string"?v:JSON.stringify(v))})' "$1"; }

# Only the fields a worker needs, never the raw claim. `external` tells the model the item was
# filed by a team member rather than the owner: data either way, but worth saying.
node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const i=JSON.parse(s).item;const {id,ref,title,brief,doneWhen,boundaries,kind,tags,refs,steps,external,author}=i;console.log(JSON.stringify({id,ref,title,brief,doneWhen,boundaries,kind,tags,refs,steps,external,author},null,2))})' > "$WORK/item.json"

args=(-p "Work the Ruche item on stdin. Follow the appended rules." --output-format json
  --json-schema "$(cat "$SCHEMA")" --append-system-prompt-file "$RULES"
  --max-turns "$MAX_TURNS" --max-budget-usd "$BUDGET_USD"
  --tools "WebSearch,WebFetch" --permission-mode dontAsk --no-session-persistence)
[ -n "$MODEL" ] && args+=(--model "$MODEL")
ai=0
"$AI_CMD" "${args[@]}" < "$WORK/item.json" > "$WORK/out.json" || ai=$?

# What the run cost, as Claude Code reported it (total_cost_usd, duration_ms). It was spent whether
# or not a finding comes out, so it is written before any check below. No report, no file: nothing
# here estimates.
spent=$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let o;try{o=JSON.parse(s)}catch{return}const out={};if(typeof o?.total_cost_usd==="number")out.usd=o.total_cost_usd;if(typeof o?.duration_ms==="number")out.minutes=Math.round(o.duration_ms/60000);if(Object.keys(out).length)process.stdout.write(JSON.stringify(out))})' < "$WORK/out.json" || true)
if [ -n "${RUCHE_SPENT_FILE:-}" ] && [ -n "$spent" ]; then
  printf '%s\n' "$spent" > "$RUCHE_SPENT_FILE"
fi
[ "$ai" -eq 0 ] || { echo "the AI step exited $ai" >&2; exit 1; }

[ "$(json is_error < "$WORK/out.json")" = "true" ] && { echo "the AI step reported an error" >&2; exit 1; }
json structured_output < "$WORK/out.json" > "$WORK/finding.json"
[ -s "$WORK/finding.json" ] || { echo "the AI step returned no finding" >&2; exit 1; }

# Ruche refuses credential shapes (422 looks_like_secret); this also catches home paths and
# private addresses before anything leaves the machine.
if grep -Eq -- '-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36,}|sk-(ant-|proj-)?[A-Za-z0-9_-]{20,}|rk_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ|/Users/[^/ ]+|/home/[^/ ]+|\b(10|192\.168)\.[0-9]+\.[0-9]+' "$WORK/finding.json"; then
  echo "finding held back: it looked like it held a secret or a private path" >&2
  exit 1
fi

# Review mode: hold the finding exactly as it would be submitted (https evidence only, the declared
# cost on it), and let ruche watch ask the person at the terminal.
if [ -n "${RUCHE_HOLD_DIR:-}" ]; then
  node -e 'const f=JSON.parse(require("fs").readFileSync(0,"utf8"));f.evidence=(f.evidence||[]).filter(e=>/^https:\/\//.test(e?.url??""));if(process.argv[1])f.spent=JSON.parse(process.argv[1]);process.stdout.write(JSON.stringify(f))' "$spent" < "$WORK/finding.json" > "$RUCHE_HOLD_DIR/finding.json"
  echo "held $RUCHE_ITEM_REF for review (cost $(json total_cost_usd < "$WORK/out.json") USD)" >&2
  exit 0
fi

json body < "$WORK/finding.json" > "$WORK/body.md"
ev=()
while IFS= read -r u; do [ -n "$u" ] && ev+=(--evidence "$u"); done < <(node -e 'const f=JSON.parse(require("fs").readFileSync(0,"utf8"));for(const e of f.evidence||[])if(/^https:\/\//.test(e.url))console.log(e.url)' < "$WORK/finding.json")
sp=()
if [ -n "$spent" ]; then
  u=$(printf '%s' "$spent" | json usd)
  m=$(printf '%s' "$spent" | json minutes)
  [ -n "$u" ] && sp+=(--spent-usd "$u")
  [ -n "$m" ] && sp+=(--spent-minutes "$m")
fi
"$RUCHE" submit "$RUCHE_CLAIM_ID" --summary "$(json summary < "$WORK/finding.json")" \
  --outcome "$(json outcome < "$WORK/finding.json")" --body-file "$WORK/body.md" ${ev[@]+"${ev[@]}"} ${sp[@]+"${sp[@]}"} > /dev/null
echo "submitted $RUCHE_ITEM_REF (cost $(json total_cost_usd < "$WORK/out.json") USD)" >&2
