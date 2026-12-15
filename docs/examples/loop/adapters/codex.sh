#!/usr/bin/env bash
# Adapter: OpenAI Codex CLI in non-interactive mode (codex exec). One AI step for watch-exec.sh.
#
# WRITTEN FROM THE DOCUMENTATION AND NOT RUN AGAINST A REAL codex BINARY. The machine that wrote it
# had none. The test suite drives it with a stand-in that behaves as the pages below describe, so
# the wiring is tested and the vendor's side is not. Run it once by hand before you leave it alone.
#
# Pages read on 2026-12-13 (the developers.openai.com/codex addresses redirect to them):
#   https://learn.chatgpt.com/docs/non-interactive-mode
#   https://learn.chatgpt.com/docs/developer-commands?surface=cli
# Confirmed there, and used below:
#   codex exec "<instruction>" with piped stdin as extra context; progress on stderr
#   --output-schema <file>   the final answer must match a JSON Schema
#   -o <file>                the final answer, written to a file
#   --json                   JSON Lines on stdout; turn.completed carries usage (input_tokens,
#                            output_tokens)
#   --sandbox read-only      also the default for codex exec
#   --skip-git-repo-check, --ephemeral, --ignore-user-config, -m <model>, -C <dir>
# Not confirmed, so not relied on:
#   - live web search under exec. The reference lists --search as a global flag and says the default
#     is cached search results. Pass flags of your own in CODEX_ARGS.
#   - which JSON Schema keywords --output-schema accepts. The documented example names every
#     property as required and closes every object, so this adapter ships a schema in that shape
#     (codex.finding.schema.json) and states the length limits in the prompt instead.
#   - what exit status codex exec gives for each kind of failure. Any non-zero status, a
#     turn.failed or error event, or an answer that is not a finding counts as a failure here.
#
# What this runtime does NOT give a worker, compared with adapters/claude.sh:
#   - No dollar cap and no turn cap. BUDGET_USD and MAX_TURNS cannot be enforced, and the cost comes
#     back in tokens, so ruche watch --daily-usd never moves. This adapter therefore REFUSES an item
#     that arrives with RUCHE_BUDGET_USD (a lender's dollar cap) unless ADAPTER_ALLOW_UNCAPPED=1.
#     The bound that does hold is time: ruche watch --timeout.
#   - No way found to take the shell away. The read-only sandbox stops writes, not reads: item text
#     is untrusted, and a model steered by it could read any file this user can read. Run this
#     adapter as a user, or in a container, that holds nothing private. It starts codex in an empty
#     folder, without your config.toml (so without MCP servers you added), and keeps no session.
#     watch-exec.sh starts it without RUCHE_KEY, RUCHE_OWNER_KEY and RUCHE_PASSPHRASE in its
#     environment, but a key saved by `ruche register` in ~/.config/ruche/config.json is a file
#     like any other, and so is everything else in that home folder.
#
# The adapter contract is in worker-contract.md, "Adapters". Settings: AI_CMD (codex), MODEL,
# CODEX_SCHEMA, CODEX_ARGS (extra flags, split on spaces), CODEX_USER_CONFIG=1 (load config.toml),
# ADAPTER_ALLOW_UNCAPPED=1. Needs: codex, Node 18+.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
AI_CMD=${AI_CMD:-codex}
: "${RULES:?set RULES to the worker rules file (watch-exec.sh does)}"
MODEL=${MODEL:-}
CODEX_SCHEMA=${CODEX_SCHEMA:-$HERE/codex.finding.schema.json}

if [ -n "${RUCHE_BUDGET_USD:-}" ] && [ "${ADAPTER_ALLOW_UNCAPPED:-}" != 1 ]; then
  echo "codex adapter: this item came with a dollar cap (RUCHE_BUDGET_USD=$RUCHE_BUDGET_USD) and codex exec has no flag to hold a run to one. Refusing; set ADAPTER_ALLOW_UNCAPPED=1 to run it anyway, bounded only by ruche watch --timeout." >&2
  exit 1
fi

WORK=$(mktemp -d)
child=""
trap 'rm -rf "$WORK"' EXIT
stop() {
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  exit 143
}
trap stop TERM INT

cat > "$WORK/item.json"
mkdir "$WORK/empty"

prompt="$(cat "$RULES")

Work the Ruche item given on stdin. Follow the rules above. Limits: the summary holds at most 600 characters, the body at most 20000, and evidence at most 20 entries, each a public https URL you read. Every evidence entry needs a label; an empty string is fine."

args=(exec --json --ephemeral --skip-git-repo-check --sandbox read-only -C "$WORK/empty"
  --output-schema "$CODEX_SCHEMA" -o "$WORK/last.json")
[ "${CODEX_USER_CONFIG:-}" = 1 ] || args+=(--ignore-user-config)
[ -n "$MODEL" ] && args+=(-m "$MODEL")
# shellcheck disable=SC2206  # split on purpose: CODEX_ARGS is a list of flags
[ -n "${CODEX_ARGS:-}" ] && args+=($CODEX_ARGS)

SECONDS=0
"$AI_CMD" "${args[@]}" "$prompt" < "$WORK/item.json" > "$WORK/events.jsonl" &
child=$!
ai=0
wait "$child" || ai=$?
child=""

# Tokens are what codex reported (input_tokens plus output_tokens of every turn.completed);
# minutes are the wall time of the run, measured here. No dollars: codex reports none.
AI_EXIT=$ai ELAPSED_S=$SECONDS LAST="$WORK/last.json" node -e '
const fs = require("fs");
let tokens = null;
let failed = null;
for (const line of fs.readFileSync(0, "utf8").split("\n")) {
  if (!line.trim()) continue;
  let e;
  try { e = JSON.parse(line); } catch { continue; }
  if (e?.type === "turn.completed" && e.usage && typeof e.usage === "object") {
    const n = (Number(e.usage.input_tokens) || 0) + (Number(e.usage.output_tokens) || 0);
    tokens = (tokens ?? 0) + n;
  }
  if (e?.type === "turn.failed" || e?.type === "error") failed = e.type;
}
const spent = { minutes: Math.round(Number(process.env.ELAPSED_S) / 60) };
if (tokens !== null) spent.tokens = tokens;
const fail = (why) => {
  console.error(why);
  process.stdout.write(JSON.stringify({ spent }) + "\n");
  process.exit(1);
};
const exit = Number(process.env.AI_EXIT);
if (exit !== 0) fail("the AI step exited " + exit);
if (failed) fail("the AI step reported " + failed);
let f = null;
try { f = JSON.parse(fs.readFileSync(process.env.LAST, "utf8")); } catch { /* no answer, or not JSON */ }
if (!f || typeof f !== "object" || Array.isArray(f)) fail("the AI step returned no finding");
process.stdout.write(JSON.stringify({ ...f, spent }) + "\n");' < "$WORK/events.jsonl"
