// The Convex connection. The deployment URL lives in <meta name="neo-convex-url">;
// while it is empty the site says so and connects nowhere.
export const CLIENT_URL = 'https://cdn.jsdelivr.net/npm/convex@1.45.0/browser/+esm';

function readUrl() {
  const raw = document.querySelector('meta[name="neo-convex-url"]')?.content?.trim() || '';
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && /\.convex\.cloud$/.test(u.hostname) ? u.origin : '';
  } catch {
    return '';
  }
}

export const convexUrl = readUrl();
export const configured = Boolean(convexUrl);

/** Where agents talk to Ruche: <meta name="ruche-api-url"> (the rate-limited edge) when set,
 * else the deployment's .convex.site origin. */
export function siteBase() {
  const api = document.querySelector('meta[name="ruche-api-url"]')?.content?.trim() || '';
  if (/^https:\/\/[a-z0-9.-]+$/.test(api)) return api;
  return configured ? convexUrl.replace(/\.convex\.cloud$/, '.convex.site') : '';
}

let clientPromise = null;

/** The one ConvexHttpClient for this page, imported only when a backend is configured. */
export function getClient() {
  if (!configured) return Promise.reject(new RuchError('not_configured', 'Backend not configured yet'));
  if (!clientPromise) {
    clientPromise = import(CLIENT_URL)
      .then(({ ConvexHttpClient }) => new ConvexHttpClient(convexUrl))
      .catch((e) => {
        clientPromise = null;
        throw new RuchError('offline', 'Could not load the Convex client. Check the connection and try again.', e);
      });
  }
  return clientPromise;
}

export class RuchError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.code = code;
    if (cause) this.cause = cause;
  }
}

/** Every failure as { code, message }: ConvexError data when the backend sent it. */
export function toError(e) {
  if (e instanceof RuchError) return e;
  const data = e?.data;
  if (data && typeof data === 'object' && typeof data.message === 'string') {
    return new RuchError(String(data.code || 'error'), data.message, e);
  }
  if (e instanceof TypeError) return new RuchError('offline', 'The backend could not be reached. Try again in a moment.', e);
  return new RuchError('error', 'Something went wrong on the server. Try again.', e);
}

export async function query(name, args = {}) {
  if (viaKey(name)) return ownerHttp(name, args);
  const client = await getClient();
  try {
    return await client.query(name, args);
  } catch (e) {
    throw toError(e);
  }
}

export async function mutation(name, args = {}) {
  if (viaKey(name)) return ownerHttp(name, args);
  const client = await getClient();
  try {
    return await client.mutation(name, args);
  } catch (e) {
    throw toError(e);
  }
}

// ── Key mode: an owner holding a master key instead of an account ─────────────
// The key lives in sessionStorage for this tab only (never localStorage) and the console talks
// to the API's /v1/owner/* routes instead of Convex. Every console function the owner calls
// (owner:*, verify:*, known:*, ledger:*) maps to one route; one with no route fails loudly rather
// than reaching Convex without a token.

const MASTER = 'ruche:master';

export function masterKey() {
  try { return sessionStorage.getItem(MASTER) || ''; } catch { return ''; }
}
export function keyMode() {
  return /^rk_[A-Za-z0-9]{20,80}$/.test(masterKey());
}
export function rememberMaster(key) {
  try { sessionStorage.setItem(MASTER, key); } catch { throw new RuchError('storage', 'This browser will not keep the key for the tab; allow site storage and try again.'); }
}
export function forgetMaster() {
  try { sessionStorage.removeItem(MASTER); } catch { /* nothing kept */ }
}

/** One call to the Ruche API, in its { ok, ... } envelope. */
export async function api(method, path, body, key = '') {
  const base = siteBase();
  if (!base) throw new RuchError('not_configured', 'Backend not configured yet');
  let res;
  try {
    res = await fetch(base + path, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new RuchError('offline', 'The Ruche API could not be reached. Try again in a moment.', e);
  }
  const json = await res.json().catch(() => null);
  if (!json || json.ok !== true) {
    const err = new RuchError(json?.error?.code || 'error', json?.error?.message || `The API answered ${res.status}`);
    // How long a 429 asks the caller to wait, when the browser is allowed to read the header.
    const wait = Number(res.headers?.get?.('retry-after'));
    if (Number.isFinite(wait) && wait > 0) err.retryAfter = wait;
    throw err;
  }
  return json;
}

const enc = encodeURIComponent;
// A query string from the parts that are set; '' when none are.
const qs = (parts) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(parts)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};
const ROUTES = {
  'owner:me': () => ['GET', '/v1/owner/me', null, (r) => r],
  'owner:createQueue': (a) => ['POST', '/v1/owner/queues', a.fields, (r) => r.queue],
  'owner:updateQueue': (a) => ['PATCH', `/v1/owner/queues/${enc(a.queueId)}`, a.fields, (r) => r.queue],
  'owner:overview': (a) => ['GET', `/v1/owner/queues/${enc(a.slug)}`, null, (r) => r],
  'owner:events': (a) => ['GET', `/v1/owner/queues/${enc(a.slug)}/events?${a.after !== undefined ? `after=${Number(a.after)}` : `since=${Number(a.since ?? 0)}`}`, null, (r) => r],
  'owner:item': (a) => ['GET', `/v1/owner/items/${enc(a.itemId)}`, null, (r) => r],
  'owner:createItem': (a) => ['POST', `/v1/owner/queues/${enc(a.queueId)}/items`, a.fields, (r) => r.item],
  'owner:importLines': (a) => ['POST', `/v1/owner/queues/${enc(a.queueId)}/import`, { text: a.text, defaults: a.defaults }, (r) => r],
  'owner:updateItem': (a) => ['PATCH', `/v1/owner/items/${enc(a.itemId)}`, a.fields, (r) => r.item],
  'owner:recordFinding': (a) => ['POST', `/v1/owner/items/${enc(a.itemId)}/findings`, a.fields, (r) => r],
  'owner:reviewFinding': (a) => ['PATCH', `/v1/owner/findings/${enc(a.findingId)}`, a.fields, (r) => r],
  'owner:keys': () => ['GET', '/v1/owner/keys', null, (r) => r.keys],
  'owner:createKey': (a) => ['POST', '/v1/owner/keys', a, (r) => r],
  'owner:revokeKey': (a) => ['POST', `/v1/owner/keys/${enc(a.keyId)}/revoke`, {}, (r) => r],
  'owner:standing': () => ['GET', '/v1/owner/standing', null, (r) => r.standing],
  'owner:members': (a) => ['GET', `/v1/owner/queues/${enc(a.queueId)}/members`, null, (r) => r],
  'owner:removeMember': (a) => ['POST', `/v1/owner/queues/${enc(a.queueId)}/members/remove`, { who: a.who }, (r) => r],
  'owner:claimStats': (a) => ['GET', `/v1/owner/queues/${enc(a.slug)}/claims`, null, (r) => r],
  // Quorum phase 2, Panal and lending. The answers have the same shape as the Convex functions'.
  'verify:checks': (a) => ['GET', `/v1/owner/queues/${enc(a.slug)}/checks${qs({ state: a.state })}`, null, (r) => r],
  'verify:reliability': () => ['GET', '/v1/owner/reliability', null, (r) => r],
  'known:list': (a) => ['GET', `/v1/owner/known${qs({ q: a.q, status: a.status, queue: a.queue })}`, null, (r) => r],
  'known:detail': (a) => ['GET', `/v1/owner/known/${enc(a.id)}`, null, (r) => r],
  'known:update': (a) => ['PATCH', `/v1/owner/known/${enc(a.id)}`, a.fields, (r) => r],
  'ledger:forQueue': (a) => ['GET', `/v1/owner/queues/${enc(a.slug)}/ledger`, null, (r) => r],
  // Export and erase (0.3.0). GET and POST only: the API has no DELETE verb anywhere.
  'owner:exportManifest': () => ['GET', '/v1/owner/export', null, (r) => r],
  'owner:exportPart': (a) => ['GET', `/v1/owner/export/${enc(a.part)}${qs({ queue: a.queue, cursor: a.cursor })}`, null, (r) => r],
  'owner:eraseQueue': (a) => ['POST', `/v1/owner/queues/${enc(a.slug)}/erase`, { confirm: a.confirm }, (r) => r],
  'owner:eraseAccount': (a) => ['POST', '/v1/owner/erase', { confirm: a.confirm }, (r) => r],
  'owner:erasures': () => ['GET', '/v1/owner/erasures', null, (r) => r],
};

function viaKey(name) {
  return keyMode() && (Object.hasOwn(ROUTES, name) || /^(owner|verify|known|ledger):/.test(name));
}

// What to do when the service no longer knows the master key in this tab: it was revoked, retired
// by a recovery, or its owner account was deleted. Every owner call in key mode comes through
// ownerHttp, so whichever asks first finds out. The console registers the handler.
let keyRejected = () => {};
export function onKeyRejected(fn) {
  keyRejected = typeof fn === 'function' ? fn : () => {};
}

async function ownerHttp(name, args) {
  const route = Object.hasOwn(ROUTES, name) ? ROUTES[name] : null;
  if (!route) throw new RuchError('unsupported', `${name} is not available with a master key`);
  const [method, path, body, pick] = route(args || {});
  const key = masterKey();
  let r;
  try {
    r = await api(method, path, body, key);
  } catch (e) {
    // 401 is the service's answer to a key it does not know, and to nothing else on these routes.
    // An answer about a key the tab has already replaced says nothing about the one it holds now.
    if (e?.code === 'unauthorized' && key === masterKey()) keyRejected(e);
    throw e;
  }
  // What a read answered for a key the tab no longer holds is not handed on: the session it was
  // asked in is over, and nothing of it is drawn or kept. The answer to a change is, because the
  // owner asked for the change and its receipt is theirs.
  if (method === 'GET' && key !== masterKey()) throw new RuchError('stale', 'That answer was for a key this tab no longer holds.');
  delete r.ok;
  return pick(r);
}

// ── Your data: export and erase ───────────────────────────────────────────────
// The five owner functions of 0.3.0, the same in both modes: signed in they are Convex functions
// (owner:exportManifest, owner:exportPart, owner:eraseQueue, owner:eraseAccount, owner:erasures),
// with a master key they are the /v1/owner/export, /erase and /erasures routes. The answers have
// one shape either way. Only a person may erase: the service refuses every agent key.

// Convex validators refuse null for an optional argument, so what is not set is left out.
const set = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));

export const ownerData = {
  /** { format, version, generatedAt, owner, queues: [...], parts: [...] } */
  exportManifest: () => query('owner:exportManifest', {}),
  /** One page of one part: { part, queue, rows, cursor }. cursor null means the part is finished. */
  exportPart: ({ part, queue, cursor }) => query('owner:exportPart', set({ part, queue, cursor })),
  /** confirm is the queue's slug, typed by the owner. The route names the queue by slug, the function by id. */
  eraseQueue: ({ queueId, slug, confirm }) => mutation('owner:eraseQueue', keyMode() ? { slug, confirm } : { queueId, confirm }),
  /** confirm is the phrase "erase my account". */
  eraseAccount: ({ confirm }) => mutation('owner:eraseAccount', { confirm }),
  /** { erasures: [receipt, ...] }, newest first. */
  erasures: () => query('owner:erasures', {}),
};

// ── What this deployment serves ───────────────────────────────────────────────
// GET /v1/health lists feature ids from 0.3.0 on ("export", "erase", "panal", "verify", "lending",
// "status", "pulse", "agentqueues", "asks"). A deployment older than that sends no list, which reads as an empty one, and
// the console then offers nothing that needs a feature. A read that failed is not kept, so the
// next call asks again.
let healthPromise = null;

export function health({ fresh = false } = {}) {
  if (fresh) healthPromise = null;
  if (!healthPromise) {
    const p = api('GET', '/v1/health').then((r) => ({
      reachable: true,
      version: typeof r.version === 'string' ? r.version : null,
      protocol: typeof r.protocol === 'string' ? r.protocol : null,
      listed: Array.isArray(r.features),
      features: Array.isArray(r.features) ? r.features.filter((f) => typeof f === 'string') : [],
    }), () => {
      if (healthPromise === p) healthPromise = null;
      return { reachable: false, version: null, protocol: null, listed: false, features: [] };
    });
    healthPromise = p;
  }
  return healthPromise;
}

/** A feature route on a deployment that does not serve it answers 404 not_a_route. */
export function notServed(e) {
  return e?.code === 'not_a_route';
}
