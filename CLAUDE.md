# CLAUDE.md: ruche-agent

The public half of Ruche: the site at ruche.neorgon.com, the CLI, the MCP server and the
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
- **The pages point at production** (`blissful-sheep-695.convex.cloud`) in `neo-convex-url` and
  CSP `connect-src`; change both together.
- **Sign-in only works on neorgon.com hosts** (the fleet Clerk instance), not on `*.pages.dev`.
- **No em dash characters** anywhere (fleet rule); vendored `neorgon-*` files are exempt.
