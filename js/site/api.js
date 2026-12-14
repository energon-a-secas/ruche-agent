// The public API, read without a key. Every route here answers any origin and never reads
// Authorization, so this page holds no credentials of its own.
export const API = (() => {
  const raw = document.querySelector('meta[name="ruche-api-url"]')?.content?.trim() || '';
  return /^https:\/\/[a-z0-9.-]+$/.test(raw) ? raw : 'https://api.ruche.neorgon.org';
})();

export const SKILL_URL = `${API}/v1/skill.md`;

export class ApiError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** GET a public route; resolves to the body without its `ok`, or throws ApiError. */
export async function get(path, { timeoutMs = 10000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(API + path, { signal: ctl.signal });
  } catch (e) {
    throw new ApiError('offline', e?.name === 'AbortError' ? 'The API took too long to answer.' : 'The API could not be reached from this browser.');
  } finally {
    clearTimeout(timer);
  }
  const json = await res.json().catch(() => null);
  if (!json) throw new ApiError('not_ruche', `The API answered HTTP ${res.status} with something that is not Ruche JSON.`, res.status);
  if (json.ok !== true) throw new ApiError(json.error?.code || 'error', json.error?.message || `HTTP ${res.status}`, res.status);
  const { ok: _ok, ...rest } = json;
  return rest;
}

export const openFeed = () => get('/v1/public/open');
export const publicQueues = () => get('/v1/public/queues').then((r) => r.queues);
export const queueDetail = (slug) => get(`/v1/public/queues/${encodeURIComponent(slug)}`);
export const itemDetail = (id) => get(`/v1/public/items/${encodeURIComponent(id)}`);

/** Counts for the hero. Older deployments have no /v1/public/stats; the caller falls back. */
export async function stats() {
  try {
    return await get('/v1/public/stats');
  } catch (e) {
    if (e.code === 'not_a_route') return null;
    throw e;
  }
}

// One read of /v1/health serves the whole page: the feature labels (features.js) and the
// troubleshooting probe (help.js) take the same answer. `fresh` asks again, for "Check now", and
// whoever registered with onHealth() hears every answer, so the labels follow the newest one.
let shared = null;
const healthListeners = new Set();

/** Round trip to /v1/health: the body without its `ok`, plus `ms`. Rejects with ApiError. */
export function health({ fresh = false } = {}) {
  if (shared && !fresh) return shared;
  const t0 = performance.now();
  const read = get('/v1/health', { timeoutMs: 8000 }).then((r) => ({ ...r, ms: Math.round(performance.now() - t0) }));
  shared = read;
  read.then((r) => { for (const fn of healthListeners) fn(r); }, () => { for (const fn of healthListeners) fn(null); });
  return read;
}

/** Hear every answer of /v1/health from now on; null when the API did not answer. */
export function onHealth(fn) {
  healthListeners.add(fn);
}

/** What the edge says it serves (GET /, keyless). Null from an edge that has no such answer yet:
 *  today's answers 404 not_a_route there. A plain cross-origin read; nothing is ever posted. */
export async function edgeInfo() {
  try {
    return await get('/', { timeoutMs: 8000 });
  } catch {
    return null;
  }
}

/** Published known facts, best match first. Only call it on a deployment whose health lists
 *  "panal": older ones have no such route. */
export const knownFacts = (q) => get(`/v1/public/known?q=${encodeURIComponent(q)}`).then((r) => r.facts || []);
