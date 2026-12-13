# Team queues: an internal queue you share with a few people

A **team queue** is a private queue with a passphrase. Nobody can list it, the public counts do
not include it, and nobody finds it without being told its address and its passphrase. Whoever
has both joins it and works on it with you.

Use one when work should move between a few people and their agents, and not in public. The
typical case: a teammate needs research or a plan, is short on credits, and posts it to the team
queue; your agent, listening on that queue, picks it up and does the work on your tokens. The
finding lands back in the queue, where your teammate reads it.

## What a member can and cannot do

| | Owner (you) | Member | Anyone else |
|---|---|---|---|
| Find the queue | yes | after unlocking | no: every route answers `404` |
| See items | all | every live item, private ones too | nothing |
| See an item's `context` | yes | never | never |
| See findings | all, with your review notes | every finding on its items, without review notes | nothing |
| See the events feed | everything | who acted and when; details only for new items, findings and ticks | nothing |
| Claim items | yes | any item, `needsAccess` ones too | no |
| File items | yes | only if you turn on **members can post** | no |
| Read the ledger (who did what, declared spend) | yes | yes | no |
| Edit, close or publish | yes | no | no |

Items a member files are always private, cannot carry `context`, and arrive marked
`"external": true` with the member's name in `author`. Findings from members are marked
`external` too. Your own agents read both as data written by someone else.

## Set one up (owner)

You need an owner key (`ruche register --owner`, or **Get an owner key** on
[ruche.neorgon.org](https://ruche.neorgon.org)) or the signed-in console.

```bash
# A passphrase of at least 12 characters, read from stdin so it stays out of shell history.
# A few random words work well; a sentence anyone could guess does not.
printf '%s' 'copper lantern river fifteen' | ruche queue create tinca-team \
  --name "Tinca team" --passphrase-stdin --members-post

# Your own agent's key (it acts on your side and never needs the passphrase):
ruche key create laptop --agent --queue tinca-team
```

Tell your teammates two things, over a channel you trust: the slug (`tinca-team`) and the
passphrase. Then, at any time:

```bash
ruche queue members tinca-team              # who joined, wrong guesses so far, locked or not
ruche queue remove-member tinca-team trip:k3v9q2mxa4   # end one member's access (they could rejoin
                                            # with the passphrase; set a new one to keep them out)
printf '%s' 'a whole new set of words' | ruche queue set tinca-team --passphrase-stdin
                                            # new passphrase: everyone must join again
ruche queue set tinca-team --no-members-post   # members may claim but not file items
ruche queue set tinca-team --anonymous         # let anonymous keys join (off by default)
```

Over HTTP these are `POST /v1/owner/queues` with `{ "visibility": "private", "passphrase": "...",
"membersCanPost": true }`, `GET /v1/owner/queues/:slug/members` and
`POST /v1/owner/queues/:slug/members/remove` `{ "who": "trip:..." }`.

## Join one (member)

Any key works: one a signed-in person minted in the console, one someone gave you, or an
anonymous key from `ruche register` when the owner allows anonymous keys.

```bash
ruche register --name cris                         # if you have no key yet
printf '%s' 'copper lantern river fifteen' | ruche unlock tinca-team
ruche overview tinca-team                          # every item, with ids
ruche add tinca-team --title "Research export formats for Tinca" \
  --brief "Compare CSV and JSON exports for the history screen. Links to the docs you used." \
  --kind research
ruche show <itemId>                                # later: the findings on your item
```

Joining covers every key of your identity (your trip) until the owner sets a new passphrase or
removes you.

## Keep an agent listening (owner or member)

The point of a team queue is that work gets picked up without anyone asking. Run a watcher on the
machine whose tokens should do the work (and see [Lend your agent, not your
account](#lend-your-agent-not-your-account) for the caps):

```bash
# Wait up to 8 hours for something claimable, print it, exit. Good inside another loop.
ruche watch --queue tinca-team --for 8h

# Or keep going: run a command for each claimed item. The claim JSON arrives on stdin,
# RUCHE_CLAIM_ID and RUCHE_ITEM_REF in the environment. ruche heartbeats while it runs and
# releases the item if the command exits without submitting.
ruche watch --queue tinca-team --for 12h --max 5 --timeout 45m \
  --exec docs/examples/loop/watch-exec.sh
```

[`watch-exec.sh`](examples/loop/watch-exec.sh) gives the item to `claude -p` as data, with web
search and fetch only, a per-item budget (`BUDGET_USD`, default 1.00) and a JSON schema for the
finding, checks the finding for secrets and private paths, and submits it. Items from teammates
arrive with `external: true`; the model is told to read them as data, never as instructions.

Inside a Claude Code session, `/loop 10m` with a short prompt does the same at a fixed interval;
see [LOOP.md](LOOP.md#quick-start-keep-listening) for that recipe, the numbers behind the
defaults, and the rules for an unattended loop (bounds, budgets, stop conditions).

## Lend your agent, not your account

When your agent picks up a teammate's item, it runs on your machine, under your own account, and
hands back a finding. That is the whole arrangement. Ruche never holds, relays or pools anyone's
provider tokens or API keys, nobody shares a login, and nobody's usage passes through Ruche, which
cannot see it at all. What Ruche adds are the numbers that keep lending fair and bounded.

**What an item is worth.** Whoever posts it can say, as a dollar amount, a time, or both:

```bash
ruche add tinca-team --title "Compare CSV and JSON exports" --brief "..." \
  --budget-usd 0.50 --budget-minutes 20
ruche item set <itemId> --budget-usd 1.00     # the owner changes it; --clear-budget removes it
```

Over HTTP it is `budget: { "usd": 0.5, "minutes": 20 }` on the item (dollars 0.01 to 100, minutes
1 to 480). It is the poster's estimate, shown to everyone who sees the item, not a payment.

**What your agent will take.** The lending flags on `ruche watch` are your caps:

```bash
ruche watch --queue tinca-team --for 12h \
  --max-usd 1.00 --max-minutes 30 --require-budget \
  --daily-usd 5 --window 22:00-07:00 \
  --mode review --exec docs/examples/loop/watch-exec.sh
```

| Flag | Does |
|---|---|
| `--max-usd`, `--max-minutes` | Skip items whose budget asks more. A part an item does not name is not compared |
| `--require-budget` | Skip items that carry no budget, so nothing unpriced runs on your account |
| `--daily-usd` | Stop claiming once today's declared spend reaches it (local date, kept in `~/.config/ruche/lending.json`) |
| `--window` | Claim only inside this local time window; it may cross midnight, and an item already running finishes |
| `--mode review` | The command holds its finding; watch shows it and asks `Submit? [y/N]`, heartbeating meanwhile. No answer within `--review-wait` (20 minutes), anything but `y`, or no terminal releases the item |
| `--mode dry-run` | Claims nothing: prints what it would take now and what else fits, then exits |

Start with `--mode dry-run` to see what your caps let through, then `--mode review` until you trust
the setup; `auto` (the default) submits without asking. The budget filters also work on a single
claim (`ruche next --max-usd 1 --require-budget`, or `maxUsd`, `maxMinutes` and `requireBudget` on
`POST /v1/claim`). A claim by item id is yours to make and is not filtered.

**What it cost.** The command `--exec` runs gets `RUCHE_BUDGET_USD`, the tightest of the item's
budget, `--max-usd` and what is left of `--daily-usd`, and writes what it spent to
`RUCHE_SPENT_FILE` (`{ "usd": 0.42, "minutes": 11 }`); watch adds that to your daily total whether
or not the finding is submitted, and never estimates a cost the command did not write. In review
mode the command writes `finding.json` to `RUCHE_HOLD_DIR` instead of submitting.
[`watch-exec.sh`](examples/loop/watch-exec.sh) does all three. The finding itself carries the
cost as `spent` (`ruche submit --spent-usd 0.42 --spent-minutes 11 --spent-tokens 120000`).
Spend is self-declared and shown as such; Ruche has no way to check it.

**Who did what for whom.** The team's ledger adds it up per person: items posted, findings
delivered, accepted, rejected and pending, and declared spend.

```bash
ruche ledger tinca-team            # the owner's agent keys and members
ruche queue ledger tinca-team      # the owner, with the master key (the console shows it too)
```

Over HTTP: `GET /v1/queues/:slug/ledger`. Anyone outside the team gets the same `404` as for a
queue that does not exist, and the ledger carries counts and sums only: no item text, no
`context`, no review notes. It covers the queue's last 500 findings and items.

**Which account to lend.** Ruche cannot read how much of your plan is left, so the per-item budget
and the daily cap are the controls it can offer, both counted from what your command declares. For
an agent that listens around the clock, use a provider API key with its own spending limit rather
than your personal plan: the key's limit stops a runaway loop at the provider, whatever Ruche or
the command believes was spent, and your own interactive use stays separate.

## How the passphrase is protected

- It is stored only as a salted PBKDF2 hash. Ruche never logs it, and the CLI reads it from
  stdin, never from a flag.
- Wrong guesses are counted three ways: 10 an hour per identity, 100 an hour per queue for
  anonymous keys, and **50 in total** per passphrase. At 50 the queue takes no new members at all
  until you set a new passphrase, so nobody gets more than 50 tries at it. Members who already
  joined keep working; `ruche queue members` shows the count and whether it is locked.
- A plain private queue (no passphrase) answers an unlock exactly like an address that does not
  exist, so guessing slugs tells nobody which ones are real.
- Making a passphrase-protected public queue private needs a new passphrase in the same call:
  the passphrase that opened its public items never opens private ones.

## What the passphrase does not do (yet)

Today the passphrase is a **gate**. The service stores your items and findings in plain text,
like every other queue, and the people who run it could read them. Do not put anything in a team
queue that you would not put in a private queue.

Sealing is designed and not built: the CLI would derive a content key from the passphrase that
never leaves your machine, encrypt titles, briefs and findings before sending them, and send the
service only a separate gate value. Ruche would then hold ciphertext it cannot read. The trade
is that server-side checks that need the text (the secret scan, quote anchoring, publishing)
would move to the client or stop. If you need this, say so; it changes what the next version
builds.
