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
  view: 'queue',     // queue | keys | standing | known | reliability
  itemId: null,      // open item panel
  item: null,        // owner:item
  newKey: null,      // a key just minted, shown once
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
