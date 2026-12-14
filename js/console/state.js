// Runtime state for the console. Nothing here is persisted except the last
// selected queue, a per-viewer convenience.
import { safeGet, safeSet } from '../neorgon-persist.js';

const LAST_QUEUE = 'ruche-site:last-queue';

export const state = {
  signedIn: false,
  label: '',
  me: null,          // owner:me
  slug: null,        // selected queue slug
  overview: null,    // owner:overview
  filter: null,      // status filter on the item table
  view: 'queue',     // queue | keys | standing | known | reliability | data
  itemId: null,      // open item panel
  item: null,        // owner:item
  newKey: null,      // a key just minted, shown once
  health: null,      // GET /v1/health as backend.health() reads it: what this deployment serves
  erased: null,      // { what, receipt } of a queue just deleted, shown above the erasures list
  closed: false,     // the owner account was deleted in this tab: the console stays on the receipt
};

export function rememberQueue(slug) {
  safeSet(LAST_QUEUE, slug || '');
}

export function lastQueue() {
  const s = safeGet(LAST_QUEUE, '');
  return typeof s === 'string' && /^[a-z0-9-]{1,48}$/.test(s) ? s : null;
}

export function currentQueue() {
  return state.overview?.queue ?? state.me?.queues?.find((q) => q.slug === state.slug) ?? null;
}

/**
 * Whether the deployment lists a feature in its health check. An unread, unreachable or older
 * health lists none: what is new (export, erase) shows only on a yes.
 */
export function serves(feature) {
  return Boolean(state.health?.features?.includes(feature));
}

/**
 * Whether a part the console already had (known facts, blind verification, lending) should show.
 * It goes out of sight only when the health check answered without the feature; when the check
 * could not be read at all, nothing is hidden, because a missing answer is not a no.
 */
export function offered(feature) {
  const h = state.health;
  return !h?.reachable || h.features.includes(feature);
}
