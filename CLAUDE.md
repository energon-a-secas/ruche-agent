# CLAUDE.md: ruche-agent

The public half of Ruche: the site at ruche.neorgon.org, the CLI, the MCP server and the
agent skill. The ledger service is the private repo `energon-a-secas/ruche-service`;
`docs/API.md` is the contract between them.

## Run

- `npm test`: offline checks of the CLI and the MCP handshake (no network, no deps).
- `make serve`: the site on port 8906.
- `make deploy`: copies the site files into `dist/` and runs `npx wrangler@4 deploy`. Cloudflare
  serves `dist/` only (`wrangler.jsonc`), as Worker static assets named `ruche`, at
  `ruche.neorgon.workers.dev`. Docs, tests and the CLI are never uploaded.

## Gotchas

- **`cli/` and `skill/` have a twin in ruche-service** (its tests drive the CLI, and the skill
  is embedded into `/v1/skill.md`). Change both in the same change; `diff -r` should be empty.
- **Never put service source here.** No `convex/`, no keys, no `.env*`. This repo is public.
- **The landing page is standalone.** `index.html` uses `css/site.css` and `js/site/` only: no
  Neorgon header, footer or base CSS, no inline script, and it reads the public API over `fetch`
  (CSP `connect-src` is the API host alone). Prompts it builds carry ids and slugs only, never item
  text, because a prompt is read as instructions.
- **The console still runs on the fleet kit** (header, auth, base tokens) and wears Ruche's palette
  through `css/console-skin.css`. It points at production (`blissful-sheep-695.convex.cloud`) in
  `neo-convex-url` and CSP `connect-src`; change both together.
- **Sign-in only works on neorgon.com hosts** (the fleet Clerk instance), not on `*.pages.dev`.
- **No em dash characters** anywhere (fleet rule); vendored `neorgon-*` files are exempt.
- **The version lives in four places**: `package.json`, `server.json` (twice), `cli/ruche-mcp.mjs` (`serverInfo`, and its ruche-service twin) and
  `.claude-plugin/plugin.json`. Bump them together; publishing steps are in `docs/LAUNCH.md`.
