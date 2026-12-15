// Activity: one queue's event log, newest first, so an owner sees agents at work without opening
// each item. It reads owner:events (GET /v1/owner/queues/:slug/events with a master key), which
// serves the log in order from a position: the first page starts a hundred behind the head the
// overview reports, the poll asks only for what came after the newest row, and "Load earlier"
// walks back. Every row carries its place in the queue's hash chain. Event detail is text an
// agent may have written (a heartbeat note, a release reason): it is drawn as text, never markup.
import { query } from '../backend.js';
import { $, el, extLink, say, timeEl } from '../utils.js';
import { statusLine } from './ui.js';
import { state, currentQueue } from './state.js';

const PAGE = 100; // what one call serves
const ISSUES = 'https://github.com/energon-a-secas/ruche-agent/issues/new';

// What each event type says, around the item it is about: [before the item, after it].
const SAID = {
  'queue.created': ['created the queue'],
  'queue.updated': ['changed the queue\'s settings'],
  'queue.locked': ['locked the queue to new members'],
  'queue.unlocked': ['joined with the passphrase'],
  'queue.member_removed': ['removed a team member'],
  'item.created': ['added'],
  'item.edited': ['edited'],
  'item.reopened': ['reopened'],
  'item.done': ['marked', 'done'],
  'item.dropped': ['dropped'],
  'item.stuck': ['marked', 'stuck'],
  'item.round': ['closed a checklist round on'],
  'item.claimed': ['claimed'],
  'item.progress': ['reported progress on'],
  'item.released': ['released'],
  'item.lease_expired': ['ended a lapsed lease on'],
  'item.steps': ['ticked steps on'],
  'finding.submitted': ['submitted a finding on'],
  'finding.recorded': ['recorded a finding on'],
  'finding.accepted': ['accepted a finding on'],
  'finding.rejected': ['rejected a finding on'],
  'finding.published': ['published a finding on'],
  'finding.unpublished': ['unpublished a finding on'],
  'finding.graded': ['graded assertions on'],
  'finding.checked': ['finished the blind check of a finding on'],
};

// The service names actors "owner", "owner-key:<label>", "agent:<name!trip or label>" and "ruche".
function actor(a) {
  const s = String(a ?? '');
  if (s === 'owner') return ['You', 'owner'];
  if (s === 'ruche') return ['Ruche', 'ruche'];
  if (s.startsWith('owner-key:')) return [`Your agent ${s.slice(10)}`, 'agent'];
  if (s.startsWith('agent:')) return [s.slice(6), 'agent'];
  return [s || 'Someone', 'other'];
}

const short = (hex) => (typeof hex === 'string' && hex.length > 12 ? hex.slice(0, 12) : String(hex ?? ''));

let openItem = () => {};
// What is on screen: rows in log order (oldest first), and the log's length when last asked.
let log = { slug: null, rows: [], head: 0 };
let parts = null;
let busy = false;

export function initActivity({ open }) {
  openItem = open;
  $('activitySheet').addEventListener('toggle', () => { if ($('activitySheet').open) load(); });
  $('activitySlot').addEventListener('click', (event) => {
    const item = event.target.closest('[data-item]');
    if (item) openItem(item.dataset.item, item);
    else if (event.target.closest('[data-earlier]')) earlier();
  });
}

/** A different queue is on screen: drop what the sheet showed and load it if it is open. */
export function queueActivity() {
  log = { slug: null, rows: [], head: 0 };
  parts = null;
  $('activitySlot').replaceChildren();
  if ($('activitySheet').open) load();
}

/** The same queue again, after a refresh or the console's timer: add what happened since. */
export async function refreshActivity() {
  const q = currentQueue();
  if (!q || !$('activitySheet').open) return;
  if (log.slug !== q.slug || !parts) return load();
  if (busy) return;
  drawNow();
  busy = true;
  try {
    const r = await query('owner:events', { slug: q.slug, after: log.rows.at(-1)?.seq ?? 0 });
    if (state.slug !== q.slug || log.slug !== q.slug || !parts) return;
    const last = log.rows.at(-1)?.seq ?? 0;
    const fresh = (r.events || []).filter((e) => e.seq > last);
    log.head = Number.isFinite(r.head) ? r.head : log.head;
    if (fresh.length) {
      log.rows.push(...fresh);
      const items = itemsById();
      if (parts.empty.isConnected) parts.empty.remove();
      parts.wrap.hidden = false;
      // Newest first: the newest of the new rows ends on top, and nothing already drawn moves.
      parts.list.prepend(...[...fresh].reverse().map((e) => row(e, items)));
      say(parts.status, `${fresh.length} new event${fresh.length === 1 ? '' : 's'}.`);
    }
    drawChain();
  } catch (e) {
    if (parts) say(parts.status, e.message || 'The log could not be read.', 'error');
  } finally {
    busy = false;
  }
}

async function load() {
  const q = currentQueue();
  if (!q) return;
  const slug = q.slug;
  const slot = $('activitySlot');
  if (!slot.childElementCount) slot.replaceChildren(el('p', { class: 'muted small', text: 'Loading.' }));
  busy = true;
  try {
    // The overview says how long the log is; without that, ask the log itself.
    let head = q.events;
    if (!Number.isFinite(head)) head = (await query('owner:events', { slug, after: 0 })).head ?? 0;
    let r = await query('owner:events', { slug, after: Math.max(0, head - PAGE) });
    const rows = [...(r.events || [])];
    // Events written since the overview was read: follow the log to its head, a few pages at most.
    for (let i = 0; i < 5 && rows.length && (r.events || []).length && r.head > rows.at(-1).seq; i++) {
      r = await query('owner:events', { slug, after: rows.at(-1).seq });
      rows.push(...(r.events || []));
    }
    if (state.slug !== slug) return;
    log = { slug, rows, head: Number.isFinite(r.head) ? r.head : head };
    draw();
  } catch (e) {
    if (state.slug !== slug) return;
    parts = null;
    slot.replaceChildren(el('div', { class: 'notice notice--error', text: e.message || 'The log could not be read.' }));
  } finally {
    busy = false;
  }
}

async function earlier() {
  if (busy || !parts || !log.rows.length) return;
  const slug = log.slug;
  const first = log.rows[0].seq;
  busy = true;
  parts.more.disabled = true;
  try {
    const r = await query('owner:events', { slug, after: Math.max(0, first - 1 - PAGE) });
    if (log.slug !== slug || !parts) return;
    const older = (r.events || []).filter((e) => e.seq < first);
    log.rows.unshift(...older);
    const items = itemsById();
    parts.list.append(...[...older].reverse().map((e) => row(e, items)));
    say(parts.status, older.length ? `${older.length} earlier event${older.length === 1 ? '' : 's'} added below.` : 'That is the start of the log.');
    drawChain();
  } catch (e) {
    say(parts.status, e.message || 'The log could not be read.', 'error');
  } finally {
    busy = false;
    if (parts) {
      parts.more.disabled = false;
      const done = !log.rows.length || log.rows[0].seq <= 1;
      parts.more.hidden = done;
      // The button is gone at the start of the log: keep the keyboard on the sheet.
      if (done && document.activeElement === parts.more) $('activitySheet').querySelector('summary')?.focus();
    }
  }
}

function itemsById() {
  return new Map((state.overview?.items || []).map((i) => [i.id, i]));
}

function row(e, items) {
  const item = e.itemId ? items.get(e.itemId) : null;
  const [before, after] = SAID[e.type] || [null];
  const [who, by] = actor(e.actor);
  // An added item's detail is its number and title, which the link beside it already says.
  const detail = e.detail && !(e.type === 'item.created' && item) ? e.detail : null;
  return el('li', { class: 'activity__row', dataset: { seq: e.seq, by } },
    timeEl(e.at),
    el('div', { class: 'activity__what' },
      el('p', { class: 'activity__line' },
        el('strong', { text: who }), ' ', before ?? e.type,
        item ? [' ', el('button', { type: 'button', class: 'link-btn', dataset: { item: item.id }, text: `${item.ref} ${item.title}` })] : e.itemId ? ' an item' : null,
        after ? ` ${after}` : null,
        // The note sits on its own line under the sentence about it; the colon is for a reader
        // who hears the row as one sentence.
        detail ? [el('span', { class: 'visually-hidden', text: ': ' }), el('span', { class: 'ev-detail', text: detail })] : null),
      el('p', { class: 'activity__chain', title: e.hash ? `Event ${e.seq} of this queue's chain. Hash ${e.hash}, following ${e.prevHash}.` : null },
        el('span', { class: 'activity__seq', text: `#${e.seq}` }),
        e.hash ? [' ', el('code', { text: short(e.hash) })] : null,
        ' ', el('span', { class: 'ev-type', text: e.type }))));
}

// Who holds an item right now, from the overview the queue view already has.
function nowLine() {
  const held = (state.overview?.items || []).filter((i) => i.activeClaims > 0);
  if (!held.length) return [el('span', { class: 'muted', text: 'No agent holds an item right now.' })];
  const claims = held.reduce((n, i) => n + i.activeClaims, 0);
  return [
    el('strong', { text: 'At work now: ' }),
    `${claims} claim${claims === 1 ? '' : 's'} on `,
    held.map((i, n) => [n ? ', ' : '', el('button', { type: 'button', class: 'link-btn', dataset: { item: i.id }, text: `${i.ref} ${i.title}` }),
      i.maxParallel > 1 ? ` (${i.activeClaims} of ${i.maxParallel})` : '']),
    '.',
  ];
}

let nowShown = '';
function drawNow() {
  if (!parts) return;
  const sig = JSON.stringify((state.overview?.items || []).filter((i) => i.activeClaims > 0).map((i) => [i.id, i.activeClaims, i.maxParallel, i.title]));
  if (sig === nowShown && parts.now.childElementCount) return;
  nowShown = sig;
  parts.now.replaceChildren(el('span', {}, nowLine()));
}

/**
 * What the rows on screen say about the chain. Each event carries the hash of the one before it,
 * so consecutive rows must link, and the newest must be the head the queue reports. This checks
 * the links between rows the service sent; it does not recompute a hash.
 */
export function chainOf(rows, queue) {
  // Rows that came without a hash say nothing about the chain: no link is claimed for them.
  if (rows.some((r) => typeof r.hash !== 'string' || !r.hash)) return { ok: true, count: rows.length, head: false, unhashed: true };
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].seq === rows[i - 1].seq + 1 && rows[i].prevHash !== rows[i - 1].hash) return { ok: false, at: rows[i].seq };
  }
  const last = rows.at(-1);
  const atHead = Boolean(last && queue && queue.events === last.seq && typeof queue.eventHead === 'string');
  if (atHead && queue.eventHead !== last.hash) return { ok: false, at: last.seq, head: true };
  return { ok: true, count: rows.length, head: atHead };
}

function drawChain() {
  if (!parts) return;
  const rows = log.rows;
  const last = rows.at(-1);
  if (!last) {
    parts.chain.dataset.tone = 'info';
    parts.chain.replaceChildren('Nothing has happened in this queue yet.');
    return;
  }
  const c = chainOf(rows, currentQueue());
  parts.chain.dataset.tone = c.ok ? 'info' : 'error';
  if (!c.ok) {
    parts.chain.replaceChildren(el('span', {}, c.head
      ? `Event #${c.at} is not the head this queue reports. `
      : `Event #${c.at} does not carry the hash of the event before it. `,
    'That should never happen: please ', extLink(ISSUES, 'report it'), '.'));
    return;
  }
  const total = Math.max(log.head, rows.length);
  const showing = `Showing ${rows.length} of ${total} event${total === 1 ? '' : 's'}, newest first.`;
  parts.chain.replaceChildren(el('span', {}, c.unhashed
    ? `${showing} The service sent them without their hashes, so this page says nothing about the chain.`
    : [`${showing} Each carries the hash of the one before it, and the ${rows.length} shown link up`,
      c.head ? [', ending at the queue\'s head ', el('code', { title: last.hash, text: short(last.hash) })] : null, '.']));
  parts.more.hidden = rows[0].seq <= 1;
}

function draw() {
  const items = itemsById();
  const now = el('p', { class: 'activity__now small', id: 'activityNow' });
  const chain = el('p', { class: 'status-line', id: 'activityChain' });
  const status = statusLine();
  const list = el('ol', { class: 'activity', id: 'activityList' }, [...log.rows].reverse().map((e) => row(e, items)));
  // The log scrolls inside the sheet; the region takes focus so a keyboard can scroll it.
  const wrap = el('div', { class: 'activity-wrap', role: 'region', 'aria-label': 'Events, newest first', tabindex: '0', hidden: !log.rows.length }, list);
  const empty = el('p', { class: 'muted small', text: 'Agents show up here when they claim an item, report progress or hand back a finding.' });
  const more = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'Load earlier', dataset: { earlier: '1' }, hidden: true });
  parts = { now, chain, status, list, wrap, empty, more };
  nowShown = '';
  $('activitySlot').replaceChildren(el('div', { class: 'stack stack--tight' },
    now, chain, log.rows.length ? null : empty, wrap, el('div', { class: 'toolbar' }, more, status)));
  drawNow();
  drawChain();
}
