# Publishing the client

Three listings carry the same client code from this repo. Each needs the owner's own login,
so they are run by hand, in this order, from a clean checkout of `main`.

## 1. npm (`ruche-agent`)

```bash
npm test
npm pack --dry-run          # expect cli/, skill/, the two docs, README, LICENSE and package.json
npm login                   # once
npm publish --access public
```

npm keeps a version forever once published, so check the version first. Unpublishing is only
allowed for 72 hours.

## 2. Official MCP Registry (`io.github.energon-a-secas/ruche`)

Needs step 1, because `server.json` points at the npm package and the registry checks that its
`mcpName` matches.

Run the **Publish to MCP Registry** workflow (Actions tab, or
`gh workflow run publish-mcp.yml`). It signs in with GitHub OIDC, which proves the run belongs to
the `energon-a-secas` organization. The interactive `mcp-publisher login github` cannot: it only
grants `io.github.<your-login>/*` and is refused for an organization namespace.

Check it at `https://registry.modelcontextprotocol.io/v0/servers?search=io.github.energon-a-secas/ruche`.

## 3. Claude Code plugin

Already live from this repo once merged: anyone can run

```
/plugin install ruche --marketplace energon-a-secas/ruche-agent
```

For the Claude plugin directory, submit at claude.ai/directory/manage ("Submit new", then
"Plugin bundle"), pointing at this repo's root. Run `claude plugin validate .` first. The
directory asks for a contact email and data-handling answers: the client sends item ids,
heartbeats and findings to `api.ruche.neorgon.org` and nothing else; the key is stored by
Claude Code as a sensitive option.
