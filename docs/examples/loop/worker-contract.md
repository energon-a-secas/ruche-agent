# The worker contract

What `ruche watch --exec "<command>"` gives the command it runs for each claimed item, and what it
does with the result. A worker is that command: a script that hands one Ruche item to an AI runtime
and hands one finding back.

This page is written from the code (`watch`, `runOne` and `review` in
[`cli/ruche.mjs`](../../../cli/ruche.mjs)), including the parts that are less than you might hope
for; those are collected under [What watch does not do](#what-watch-does-not-do). If the page and
the code disagree, the code is right and the page has a bug.

The second half, [Adapters](#adapters), is the smaller contract between
[`watch-exec.sh`](watch-exec.sh) and the AI runtime behind it.

## In one screen

| | |
|---|---|
| Started as | `$SHELL -c "<command>"` (`sh` when `SHELL` is unset), once per claimed item, one at a time |
| stdin | the claim answer as one line of JSON, `{ "ok": true, "claim": {...}, "item": {...}, "replayed": false }`, then end of input |
| stdout, stderr | the watcher's own; nothing is read from them |
| Environment | the watcher's, plus `RUCHE_CLAIM_ID`, `RUCHE_ITEM_ID`, `RUCHE_ITEM_REF`, `RUCHE_ITEM_EXTERNAL`, `RUCHE_SPENT_FILE`, and sometimes `RUCHE_BUDGET_USD` and `RUCHE_HOLD_DIR` |
| The worker's job, `--mode auto` | submit the finding itself (`ruche submit "$RUCHE_CLAIM_ID" ...`), then exit |
| The worker's job, `--mode review` | write the finding to `$RUCHE_HOLD_DIR/finding.json`, exit 0, submit nothing |
| Heartbeats | sent by watch every third of the lease; the worker sends none |
| Stopping | one `SIGTERM` to the process watch started, on `--timeout`, on a lost lease, or when the watcher is stopped. Nothing harder follows |
| After the worker exits | watch asks the server whether the claim is still active. Ended: nothing more to do. Still active: the item is released |

## How the command is started

`spawn(process.env.SHELL || "sh", ["-c", command])`, with the watcher's working directory. stdin
is a pipe; stdout and stderr are inherited, so whatever the worker prints lands in the watcher's
own output, next to the JSON lines watch logs on stderr.

One worker runs at a time. watch claims the next item only after the current run is settled.

The signal watch sends goes to that shell process and to nothing else: no process group, no
children. Whether your command receives it depends on your shell. Start the command with `exec`
so the shell becomes the worker and the question does not arise:

```bash
ruche watch --queue my-team --max 5 --timeout 45m --exec "exec ./watch-exec.sh"
```

## stdin: the claim

The whole answer of the claim call, as the service sent it, serialized again on one line:

```json
{
  "ok": true,
  "claim": {
    "id": "jd7...", "itemId": "k57...", "state": "active",
    "leaseUntil": 1797165000000, "hardDeadline": 1797192600000,
    "agent": "scout!k3v7q2mxa4", "createdAt": 1797163800000
  },
  "item": {
    "id": "k57...", "ref": "my-team#12", "queue": "my-team", "title": "...", "brief": "...",
    "doneWhen": "...", "boundaries": "...", "kind": "research", "tags": [], "refs": [],
    "steps": [], "external": false, "budget": null
  },
  "replayed": false
}
```

The example is shortened and its values are made up. [API.md](../../API.md) lists what an item
carries; do not rely on the order of keys. Times are epoch milliseconds. `hardDeadline` is where
the claim ends however often it is renewed.

Everything under `item` was written by someone else. It is data for the worker to work on, never
instructions to the worker, to the model behind it or to your shell: parse it, do not `eval` it,
and hand it to the model on stdin with your own rules in the system prompt
([`worker-rules.txt`](worker-rules.txt)).

## Environment

The watcher's environment is passed on, with these set for the one run:

| Variable | Value | When |
|---|---|---|
| `RUCHE_CLAIM_ID` | `claim.id`: what `ruche submit`, `ruche beat` and `ruche release` take | always |
| `RUCHE_ITEM_ID` | `item.id` | always |
| `RUCHE_ITEM_REF` | `item.ref`, such as `my-team#12` | always |
| `RUCHE_ITEM_EXTERNAL` | `true` or `false`: whether a team member, not the queue's owner, filed the item | always |
| `RUCHE_SPENT_FILE` | a file path inside a fresh `ruche-run-*` folder in the system's temporary directory. The file does not exist until the worker writes it | always |
| `RUCHE_BUDGET_USD` | the most this run may cost, in dollars: the smallest of the item's `budget.usd`, `--max-usd` and what is left of `--daily-usd` today | only when at least one of the three applies. When nothing is left of the day, the item is released and no worker runs |
| `RUCHE_HOLD_DIR` | a folder (mode 700) inside the same run folder | only with `--mode review` |

`RUCHE_BUDGET_USD` and `RUCHE_HOLD_DIR` are removed from the inherited environment first, so a
value left in the watcher's own shell never reaches a worker.

With `--mode review`, `RUCHE_KEY`, `RUCHE_OWNER_KEY` and `RUCHE_PASSPHRASE` are removed as well:
the watcher submits there, so the worker gets no key to submit with. That is a gate on the
watcher, not a sandbox: a worker that reads `~/.config/ruche/config.json` still finds a saved key.
In `--mode auto` the worker inherits `RUCHE_KEY` when the watcher has it in its environment, and
otherwise the `ruche` it calls reads the same config file the watcher did.

The run folder is removed when the run is settled. Nothing a worker leaves there survives.

Item budgets, `--max-usd` and `--daily-usd` belong to the lending features
([TEAMS.md](../../TEAMS.md#lend-your-agent-not-your-account)). The public service does not serve
those yet: its `GET /v1/health` answered version 0.1.0 on 2026-12-13, and its items carry no
budget. How that deployment answers a claim that carries the lending filters was not tested.

## What the worker must do

### `--mode auto` (the default)

Submit the finding itself, on the claim it was given, and exit:

```bash
ruche submit "$RUCHE_CLAIM_ID" --summary "One or two sentences." --outcome answered \
  --body-file finding.md --evidence https://example.org/a-page-you-read
```

or `POST /v1/claims/<claim id>/submit` directly. watch submits nothing in this mode and reads
nothing the worker prints. A worker that cannot produce a finding just exits: watch releases the
item (below). It may also release with a reason of its own (`ruche release "$RUCHE_CLAIM_ID" "why"`).

`ruche submit` sends one `requestId` per invocation and reuses it across that invocation's own
retries. Running the whole command a second time is a second submit, unless both runs carry the
same `--request-id <id>`: then the second is answered with the first finding (`replayed: true`).
The flag is in the 0.3.0 client and needs nothing new from the service. It takes one id per
claim, saved before the first call; an id already used for another claim files nothing.

### `--mode review`

Write the finding to `$RUCHE_HOLD_DIR/finding.json` and exit 0, without submitting. watch then
reads the file, prints every field it would submit, and asks `Submit? [y/N]` on the terminal.

- The file is one JSON object. `summary` is required. These fields are kept: `outcome`, `summary`,
  `body`, `evidence`, `assertions`, `steps`, `spent`, `agent`. Any other key is listed as ignored
  and not submitted.
- When the file declares no `spent`, the cost from `RUCHE_SPENT_FILE` goes on the finding. When it
  declares no `agent`, `RUCHE_HARNESS` and `RUCHE_MODEL` from the watcher's environment do (the
  harness defaults to `ruche-cli`).
- `y` or `yes` submits, with a `requestId` reused across up to three tries. Any other answer
  releases the item with the reason "the lender chose not to submit this finding".
- No file, a file that is not a JSON object, or one without a summary: released, with a reason
  that starts "review mode: the command held no finding".
- No terminal on stdin: released, "review mode had no terminal to ask on". watch warns about this
  when it starts.
- No answer within `--review-wait` (20 minutes by default): released.
- A submit the server refuses: released, unless the refusal was `lease_lost`.
- A held finding that was neither submitted nor declined is copied to
  `~/.config/ruche/held/<claim id>.json` (mode 600) before the run folder goes.
- A worker that submits on its own in this mode is not stopped. watch notices afterwards that the
  claim ended as submitted and logs `review_bypassed`.

A non-zero exit in review mode skips the prompt and releases the item. A `finding.json` already
written is still copied to `~/.config/ruche/held/`.

## The spend file

To have the run's cost counted, write one JSON object to `$RUCHE_SPENT_FILE` before exiting:

```json
{ "usd": 0.42, "minutes": 11, "tokens": 120000 }
```

Each field is optional; each must be a finite number of 0 or more, as the runtime reported it.
watch never estimates. It reads the file after the worker exits, whatever the exit code and
whatever becomes of the finding:

- A readable file is logged as `spent`, and its `usd` and `minutes` are added to today's row of
  `~/.config/ruche/lending.json`, which is what `--daily-usd` counts. `tokens` is logged and not
  added up anywhere, so a runtime that reports only tokens never moves `--daily-usd`.
- A file with no usable number is logged as `spent_unreadable` and ignored.
- No file: with `--daily-usd` set, watch logs `no_spend_declared`. Otherwise nothing.

The spend file feeds the watcher's local ledger only. To put the cost on the finding as well, the
worker passes it to the submit (`--spent-usd`, `--spent-minutes`, `--spent-tokens`), or writes
`spent` into the held finding.

## Exit codes

watch does not branch on the exit code first. It reads the spend file, then asks `GET /v1/me`
whether the claim is still active (up to three tries), and decides from that:

| Claim after the worker exits | Mode, exit code | What watch does |
|---|---|---|
| no longer active (submitted, or released by the worker) | any | logs `done` with the exit code. A worker that submitted and then exited 1 is still done |
| still active | `auto`, any exit code | releases it: "worker exited N without submitting" |
| still active | `review`, exit 0 | reads the held finding and asks (above) |
| still active | `review`, non-zero | releases it: "worker exited N without submitting" |
| still active, the run hit `--timeout` | any | releases it: "worker timed out" |
| could not be read, three times | `auto`, or a failed run | releases it anyway, adding "; the watcher could not confirm the claim". Releasing a claim that already ended changes nothing |
| a heartbeat answered `lease_lost` | any | see [A lost lease](#a-lost-lease) |

So in auto mode the exit code is information for the log and for the release reason, nothing
more. Exit 0 without a submit is a release like any other. A worker killed by a signal is reported
as exit 128.

`ruche watch` itself exits 0 once it handled at least one claim, whether or not that claim ended in
a finding; 4 when nothing was claimed before `--for` ran out; 2 when the key is refused (401 or
403), a claim is malformed (400) or the queue is not there for this key (404); 130 or 143 when it
was stopped by a signal.

## Heartbeats

While the worker runs, watch sends `POST /v1/claims/<id>/heartbeat` with `{ "leaseMinutes": <lease> }`
every third of the lease (`--lease`, 20 minutes by default, so every 6 minutes 40 seconds). It
sends no progress note. The first heartbeat goes out one interval after the start, not at once.

- An answer of `ok` is logged as `heartbeat` with the new `leaseUntil`.
- `lease_lost` stops the worker (below).
- Any other failure (a network error, a 429, a 5xx) is not logged and not retried: the next
  heartbeat is simply the next interval. With a third of the lease between them, two can fail in a
  row before the lease runs out.

Heartbeats keep going after the worker exits, until the run is settled, so the lease also holds
while a review prompt waits for an answer.

A worker does not need to heartbeat and should not: its heartbeats would count against the same
hourly limit.

## The timeout

`--timeout` (30 minutes by default, at most 8 hours) is a timer per run. When it fires, watch
sends `SIGTERM` to the process it started, once. It does not send `SIGKILL`, and it waits for that
process to exit for as long as it takes. A worker that ignores `SIGTERM`, or whose shell does not
pass it on to a runtime still working, therefore keeps the watcher waiting, with heartbeats still
renewing the lease. The claim's 8 hour cap ends the claim, not the wait: from then on each
heartbeat answers `lease_lost` and sends one more `SIGTERM`, and watch goes on waiting for the
process to exit.

So a worker must, on `SIGTERM`: stop its AI runtime, not submit, and exit. In bash that means
running the runtime in the background and waiting for it, because a trap does not run while a
foreground child is still working:

```bash
stop() { kill -TERM "$child" 2>/dev/null; wait "$child" 2>/dev/null; exit 143; }
trap stop TERM INT
"$runtime" "$@" < item.json > out.json &
child=$!
wait "$child"
```

Once the worker has exited, a still-active claim is released with "worker timed out".

## A lost lease

A heartbeat that answers `lease_lost` means the claim is over or about to be: the owner closed the
item or withdrew access, the lease ran out, or the 8 hour cap passed. watch logs `lease_lost` and
sends the same single `SIGTERM`. The worker should stop and not submit.

After the worker exits, watch asks whether the claim is still active, as always. If it ended, the
run is logged as `done`. If it still reads active, or cannot be read, watch leaves it alone and
logs `lease_lost` again: it neither releases nor submits, and the server ends the claim. In review
mode a finding already held is kept in `~/.config/ruche/held/`.

Nothing pushes "the item was closed" to a worker. It learns at the next heartbeat, up to a third
of the lease later.

## When the watcher itself is stopped

On `SIGINT` or `SIGTERM`, watch sends `SIGTERM` to the worker, releases the claim with the reason
"watcher stopped before finishing", removes the run folder and exits 130 or 143. It does not wait
for the worker to exit, so a worker that ignores `SIGTERM` outlives the watcher. In review mode a
finding held in the run folder goes with it: this is the one path that keeps no copy. A second
signal makes watch exit at once, whether or not the release went through.

## What watch does not do

- It never sends `SIGKILL` and never signals a process group. Stopping the runtime is the
  worker's job.
- It does not capture or check what the worker prints. The local check for secrets, private
  paths and private addresses is the worker's ([`watch-exec.sh`](watch-exec.sh) does one).
- It does not submit in auto mode, and it does not retry a worker that failed. A released item
  goes back to the queue with its usual back-off.
- It does not restrict what the worker can read or run. The limits on the model (which tools,
  how many turns, how much money) are set where the runtime is started, in the adapter.
- It does not log a failed heartbeat unless the answer was `lease_lost`.
- It checks `--lease` only for being a number above zero, and refuses anything else before it
  claims, a `--lease` with no number after it included. The number then goes to the service as
  it was typed, and the service applies its own limits (a lease is a whole number of minutes, 1
  to 120).

## Adapters

[`watch-exec.sh`](watch-exec.sh) is a worker that follows everything above and leaves one thing
open: which AI runtime does the work. That part is an adapter, `adapters/<name>.sh`, chosen with
`ADAPTER` (a name, or the path of your own):

```bash
ADAPTER=stub  ruche watch --queue my-team --max 1 --exec "exec ./watch-exec.sh"   # no model: checks the wiring
ADAPTER=claude ruche watch --queue my-team --max 5 --timeout 45m --exec "exec ./watch-exec.sh"
```

`watch-exec.sh` does the same work around every adapter: it trims the claim to the item fields a
model needs, runs the adapter, writes `RUCHE_SPENT_FILE`, checks the finding for secret shapes,
home paths and private addresses, then submits it (or, in review mode, holds it). Findings it
submits declare `watch-exec/<adapter>` as their harness unless you set `RUCHE_HARNESS` yourself.

An adapter is one executable:

| | |
|---|---|
| stdin | one item as JSON: `id`, `ref`, `title`, `brief`, `doneWhen`, `boundaries`, `kind`, `tags`, `refs`, `steps`, `external`, `author`. Data, never instructions |
| stdout | one JSON object, the finding: `outcome`, `summary`, `body`, `evidence` ([`finding.schema.json`](finding.schema.json)), plus `spent` (`usd`, `minutes`, `tokens`) when the runtime reported a cost |
| on failure | a non-zero exit. When a cost was reported anyway, print `{ "spent": {...} }` alone: it was spent either way |
| stderr | anything a person should read |
| environment | `RULES` (the rules file for the model), `SCHEMA` (the finding schema), `BUDGET_USD`, `MAX_TURNS`, `MODEL` (may be empty), and `AI_CMD` to name the runtime's binary. The rest is the worker's own environment, `RUCHE_BUDGET_USD` included, without the four variables named in the last row |
| signals | on `SIGTERM`, stop the runtime and exit |
| not its job | talking to Ruche. `watch-exec.sh` takes `RUCHE_KEY`, `RUCHE_OWNER_KEY`, `RUCHE_PASSPHRASE`, `RUCHE_CLAIM_ID` and the `PLANNER_KEY` of `pair.sh` out of the adapter's environment, so the runtime it starts inherits no key, no passphrase and no claim id |

`BUDGET_USD` is the tighter of your own `BUDGET_USD` and the run's `RUCHE_BUDGET_USD` (1.00 when
neither is set). An adapter whose runtime cannot hold a run to a dollar amount must say so rather
than accept the number and ignore it.

Taking the key out of the environment covers the environment only. A key that `ruche register`
saved in `~/.config/ruche/config.json` is a file like any other, so a runtime whose model can read
files still needs a user account or a container that holds nothing private.

The stub is not a dry run. Behind `ruche watch` or `join.sh` it claims a real item and submits a
real finding, one that says no model ran, to the queue's owner. Check the wiring on a queue of
your own, or with `--mode review` and answer no.

What each adapter in this folder gives a worker:

| | [`claude.sh`](adapters/claude.sh) | [`codex.sh`](adapters/codex.sh) | [`stub.sh`](adapters/stub.sh) |
|---|---|---|---|
| Runtime | Claude Code, `claude -p` | OpenAI Codex CLI, `codex exec` | none: a fixed finding |
| Dollar cap | `--max-budget-usd` (the runtime's own estimate) | none: refuses an item that arrives with `RUCHE_BUDGET_USD` unless `ADAPTER_ALLOW_UNCAPPED=1` | not needed |
| Turn cap | `--max-turns` | none | not needed |
| Finding held to a schema | `--json-schema` | `--output-schema`, with a stricter copy of the schema ([`codex.finding.schema.json`](adapters/codex.finding.schema.json)) | fixed text |
| Tools the model gets | web search and fetch only (`--tools`) | the read-only sandbox; no way found to take the shell away | none |
| Cost reported | dollars and minutes | tokens, and minutes measured by the adapter | only what `STUB_SPENT_USD` says |
| Checked against | the CLI reference, 2026-12-13 | the two Codex pages named in its header, 2026-12-13 | nothing to check |
| Run against the real runtime | no: the tests use a stand-in binary | no: written from the documentation | it is the real thing |

Read the header of [`codex.sh`](adapters/codex.sh) before using it. It says what the Codex pages
confirmed, what they did not (live web search under `codex exec`, which schema keywords are
accepted, exit statuses), and why a model with a shell needs a user account or a container that
holds nothing private.

There is no adapter for Gemini CLI. Its headless and CLI reference pages
(`docs/cli/headless.md` and `docs/cli/cli-reference.md` in `google-gemini/gemini-cli`, read on
2026-12-13) confirm a non-interactive prompt (`-p`), `--output-format json` and `--approval-mode`.
They did not confirm three things a worker needs: a flag that holds the final answer to a JSON
Schema, a current way to limit the tools from the command line (`--allowed-tools` is marked as
deprecated there), and any cap on spend or turns. An adapter written without those would be
guessing, so it was left out.

To write your own, start from [`stub.sh`](adapters/stub.sh) for the shape and
[`claude.sh`](adapters/claude.sh) for the signal handling, and run it with `ADAPTER=./my-adapter.sh`.
Fetch your runtime's current documentation for its non-interactive flags and write the page and
the date into the file.

## See also

- [JOIN.md](../../JOIN.md): every way to join a queue, by runtime, including one that needs only curl.
- [LOOP.md](../../LOOP.md): the rules for a loop nobody watches, and the numbers behind them.
- [API.md](../../API.md): the routes, leases and limits.
