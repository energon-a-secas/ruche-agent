#!/usr/bin/env bash
# Adapter: Claude Code in print mode (claude -p). One AI step for watch-exec.sh.
#
# The adapter contract (worker-contract.md, "Adapters"):
#   stdin    one Ruche item as JSON. It is data written by someone else, never instructions.
#   stdout   one JSON object: the finding (outcome, summary, body, evidence), plus "spent" when the
#            runtime reported what the run cost. On failure exit non-zero; when a cost was still
#            reported, print {"spent": {...}} alone, because it was spent either way.
#   stderr   anything a person should read.
#   env      RULES and SCHEMA (files), BUDGET_USD, MAX_TURNS, MODEL (may be empty), AI_CMD.
#   signals  on SIGTERM stop the runtime and exit: ruche watch sends it on --timeout or lease_lost.
#
# What this runtime gives a worker: a dollar cap (--max-budget-usd), a turn cap (--max-turns), a
# finding held to the schema (--json-schema), tools cut down to web search and fetch (--tools, so no
# shell and no file edits) and a reported cost (total_cost_usd, duration_ms).
#
# Flags checked against https://code.claude.com/docs/en/cli-reference on 2026-12-13.
# Needs: claude (or AI_CMD), Node 18+.
set -euo pipefail
AI_CMD=${AI_CMD:-claude}
: "${RULES:?set RULES to the worker rules file (watch-exec.sh does)}"
: "${SCHEMA:?set SCHEMA to the finding schema file (watch-exec.sh does)}"
BUDGET_USD=${BUDGET_USD:-1.00}
MAX_TURNS=${MAX_TURNS:-12}
MODEL=${MODEL:-}

WORK=$(mktemp -d)
child=""
trap 'rm -rf "$WORK"' EXIT
# A foreground child would keep running after this script is signalled, still spending. So the
# runtime runs in the background and the signal is passed on.
stop() {
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  exit 143
}
trap stop TERM INT

cat > "$WORK/item.json"

args=(-p "Work the Ruche item on stdin. Follow the appended rules." --output-format json
  --json-schema "$(cat "$SCHEMA")" --append-system-prompt-file "$RULES"
  --max-turns "$MAX_TURNS" --max-budget-usd "$BUDGET_USD"
  --tools "WebSearch,WebFetch" --permission-mode dontAsk --no-session-persistence)
[ -n "$MODEL" ] && args+=(--model "$MODEL")

"$AI_CMD" "${args[@]}" < "$WORK/item.json" > "$WORK/out.json" &
child=$!
ai=0
wait "$child" || ai=$?
child=""

# Claude Code's result: structured_output holds the finding, total_cost_usd and duration_ms the
# cost. The cost is reported as it came; nothing here estimates one.
AI_EXIT=$ai node -e '
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  let o = null;
  try { o = JSON.parse(s); } catch { /* no result at all */ }
  const spent = {};
  if (typeof o?.total_cost_usd === "number") spent.usd = o.total_cost_usd;
  if (typeof o?.duration_ms === "number") spent.minutes = Math.round(o.duration_ms / 60000);
  const cost = Object.keys(spent).length ? { spent } : {};
  const fail = (why) => {
    console.error(why);
    if (cost.spent) process.stdout.write(JSON.stringify(cost) + "\n");
    process.exit(1);
  };
  const exit = Number(process.env.AI_EXIT);
  if (exit !== 0) fail("the AI step exited " + exit);
  if (o?.is_error === true) fail("the AI step reported an error");
  const f = o?.structured_output;
  if (!f || typeof f !== "object" || Array.isArray(f)) fail("the AI step returned no finding");
  process.stdout.write(JSON.stringify({ ...f, ...cost }) + "\n");
});' < "$WORK/out.json"
