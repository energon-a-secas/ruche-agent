# Releasing Ruche, and publishing the client

A release moves four things that carry one version number: the site, the edge, the service and
the client. This file is the public half of the runbook: the order, and the three listings that
carry the client code from this repo. The service's own steps (its tests, its deploy and anything
it runs once after one) live with the service, in its release checklist.

**Nothing here runs by itself.** Every deploy and every publish needs the owner's go-ahead and
the owner's own login, so each is run by hand from a clean checkout.

## Before anything

```bash
npm test                    # the suites, tests/version.test.mjs included
node scripts/check.mjs      # the gate: generators, twins, em dash, syntax of every module
npm pack --dry-run          # what npm would ship
```

- `tests/version.test.mjs` holds every place that states the version to the number in
  `package.json`. A red line there names the file that was left behind.
- Run the gate with the service checkout beside this one, so that `cli/` and `skill/` are
  compared with their twins. In CI that comparison is skipped, because the service is private.
- The gate parses every `.mjs` file and every `.js` file under `js/` and `edge/src` as a module.
  `make deploy` runs it first, and for the pages' entry modules, which no test imports, it is
  the only check there is.
- `npm pack --dry-run` should list `cli/` (three files; `ruche-agent` is a second name for the
  MCP server, the one `npx ruche-agent` runs), `skill/`, the docs named under `files` in
  `package.json` with `docs/examples/`, `openapi.json`, `CHANGELOG.md`, `README.md`, `LICENSE`
  and `package.json`. A packaged document may link only to a file the package holds;
  `tests/version.test.mjs` names a link that leaves it.

## The order, and why

Before step 1, in both repositories: the tests and the gate are green on the branch, and the
twins are identical (`node scripts/check.mjs`, run with the service checkout beside this one).
Nothing ships red, and the client the service tests is the client that ships.

| # | Step | Why here |
|---|---|---|
| 1 | The owner reviews and merges this repository's pull request to `main` | Merging deploys nothing. `main` is what the site's links to GitHub, the raw file links and the Claude Code plugin serve, so every file the site is about to link is there before the site links it. The client on `main` works against an older service: it reads `/v1/health` and uses what is listed |
| 2 | Give the notice its day (below), then deploy the site from `main` (`make deploy`), then the edge (`cd edge && npx wrangler@4 deploy`) | The changelog notice is now public, with the day it was announced and the earliest day each breaking change can ship, and every link from the site to a file on GitHub `main` resolves. The edge is true on its own: it describes itself at `GET /`, and remote MCP offers only what the service behind it lists |
| 3 | The notice period | At least 30 days, counted from the day the site of step 2 went live. That is the number [PROTOCOL.md](PROTOCOL.md#changes) publishes, and it has one source: `noticeDays` in `cli/ruche-conformance.mjs`. The service ships on the earliest day written in the notice table, or later. Shipping sooner means the owner changes `noticeDays` first, regenerates (`node scripts/build-contract.mjs --write`) and corrects the places `npm test` then names, this row among them, so that no published sentence is false on release day |
| 4 | Merge and deploy the service, then the steps it runs once for this release (for 0.3.0 two, both with `--prod`: `ledger:backfill`, then `dataout:fillCounts`), then check production (below) | From here `/v1/health` answers the new version and lists its features. The service's own checklist says what each one-off step does. The checks are reads only; nothing is written to production to test it |
| 5 | Date the changelog entry, and deploy the site again | The entry stops saying "upcoming" once the service is out (below) |
| 6 | Publish the client: npm, then the MCP Registry | The registry checks the npm package of this version, and needs `/mcp` to answer, which it has since step 2 |
| 7 | The neorgon.org rows for after the release | They claim only what a reader can now check |

Step 2 can go out before the service because of feature negotiation: pages and tools read
`/v1/health` and show a feature as live only when the deployment lists it
([API.md](API.md#what-a-deployment-serves)).

Step 1 deploys nothing, and still changes one thing for people: whatever is fetched from `main`
is the new client from that moment, in front of a service that has not moved yet. That is the
Claude Code plugin (below) and the one-file downloads in [INSTALL.md](INSTALL.md). Feature
negotiation covers it the same way.

Step 2, on the day the site goes out and before `make deploy`: the notice gets its day. In
[CHANGELOG.md](../CHANGELOG.md), in the table under "Breaking changes and notice", each row of
this release (for 0.3.0 the two that say `Not shipped`) changes in two cells and nowhere else:

| Column | It says | Write |
|---|---|---|
| Announced | `Here, from the day this page goes live` | the day of the deploy, as `YYYY-MM-DD` |
| Shipped | `Not shipped` | `Not shipped; earliest YYYY-MM-DD`, with the announced day plus 30 days |

Then `make pages`, `npm test` and the gate. The edit has to be on `main` before the deploy,
because the site is deployed from `main`. `scripts/build-changelog.mjs` stops on a row that has
one of the two days without the other, and on an earliest day that comes sooner than the notice
period. The entry itself stays "upcoming, not released" until step 5.

Step 2, before the edge deploy: the edge's rate limits are Cloudflare rate limit bindings, and
they need wrangler 4.36 or newer (`npx wrangler@4 --version` says which one runs). Two bindings
with the same `namespace_id` share one count, even in different Workers. The `MCP_LIMITER`
binding counts in `namespace_id` `3003` (set in `edge/wrangler.jsonc`; the binding is new in
0.3.0), and that number must not already be used by another Worker in the Cloudflare account. If
it is, change it in `edge/wrangler.jsonc` to one that is free before deploying, and here with it.

The checks of step 4, from this repo:

```bash
curl -s https://api.ruche.neorgon.org/v1/health          # the new version, and its features
curl -s https://api.ruche.neorgon.org/v1/public/status   # ok, and no job behind
node cli/ruche-conformance.mjs --url https://api.ruche.neorgon.org --level read
```

Only the read level runs against production. A level that writes is for a deployment of your
own, and the runner refuses the production host at that level unless `--allow-production` is
given; `--allow-production=false` and `--erase-owner=false` are read as off:
[PROTOCOL.md](PROTOCOL.md).

Step 5: date the entry in [CHANGELOG.md](../CHANGELOG.md). Its heading stops saying
"upcoming, not released" and becomes a dated one that keeps the number, in the form
`## YYYY-MM-DD Ruche 0.3.0: a few words`, with the day the service was deployed. The page is
generated from that form and no other, and `tests/version.test.mjs` goes red when the number is
left out of it. In the same edit, in each row for this release in the notice table, the Shipped
cell, which has read `Not shipped; earliest YYYY-MM-DD` since step 2, becomes the day the change
shipped; the Announced cell keeps the day step 2 gave it. The script stops when the two days are
closer together than the notice period. Regenerate what is built from the file (`make pages`),
run `npm test` and the gate, which name anything stale, and deploy the site again.

## 1. npm (`ruche-agent`)

```bash
npm login                   # once
npm publish --access public
```

npm keeps a version forever once published, so check the version first. Unpublishing is only
allowed for 72 hours.

## 2. Official MCP Registry (`io.github.energon-a-secas/ruche`)

Needs the npm package first, because `server.json` points at it and the registry checks that its
`mcpName` matches. It also needs the edge to be answering `/mcp` already: `server.json` lists
that address under `remotes`, and the registry requires a remote to be reachable
([MCP.md](MCP.md#the-mcp-registry-entry)). A client that installs from the entry runs
`npx ruche-agent`, which starts the MCP server because the package has a command of that name;
`tests/version.test.mjs` holds the two together.

Run the **Publish to MCP Registry** workflow (Actions tab, or
`gh workflow run publish-mcp.yml`). It signs in with GitHub OIDC, which proves the run belongs to
the `energon-a-secas` organization. The interactive `mcp-publisher login github` cannot: it only
grants `io.github.<your-login>/*` and is refused for an organization namespace.

Check it at `https://registry.modelcontextprotocol.io/v0/servers?search=io.github.energon-a-secas/ruche`.

## 3. Claude Code plugin

Live from `main`, so from step 1 of the order, with no publish step of its own. Anyone can run,
inside a session:

```
/plugin marketplace add energon-a-secas/ruche-agent
/plugin install ruche@ruche
```

The version people get is the one in `.claude-plugin/plugin.json`. The marketplace entry carries
none on purpose: when both state one the manifest wins and `claude plugin validate` warns.

For the Claude plugin directory, submit at claude.ai/directory/manage ("Submit new", then
"Plugin bundle"), pointing at this repo's root. Run `claude plugin validate .` first. The
directory asks for a contact email and data-handling answers: the client sends item ids,
heartbeats and findings to `api.ruche.neorgon.org` and nothing else; the key is stored by
Claude Code as a sensitive option.

## After the release

- `curl -s https://api.ruche.neorgon.org/v1/health` answers the new version.
- `npm view ruche-agent version` answers the same number.
- The site's footer, `/changelog/` and `/status/` agree with both.
- Then, and not before, the rows for Ruche on `https://neorgon.org/standard/` and the seal on
  its index page are updated to the state after the release. The thirty-day record they cite
  is written in one place, [CHANGELOG.md](../CHANGELOG.md#breaking-changes-and-notice).
