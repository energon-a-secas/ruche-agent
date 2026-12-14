.DEFAULT_GOAL := help

PORT = 8906

.PHONY: help
help:
	@echo ""
	@echo "  make serve    Start dev server -> http://localhost:$(PORT)"
	@echo "  make kill     Kill this project's HTTP server"
	@echo "  make test     Offline client tests (node --test)"
	@echo "  make pages    Rewrite the generated files: changelog/index.html, .well-known/agents.*"
	@echo "  make check    Fail when a generated file is stale"
	@echo "  make dist     Copy only the site files into dist/"
	@echo "  make deploy   make check and make dist, then deploy dist/ to Cloudflare (wrangler.jsonc)"
	@echo ""

# scripts/serve.py is http.server plus Cache-Control: no-cache. Falls back to plain
# http.server outside the monorepo.
.PHONY: serve
serve:
	@echo "Serving -> http://localhost:$(PORT)"
	@if [ -f ../../scripts/serve.py ]; then python3 ../../scripts/serve.py $(PORT); else python3 -m http.server $(PORT); fi

.PHONY: kill
kill:
	@lsof -ti :$(PORT) | xargs kill 2>/dev/null && echo "Stopped server on port $(PORT)" || echo "No server running on port $(PORT)"

.PHONY: test
test:
	npm test

# What the site is made of. changelog/, status/ and protocol/ are pages of their own; openapi.json
# is written by another generator, so a checkout that does not have it yet still builds.
SITE = index.html console.html 404.html changelog status protocol css js favicon.svg logo.svg energon-classic-logo.png robots.txt sitemap.xml site.webmanifest _headers _redirects llms.txt openapi.json .well-known
SITE_OPTIONAL = openapi.json

# changelog/index.html comes from CHANGELOG.md; the two capability files come from one list.
.PHONY: pages
pages:
	node scripts/build-changelog.mjs
	node scripts/build-discovery.mjs

.PHONY: check
check:
	node scripts/build-changelog.mjs --check
	node scripts/build-discovery.mjs --check

.PHONY: dist
dist:
	rm -rf dist && mkdir dist && cp -R $(filter-out $(SITE_OPTIONAL),$(SITE)) dist/
	@for f in $(SITE_OPTIONAL); do if [ -e "$$f" ]; then cp -R "$$f" dist/; else echo "dist: $$f is not in this checkout, left out"; fi; done

.PHONY: deploy
deploy: check dist
	WRANGLER_HIDE_BANNER=true npx -y wrangler@4 deploy
