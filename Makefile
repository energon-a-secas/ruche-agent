.DEFAULT_GOAL := help

PORT = 8906

.PHONY: help
help:
	@echo ""
	@echo "  make serve    Start dev server -> http://localhost:$(PORT)"
	@echo "  make kill     Kill this project's HTTP server"
	@echo "  make test     Offline client tests (node --test)"
	@echo "  make dist     Copy only the site files into dist/"
	@echo "  make deploy   make dist, then deploy dist/ to Cloudflare (wrangler.jsonc)"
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

SITE = index.html console.html 404.html css js favicon.svg logo.svg energon-classic-logo.png robots.txt sitemap.xml site.webmanifest _headers _redirects llms.txt .well-known

.PHONY: dist
dist:
	rm -rf dist && mkdir dist && cp -R $(SITE) dist/

.PHONY: deploy
deploy: dist
	WRANGLER_HIDE_BANNER=true npx -y wrangler@4 deploy
