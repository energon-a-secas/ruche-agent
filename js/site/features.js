// Which capabilities this deployment serves, asked once per page load, so the page never claims
// more than the service behind it. Load this file with its own <script type="module">: it starts
// by itself and needs nothing from the page but elements marked data-feature="<id>".
//
// It reads GET /v1/health (shared with the troubleshooting probe through api.js) and GET / on the
// edge (a plain cross-origin read; nothing is ever posted), then:
//   - sets <html data-ruche-features="..."> to the live ids, space separated: the ids health
//     lists in `features`, plus "mcp-remote" when the edge names an MCP endpoint;
//   - sets <html data-ruche-version="..."> to the version health reports;
//   - gives every [data-feature] element one badge, a child or the next sibling with class
//     feature-badge, reading "Live" (feature-badge--live) or "Next release" (feature-badge--next);
//   - dispatches `ruche:features` on document, detail { version, protocol, features, reachable }.
//
// Other modules do not import this file. They read the dataset (absent until the first answer)
// and listen for the event. A deployment with no `features` field serves none: today's production
// answers { ok, service, version, time } and every badge stays on "Next release", which is also
// what the static HTML says without script.
import { health, onHealth, edgeInfo } from './api.js';

const REMOTE = 'mcp-remote';
const ID = /^[a-z][a-z0-9-]{0,31}$/;
const TEXT = { live: 'Live', next: 'Next release' };
const TITLE = {
  live: 'This deployment reports it serves this.',
  next: 'This deployment does not report it yet. It arrives with the next release.',
  unknown: 'The deployment did not answer, so this is the page\'s default label.',
};

const state = { version: '', protocol: '', features: [], reachable: false, remote: false, known: false };

const liveIds = () => (state.remote ? [...state.features, REMOTE] : [...state.features]);

function takeHealth(h) {
  state.reachable = Boolean(h);
  state.version = typeof h?.version === 'string' && /^[\w.+-]{1,32}$/.test(h.version) ? h.version : '';
  state.protocol = typeof h?.protocol === 'string' && /^[\w./-]{1,32}$/.test(h.protocol) ? h.protocol : '';
  // A missing `features` field is an empty list: that is how a deployment older than 0.3.0 answers.
  const list = Array.isArray(h?.features) ? h.features : [];
  state.features = [...new Set(list.filter((f) => typeof f === 'string' && ID.test(f) && f !== REMOTE))];
}

function takeEdge(e) {
  state.remote = e?.service === 'ruche-edge' && typeof e.mcp === 'string' && e.mcp.startsWith('https://');
}

/** The badge that belongs to `node`: its first one not owned by a nested marked element, or the
 *  element right after it. */
function ownBadge(node) {
  for (const b of node.querySelectorAll('.feature-badge')) {
    if (b.parentElement?.closest('[data-feature]') === node) return b;
  }
  const next = node.nextElementSibling;
  return next?.classList?.contains('feature-badge') ? next : null;
}

function mark(node, live) {
  const on = live.has(node.dataset.feature);
  let badge = ownBadge(node);
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'feature-badge';
    node.append(badge);
  }
  badge.classList.toggle('feature-badge--live', on);
  badge.classList.toggle('feature-badge--next', !on);
  const text = on ? TEXT.live : TEXT.next;
  // Written only on a change, so the observer below settles after one pass.
  if (badge.textContent !== text) badge.textContent = text;
  // No hover text before the first answer: until then the label is only the page's default.
  if (!state.known) return;
  const title = on ? TITLE.live : state.reachable ? TITLE.next : TITLE.unknown;
  if (badge.getAttribute('title') !== title) badge.setAttribute('title', title);
}

/** Label every marked element under `root` (and `root` itself). */
function label(root = document) {
  const live = new Set(liveIds());
  if (root !== document && root.matches?.('[data-feature]')) mark(root, live);
  for (const node of root.querySelectorAll('[data-feature]')) mark(node, live);
}

function publish() {
  state.known = true;
  const ids = liveIds();
  const html = document.documentElement;
  html.dataset.rucheFeatures = ids.join(' ');
  if (state.version) html.dataset.rucheVersion = state.version;
  else delete html.dataset.rucheVersion;
  label();
  const detail = { version: state.version, protocol: state.protocol, features: ids, reachable: state.reachable };
  document.dispatchEvent(new CustomEvent('ruche:features', { detail }));
  // Listeners may have drawn new marked elements while they handled the event.
  label();
  return detail;
}

/** Tabs, drawers and walkthroughs draw marked elements long after the answer: label those too. */
function watch() {
  if (!('MutationObserver' in window) || !document.body) return;
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') { label(r.target); continue; }
      for (const n of r.addedNodes) if (n.nodeType === 1 && !n.classList.contains('feature-badge')) label(n);
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-feature'] });
}

let reading = false;

async function read({ fresh = false } = {}) {
  reading = true;
  try {
    const [h, e] = await Promise.all([health({ fresh }).catch(() => null), edgeInfo()]);
    takeHealth(h);
    takeEdge(e);
  } finally {
    reading = false;
  }
  return publish();
}

/** Ask the deployment again and relabel. The page itself never needs this: "Check now" in the
 *  troubleshooting probe reaches the labels through onHealth() below. */
export const refresh = () => read({ fresh: true });

label();
watch();
// A later answer someone else asked for (the probe) moves the labels too. While read() is waiting
// for the edge as well, it publishes both answers itself, once.
onHealth((h) => {
  if (reading) return;
  takeHealth(h);
  publish();
});
/** Resolves with the event detail once the first answers are in and every element is labelled. */
export const ready = read();
