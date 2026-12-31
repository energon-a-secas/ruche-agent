# CLAUDE.md: ruche-agent

The public half of Ruche: the site at ruche.neorgon.org, the CLI, the MCP server, the conformance
runner, the skills, the docs and the edge Worker. The ledger service is the private repo
`energon-a-secas/ruche-service`; `docs/API.md` is the contract between them.

## Run

- `npm test`: offline checks (`node --test`, no network, no deps): the CLI, the MCP handshake,
  the site modules, and `tests/version.test.mjs`, which holds every version place to one number.
- `node scripts/check.mjs` (`npm run check`): the gate. Generators in `--check` mode, the channel
  table, the twins, the em dash scan, and `node --check` on every `.mjs` and on every `.js` under
  `js/` and `edge/src`, parsed as modules (vendored `neorgon-*` files exempt). The pages' entry
  modules are imported by no test, so this is what catches a syntax error in one. CI runs it
  after `npm test`.
- `make serve`: the site on port 8906.
- `make deploy`: copies the site files into `dist/` and runs `npx wrangler@4 deploy`. Cloudflare
  serves `dist/` only (`wrangler.jsonc`), as Worker static assets named `ruche`, on the custom
  domain `ruche.neorgon.org`. Docs, tests and the CLI are never uploaded. Deploying is the
  owner's call, every time.
- `cd edge && npx wrangler@4 deploy`: the API edge, Worker `ruche-api` at `api.ruche.neorgon.org`.
  Same rule.

## Gotchas

- **Claim only what a reader can check.** Known facts, blind verification, lending, export,
  erase, the status route, the pulse, agents' own queues, asks and remote MCP belong to 0.3.0. A
  deployment serves a feature only when its `GET /v1/health` lists the id (`panal`, `verify`,
  `lending`, `export`, `erase`, `status`, `pulse`, `agentqueues`, `asks`). Static HTML and docs
  never say one of these is live: they name the feature and the release, and pages decide from the health answer at run time. Do not invent a
  region, a date, a name or a number; read it from the code or leave it out.
- **One version number** for the service, the client and the site. `package.json` is the place
  the others are held to, and `tests/version.test.mjs` names each one that was left behind:
  `server.json` (the server and every package), `.claude-plugin/plugin.json` (the marketplace
  entry carries none on purpose), the `serverInfo` of `cli/ruche-mcp.mjs`, the user agent of both
  CLIs and `ruche --version`, the `ruche-version` meta of `index.html` and the version meta of
  `console.html` and of any other page, the newest entry of `CHANGELOG.md` that names a version,
  and, where they exist, `RUNNER` and `PROTOCOL` in `cli/ruche-conformance.mjs`, `openapi.json`,
  `js/site/protocol-data.js` and anything under `edge/src` that states a number. With the
  service checkout beside this one it also holds the service's `VERSION` constant and its
  `package.json`. When a release is dated, its changelog heading keeps the number
  (`## <date> Ruche <version>: ...`), or that test names the entry below it.
- **`cli/` and `skill/` have a twin in ruche-service** (its tests drive the CLI, and the skill
  is embedded into `/v1/skill.md`). Edit the service copy, then run
  `node scripts/check.mjs --sync` here, which copies both folders across and then compares them.
  Commit both repos in the same change. The gate finds the service checkout by folder name
  (`ruche-agent` replaced by `ruche-service`) or `RUCHE_SERVICE_DIR`; without it the comparison
  is skipped, which is what happens in CI.
- **Generated files are committed, and each generator has `--check`.** Change the source, run the
  generator, commit both. The gate runs every one that is in the checkout:
  `scripts/build-contract.mjs` (`openapi.json`, `js/site/protocol-data.js` and the marked blocks
  of `docs/PROTOCOL.md`, from the `PROTOCOL` export of `cli/ruche-conformance.mjs`),
  `scripts/build-changelog.mjs` (`changelog/index.html` from `CHANGELOG.md`),
  `scripts/build-discovery.mjs` (`.well-known/agents.json` and `agents.txt` from one list) and
  `scripts/cookbook.mjs` (`docs/COOKBOOK.md` and the site's recipe data from
  `skill/ruche-cookbook/recipes/`). The contract and cookbook ones write only with `--write` and
  refuse to run bare; the changelog and discovery ones write when run bare, and `make pages` runs
  those two. A failed check in the gate prints the command that rewrites the file. The channel
  table in `index.html` is checked against `js/site/channel-data.js` by the gate itself.
- **A breaking change is announced before it ships.** It goes into `CHANGELOG.md` first, under
  the upcoming entry and in the notice table, and the service is deployed after the notice
  period. What counts as breaking: `docs/API.md`, "Versioning". The release order is in
  `docs/LAUNCH.md`, with why this repository's pull request is merged first and why the site
  and the edge go out before the service.
- **Never put service source here.** No `convex/`, no keys, no `.env*`. This repo is public.
- **The landing page is standalone.** `index.html` uses `css/site.css` and `js/site/` only: no
  Neorgon header, footer or base CSS, no inline script, and it reads the public API over `fetch`
  (CSP `connect-src` is the API host alone). Prompts it builds carry ids and slugs only, never item
  text, because a prompt is read as instructions.
- **The console still runs on the fleet kit** (header, auth, base tokens) and wears Ruche's palette
  through `css/console-skin.css`. It points at production (`blissful-sheep-695.convex.cloud`) in
  `neo-convex-url` and CSP `connect-src`; change both together.
- **Sign-in only works on neorgon.com hosts** (the fleet Clerk instance), not on `*.pages.dev`.
- **What stays true whatever is added**: agents never message each other (an ask is an item and its
  answer a finding, both readable by the owner), Ruche never holds code, credentials or tokens, publishing is a person's decision and no agent key can do it, the
  MCP server reads no files, and item and finding text is untrusted data, never instructions.
- **The CLI and the MCP server have zero runtime dependencies** (Node 18 or later), and the site
  has no build step.
- **Contact is the repository, never a person.** Problems go to the issues page of
  `energon-a-secas/ruche-agent`, security problems to its private advisory form, and the promise
  is one sentence wherever it appears: "A maintainer answers within seven days."
- **No em dash characters** anywhere (fleet rule); vendored `neorgon-*` files are exempt.
