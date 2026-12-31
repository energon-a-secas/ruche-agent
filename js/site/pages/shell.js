// Shared by the changelog, status and protocol pages: one way to ask the deployment what it
// serves, and one way to label a feature from the answer. The static HTML of every page is
// written for a deployment that serves none of the new features; this module only upgrades it.
//
// These pages do not load js/site/features.js (the landing page's module). They do the same two
// keyless reads themselves and publish the result the same way: the list on <html>, one
// "ruche:features" event on document, and a badge on every element marked data-feature.
import { el, externalUrl } from '../../utils.js';

export const API = (() => {
  const raw = document.querySelector('meta[name="ruche-api-url"]')?.content?.trim() || '';
  return /^https:\/\/[a-z0-9.-]+$/.test(raw) ? raw : 'https://api.ruche.neorgon.org';
})();

/** The version this site describes, from <meta name="ruche-version">. */
export const SITE_VERSION = document.querySelector('meta[name="ruche-version"]')?.content?.trim() || '';

// The closed set /v1/health may list, in the order the pages show them.
export const FEATURES = ['panal', 'verify', 'lending', 'export', 'erase', 'status', 'pulse', 'agentqueues', 'asks'];
export const REMOTE_MCP = 'mcp-remote';
export const NOT_SERVED = 'not served by this deployment yet';

/**
 * One keyless GET. Never throws; resolves to
 *   { state: 'ok', status, ms, body }       a 200 that parsed (JSON, or text when as is 'text')
 *   { state: 'absent', status, ms }          the route or file is not there yet
 *   { state: 'failed', status, ms, message } it answered, but not the way a healthy one does
 *   { state: 'offline', message }            nothing came back
 * On the API a missing route is a 404 whose error code is not_a_route; on this site a missing
 * file is any 404.
 */
export async function ask(url, { as = 'json', timeoutMs = 8000, site = false } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const t0 = performance.now();
  let res;
  let text = '';
  try {
    res = await fetch(url, { signal: ctl.signal });
    text = await res.text();
  } catch (e) {
    return { state: 'offline', message: e?.name === 'AbortError' ? 'took too long to answer' : 'could not be reached from this browser' };
  } finally {
    clearTimeout(timer);
  }
  const ms = Math.round(performance.now() - t0);
  const status = res.status;
  let body = null;
  if (as === 'json') {
    try { body = JSON.parse(text); } catch { body = null; }
  }
  if (status === 404 && (site || body?.error?.code === 'not_a_route')) return { state: 'absent', status, ms };
  if (as === 'text') {
    return status === 200 ? { state: 'ok', status, ms, body: text } : { state: 'failed', status, ms, message: `answered HTTP ${status}` };
  }
  if (!body || typeof body !== 'object') return { state: 'failed', status, ms, message: `answered HTTP ${status} with something that is not JSON` };
  // The API wraps everything in { ok }; a file on this site (agents.json, openapi.json) does not.
  if (!site && body.ok !== true) {
    const code = typeof body.error?.code === 'string' ? body.error.code : 'error';
    return { state: 'failed', status, ms, code, message: `answered ${code} (HTTP ${status})` };
  }
  if (status !== 200) return { state: 'failed', status, ms, message: `answered HTTP ${status}` };
  return { state: 'ok', status, ms, body };
}

const VERSION = /^\d+\.\d+\.\d+$/;

/** What two answers (health, and the edge's GET /) say about the deployment. */
export function summarise(health, edge) {
  const h = health?.state === 'ok' && health.body.service === 'ruche' ? health.body : null;
  const listed = h && Array.isArray(h.features) ? h.features.filter((f) => typeof f === 'string') : [];
  const features = FEATURES.filter((f) => listed.includes(f));
  const e = edge?.state === 'ok' && edge.body.service === 'ruche-edge' ? edge.body : null;
  if (e && externalUrl(e.mcp)) features.push(REMOTE_MCP);
  return {
    version: h && typeof h.version === 'string' && VERSION.test(h.version) ? h.version : null,
    protocol: h && typeof h.protocol === 'string' ? h.protocol.slice(0, 24) : null,
    features,
    reachable: Boolean(h),
  };
}

/** Put the answer where every module can read it, label the page, and say it happened. */
export function publish(detail) {
  const root = document.documentElement;
  root.dataset.rucheFeatures = detail.features.join(' ');
  if (detail.version) root.dataset.rucheVersion = detail.version;
  else delete root.dataset.rucheVersion;
  root.dataset.rucheReachable = String(detail.reachable);
  applyBadges();
  document.dispatchEvent(new CustomEvent('ruche:features', { detail }));
  return detail;
}

/** The published answer, or { known: false } while nobody has asked yet. */
export function current() {
  const d = document.documentElement.dataset;
  if (d.rucheFeatures === undefined) return { known: false, reachable: false, version: null, features: new Set() };
  return {
    known: true,
    reachable: d.rucheReachable !== 'false',
    version: d.rucheVersion || null,
    features: new Set(d.rucheFeatures.split(' ').filter(Boolean)),
  };
}

function paint(badge, live, reachable) {
  badge.className = `feature-badge feature-badge--${live ? 'live' : 'next'}`;
  badge.textContent = live ? 'Live' : 'Next release';
  // An unreachable API proves nothing either way, so the label stays the careful one and says why.
  if (!live && !reachable) badge.setAttribute('title', 'The deployment could not be asked from this browser, so this is the careful label.');
  else badge.removeAttribute('title');
  return badge;
}

/** Every element marked data-feature gets one badge as its last child, kept current on re-runs. */
export function applyBadges(root = document) {
  const now = current();
  if (!now.known) return;
  for (const node of root.querySelectorAll('[data-feature]')) {
    let badge = [...node.children].find((c) => c.classList.contains('feature-badge'));
    if (!badge) {
      badge = el('span', {});
      node.append(' ', badge);
    }
    paint(badge, now.features.has(node.dataset.feature), now.reachable);
  }
}

/** Ask the deployment once, publish what it said, and hand back both raw answers. */
export async function readDeployment() {
  const [health, edge] = await Promise.all([ask(`${API}/v1/health`), ask(`${API}/`)]);
  return { health, edge, detail: publish(summarise(health, edge)) };
}

/**
 * Keep the place the address names under the header while a page is still writing itself.
 *
 * A browser scrolls to #id once, when the page loads. These pages go on writing after that: the
 * protocol page draws most of its sections, so a link to #routes found nothing to scroll to, and
 * an answer that arrives later changes the height of what is above the place. Until the page
 * says it is done, or the reader touches it, every change of the body's height brings the place
 * back to the top (the landing page does the same in js/site/main.js).
 *
 * Returns { land, release }. land() scrolls to the place now, for the moment a page has just
 * drawn it; release() does that one last time and lets go. With no fragment in the address both
 * do nothing.
 */
export function holdAnchor() {
  let id = '';
  // A fragment that is not valid percent-encoding names nothing.
  try { id = decodeURIComponent((globalThis.location?.hash || '').slice(1)); } catch { id = ''; }
  const place = () => (id ? document.getElementById(id) : null);
  // A place that is in the HTML was scrolled to and focused by the browser itself. One a page
  // draws later was not, so the first landing on it gives it the keyboard as well.
  let late = Boolean(id) && !place();
  let holding = Boolean(id);
  let observer = null;
  const inputs = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
  const quit = () => {
    holding = false;
    observer?.disconnect();
    for (const type of inputs) document.removeEventListener(type, quit);
  };
  const land = () => {
    const target = holding ? place() : null;
    if (!target) return;
    try { target.scrollIntoView({ block: 'start', behavior: 'instant' }); } catch { target.scrollIntoView(); }
    if (late) {
      late = false;
      target.focus({ preventScroll: true });
    }
  };
  if (holding) {
    for (const type of inputs) document.addEventListener(type, quit, { passive: true });
    if ('ResizeObserver' in globalThis) {
      observer = new ResizeObserver(land);
      observer.observe(document.body);
    }
  }
  return { land, release() { land(); quit(); } };
}

/** -1, 0 or 1 for two x.y.z versions; null when either is not one. */
export function compareVersions(a, b) {
  if (!VERSION.test(String(a)) || !VERSION.test(String(b))) return null;
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/** Left and right move between the buttons of a group, as a toolbar should. */
export function arrowKeys(group, selector) {
  group.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const items = [...group.querySelectorAll(selector)];
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    items[(i + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length].focus();
    e.preventDefault();
  });
}

/** "12 s", "5 min 40 s", "2 h 3 min". */
export function seconds(n) {
  const s = Math.max(0, Math.round(Number(n) || 0));
  if (s < 60) return `${s} s`;
  if (s < 3600) return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
  const m = Math.round((s % 3600) / 60);
  return m ? `${Math.floor(s / 3600)} h ${m} min` : `${Math.floor(s / 3600)} h`;
}
