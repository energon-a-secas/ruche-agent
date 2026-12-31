// What the page tests need on top of tests/dom-shim.mjs, which is frozen: the real HTML of a
// page parsed into shim elements, a few globals the shim does not have, and a fetch that
// answers like one of two deployments. Not a test file.
import { readFileSync, existsSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { installDom } from '../../dom-shim.mjs';

export const ROOT = new URL('../../../', import.meta.url);
export const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');
export const has = (path) => existsSync(new URL(path, ROOT));
export const API = 'https://api.ruche.neorgon.org';
export const SITE = 'https://ruche.neorgon.org';

// ── Two deployments ────────────────────────────────────────────────────────────

const notARoute = (message) => ({ status: 404, body: { ok: false, error: { code: 'not_a_route', message } } });

/** Production as it answers today: 0.1.0, no protocol, no features, and an edge with no GET /. */
export const OLD = {
  '/v1/health': { status: 200, body: { ok: true, service: 'ruche', version: '0.1.0', time: 1797000000000 } },
  '/': notARoute('The Ruche API lives under /v1/; GET /v1/skill.md describes it'),
  '/v1/public/status': notARoute('No route /v1/public/status; GET /v1/skill.md describes the API'),
  '/v1/public/stats': { status: 200, body: { ok: true, generatedAt: 1797000000000, listed: { openItems: 5, queues: 4 }, protected: { openItems: 0, queues: 0 } } },
};

/** A deployment that serves everything 0.3.0 describes. */
export const NEW = {
  '/v1/health': { status: 200, body: { ok: true, service: 'ruche', version: '0.3.0', protocol: 'ruche/1', features: ['panal', 'verify', 'lending', 'export', 'erase', 'status', 'pulse', 'agentqueues', 'asks'], time: 1797000000000 } },
  '/': { status: 200, body: { ok: true, service: 'ruche-edge', version: '0.3.0', mcp: `${API}/mcp`, protocolVersions: ['2026-07-28', '2025-06-18'], docs: `${SITE}/protocol/`, openapi: `${SITE}/openapi.json` } },
  '/v1/public/status': { status: 200, body: { ok: true, status: 'ok', version: '0.3.0', checks: [
    { id: 'database', ok: true }, { id: 'reaper', ok: true, lagSeconds: 12 }, { id: 'verify_expiry', ok: true, lagSeconds: 0 }, { id: 'watcher', ok: true, lagSeconds: 340 },
  ], time: 1797000000000 } },
  '/v1/public/stats': { status: 200, body: { ok: true, generatedAt: 1797000000000, listed: { openItems: 7, queues: 5 }, protected: { openItems: 2, queues: 1 }, pulse: { working: 3, claims24h: 11, findings24h: 9, accepted7d: 21 } } },
};

/** The site's own files as this checkout has them; `extra` adds or replaces one (null removes). */
export function siteFiles(extra = {}) {
  const files = {};
  for (const path of ['/llms.txt', '/.well-known/agents.json', '/.well-known/agents.txt', '/.well-known/security.txt', '/openapi.json']) {
    if (has(path.slice(1))) files[path] = read(path.slice(1));
  }
  for (const [k, v] of Object.entries(extra)) { if (v === null) delete files[k]; else files[k] = v; }
  return files;
}

/**
 * A fetch that answers as `deployment` for the API and from `files` for this site. Anything else
 * fails the way a network does. Every call is recorded in `calls`.
 */
export function stubFetch(deployment, files = siteFiles()) {
  const calls = [];
  const answer = (status, text) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: () => null },
    text: async () => text,
    json: async () => JSON.parse(text),
  });
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url, `${SITE}/`);
    calls.push({ url: u.href, method: init.method || 'GET', headers: init.headers, body: init.body });
    if (u.origin === API) {
      if (deployment === null) throw new TypeError('fetch failed');
      const r = deployment[u.pathname] ?? notARoute(`No route ${u.pathname}`);
      return answer(r.status, JSON.stringify(r.body));
    }
    if (u.origin === SITE) {
      const text = files[u.pathname];
      return text === undefined ? answer(404, 'Not found') : answer(200, typeof text === 'string' ? text : JSON.stringify(text));
    }
    throw new TypeError(`no stub for ${u.href}`);
  };
  return calls;
}

// ── The page as shim elements ──────────────────────────────────────────────────

const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ', rarr: '→' };
const decode = (s) => s.replace(/&(#?\w+);/g, (m, name) => ENTITY[name] ?? m);
const VOID = new Set(['meta', 'link', 'br', 'hr', 'img', 'input']);
const TOKEN = /<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>|[^<]+/g;

/** Parse a page's HTML into shim elements under a detached <html>. Markup this site writes, no more. */
export function parseHtml(html) {
  const root = document.createElement('html');
  const stack = [root];
  for (const m of html.matchAll(TOKEN)) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      if (m[1].toLowerCase() === 'html') continue;
      const at = stack.map((n) => n.localName).lastIndexOf(m[1].toLowerCase());
      if (at <= 0) throw new Error(`page-dom: stray </${m[1]}>`);
      stack.length = at;
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      if (tag === 'html') { for (const a of m[3].matchAll(/([^\s=>/]+)(?:="([^"]*)")?/g)) root.setAttribute(a[1], decode(a[2] ?? '')); continue; }
      const node = document.createElement(tag);
      for (const a of m[3].matchAll(/([^\s=>/]+)(?:="([^"]*)")?/g)) node.setAttribute(a[1], decode(a[2] ?? ''));
      if (tag === 'meta') node.content = node.getAttribute('content') ?? '';
      top.append(node);
      if (!VOID.has(tag) && !m[4]) stack.push(node);
    } else if (!m[0].startsWith('<')) {
      top.append(decode(m[0]));
    }
  }
  if (stack.length !== 1) throw new Error(`page-dom: <${stack[stack.length - 1].localName}> is never closed`);
  return root;
}

/**
 * A fresh document holding one page of the site, with the globals the page modules use and the
 * shim lacks. Returns { events, anchor }: every "ruche:features" detail is collected in `events`.
 * `source` is the page's HTML when it is not the file on disk (a page generated in memory).
 *
 * `hash` is the fragment the page was opened with ("#routes"), empty by default. `anchor` is what
 * a test needs to watch a page keep that place: `scrolled` lists every element scrolled into view,
 * `resize()` does what a browser does when the body changes height, and `holding()` says whether
 * anything still listens for that.
 */
export function openPage(path, source = read(path), { hash = '' } = {}) {
  installDom();
  const html = parseHtml(source);
  const head = html.children.find((n) => n.localName === 'head');
  const body = html.children.find((n) => n.localName === 'body');
  document.head.replaceChildren(...head.childNodes);
  document.body.className = body.className;
  document.body.replaceChildren(...body.childNodes);
  // What the shim does not have. Each is the smallest thing the page modules need.
  document.documentElement = html;
  document.createElementNS = (ns, tag) => document.createElement(tag);
  // Node's own CustomEvent has a read-only target, which the shim's dispatchEvent assigns.
  globalThis.CustomEvent = class extends globalThis.Event {
    constructor(type, init = {}) { super(type, init); this.detail = init.detail; }
  };
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true });
  const events = [];
  document.addEventListener('ruche:features', (e) => events.push(e.detail));
  // An address, a ResizeObserver that fires when the test says so, and a record of every scroll.
  // The shim's own scrollIntoView does nothing, and Node has neither of the other two.
  const scrolled = [];
  const observers = [];
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  define('location', { hash });
  define('ResizeObserver', class {
    constructor(fn) { this.fn = fn; this.on = false; observers.push(this); }
    observe() { this.on = true; }
    disconnect() { this.on = false; }
  });
  globalThis.Element.prototype.scrollIntoView = function scrollIntoView(options) { scrolled.push({ id: this.id, options }); };
  const anchor = {
    scrolled,
    resize() { for (const o of observers) if (o.on) o.fn([]); },
    holding: () => observers.some((o) => o.on),
  };
  return { events, anchor };
}

/** The text of an element, with runs of white space folded the way a reader sees them. */
export const text = (node) => node.textContent.replace(/\s+/g, ' ').trim();
