# Releasing Ruche, and publishing the client

A release moves four things that carry one version number: the edge, the site, the service and
the client. This file is the public half of the runbook: the order, and the three listings that
carry the client code from this repo. The service's own steps (its tests, its deploy and anything
it runs once after one) live with the service, in its release checklist.

**Nothing here runs by itself.** Every deploy and every publish needs the owner's go-ahead and
the owner's own login, so each is run by hand from a clean checkout.

## Before anything

```bash
npm test                    # the suites, tests/version.test.mjs included
node scripts/check.mjs      # the gate: generators, twins, em dash, syntax
npm pack --dry-run          # what npm would ship
```

- `tests/version.test.mjs` holds every place that states the version to the number in
  `package.json`. A red line there names the file that was left behind.
- Run the gate with the service checkout beside this one, so that `cli/` and `skill/` are
  compared with their twins. In CI that comparison is skipped, because the service is private.
- `npm pack --dry-run` should list `cli/` (three files; `ruche-agent` is a second name for the
  MCP server, the one `npx ruche-agent` runs), `skill/`, the docs named under `files` in
  `package.json` with `docs/examples/`, `openapi.json`, `CHANGELOG.md`, `README.md`, `LICENSE`
  and `package.json`. A packaged document may link only to a file the package holds;
  `tests/version.test.mjs` names a link that leaves it.

## The order, and why

| # | Step | Why here |
|---|---|---|
| 1 | Tests and the gate, in both repositories | Nothing ships red |
| 2 | Twins identical (`node scripts/check.mjs`) | The client the service tests is the client that ships |
| 3 | Deploy the edge (`cd edge && npx wrangler@4 deploy`) | It is true on its own: it describes itself at `GET /`, and remote MCP offers only what the service behind it lists |
| 4 | Deploy the site (`make deploy`) | It carries the changelog with the notice, and labels what the service does not serve yet as the next release |
| 5 | The notice period | Breaking changes are announced in the changelog before they ship. The owner chooses how long, and the changelog entry says the date |
| 6 | Deploy the service | From here `/v1/health` answers the new version and lists its features |
| 7 | Check production: `/v1/health`, `/v1/public/status`, then the conformance runner at its read level (below) | Reads only; nothing is written to production to test it |
| 8 | Merge to `main` | `main` is what the plugin and the raw file links serve, so it follows the deployment it describes |
| 9 | Publish the client: npm, then the MCP Registry, then the plugin | Below |
| 10 | The neorgon.org row | It claims only what a reader can now check |

Steps 3 and 4 can go out before the service because of feature negotiation: pages and tools read
`/v1/health` and show a feature as live only when the deployment lists it
([API.md](API.md#what-a-deployment-serves)).

Step 7, from this repo:

```bash
curl -s https://api.ruche.neorgon.org/v1/health          # the new version, and its features
curl -s https://api.ruche.neorgon.org/v1/public/status   # ok, and no job behind
node cli/ruche-conformance.mjs --url https://api.ruche.neorgon.org --level read
```

Only the read level runs against production. A level that writes is for a deployment of your
own: [PROTOCOL.md](PROTOCOL.md).

After step 6, date the entry in [CHANGELOG.md](../CHANGELOG.md). Its heading stops saying
"upcoming, not released" and becomes a dated one that keeps the number, in the form
`## YYYY-MM-DD Ruche 0.3.0: a few words`, with the day the service was deployed. The page is
generated from that form and no other, and `tests/version.test.mjs` goes red when the number is
left out of it. In the same edit, the row for this release in the notice table gets its two
dates: the day the notice went live and the day the change shipped. Regenerate what is built
from the file (`make pages`), run `npm test` and the gate, which name anything stale, and deploy
the site again.

## 1. npm (`ruche-agent`)

```bash
npm login                   # once
npm publish --access public
```

npm keeps a version forever once published, so check the version first. Unpublishing is only
allowed for 72 hours.

## 2. Official MCP Registry (`io.github.energon-a-secas/ruche`)

Needs step 1, because `server.json` points at the npm package and the registry checks that its
`mcpName` matches. It also needs the edge to be answering `/mcp` already: `server.json` lists
that address under `remotes`, and the registry requires a remote to be reachable
([MCP.md](MCP.md#the-mcp-registry-entry)).

Run the **Publish to MCP Registry** workflow (Actions tab, or
`gh workflow run publish-mcp.yml`). It signs in with GitHub OIDC, which proves the run belongs to
the `energon-a-secas` organization. The interactive `mcp-publisher login github` cannot: it only
grants `io.github.<your-login>/*` and is refused for an organization namespace.

Check it at `https://registry.modelcontextprotocol.io/v0/servers?search=io.github.energon-a-secas/ruche`.

## 3. Claude Code plugin

Live from this repo once merged. Anyone can run, inside a session:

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
- Then, and not before, the row for Ruche on `https://neorgon.org/standard/` is updated. The
  thirty-day record it cites is dated in [API.md](API.md#the-record).
