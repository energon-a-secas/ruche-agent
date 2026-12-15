// Your data: take it out as one open file, and delete it for good.
// Export pages the service's ruche-export/1 parts and puts ONE file together in this browser, in
// the layout `ruche export` writes (cli/ruche.mjs, "The export document" in its help):
// { format, version, generatedAt, owner, scope, client, queues, parts }, where a part that belongs
// to a queue is kept per slug ({ "<slug>": [rows] }) and an account-wide part is one list.
// Deleting is armed twice (the confirmation typed, then a second press) and answers with a receipt
// of hashes, numbers and dates. None of it shows unless the deployment's health check lists the
// feature, so the console never offers what the service it talks to cannot do.
import { health, keyMode, notServed, ownerData, RuchError } from '../backend.js';
import { $, el, say, timeEl, absTime } from '../utils.js';
import { statusLine } from './ui.js';
import { state, offered, serves } from './state.js';
import { ignoreRepeats, twoStep } from './twostep.js';

export const FORMAT = 'ruche-export/1';
// The parts the service pages per queue (?queue=<slug>), and the ones that are account wide.
export const QUEUE_PARTS = ['items', 'findings', 'assertions', 'events', 'claims', 'rounds', 'ledger'];
export const ACCOUNT_PARTS = ['queues', 'keys', 'standing', 'reliability', 'facts'];
export const ACCOUNT_PHRASE = 'erase my account';
// Pages of 200 rows: a part that has not finished after this many is not going to.
const MAX_PAGES = 5000;
// The API's edge takes a fixed number of requests a minute from one address, and a long export can
// outrun it. A page refused as rate_limited is asked for again after a wait, in seconds; when the
// waits run out the export stops and says so.
export const pace = {
  waits: [15, 30, 60, 60, 60],
  sleep: (seconds) => new Promise((resolve) => { setTimeout(resolve, seconds * 1000); }),
};

let hooks = { queueErased: async () => {}, accountErased: () => {} };

export function initData(h = {}) {
  hooks = { ...hooks, ...h };
}

/** Read what the deployment serves into state.health. Never throws: unreachable reads as nothing. */
export async function loadFeatures({ fresh = false } = {}) {
  state.health = await health({ fresh });
  return state.health;
}

/**
 * Parts of the console that need a feature carry data-needs="<feature id>" in console.html. Hide
 * the ones this deployment answered it does not serve, so they do not open on an error.
 */
export function applyFeatures() {
  document.querySelectorAll('[data-needs]').forEach((n) => { n.hidden = !offered(n.dataset.needs); });
}

// ── Export ────────────────────────────────────────────────────────────────────

async function readPage(args, onProgress) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ownerData.exportPart(args);
    } catch (e) {
      if (e?.code !== 'rate_limited' || attempt >= pace.waits.length) throw e;
      const wait = Number.isFinite(e.retryAfter) ? Math.min(e.retryAfter, 120) : pace.waits[attempt];
      onProgress?.({ part: args.part, queue: args.queue, wait });
      await pace.sleep(wait);
    }
  }
}

async function readPart(part, queue, onProgress) {
  const rows = [];
  const seen = new Set();
  let cursor = null;
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw new RuchError('too_large', `The ${part} part did not finish after ${MAX_PAGES} pages; nothing was saved.`);
    const r = await readPage({ part, queue, cursor }, onProgress);
    if (!Array.isArray(r?.rows)) throw new RuchError('bad_export', `The ${part} part came back without rows; nothing was saved.`);
    rows.push(...r.rows);
    onProgress?.({ part, queue, rows: rows.length });
    if (r.cursor === null || r.cursor === undefined || r.cursor === '') return rows;
    // A cursor seen twice would page for ever. A whole file or none: never a silent half.
    if (seen.has(r.cursor)) throw new RuchError('bad_export', `The ${part} part sent the same page twice; nothing was saved.`);
    seen.add(r.cursor);
    cursor = r.cursor;
  }
}

/** The console's own version, from <meta name="ruche-version">; '' when the page has none. */
const consoleVersion = () => document.querySelector('meta[name="ruche-version"]')?.content?.trim() || '';

// A part newer than this page belongs to a queue when the service will not answer it without one
// (400 bad_request), and to the account otherwise: the same question the CLI asks.
async function needsQueue(part, onProgress) {
  try {
    await readPage({ part, queue: null, cursor: null }, onProgress);
    return false;
  } catch (e) {
    if (e?.code !== 'bad_request') throw e;
    return true;
  }
}

/**
 * Everything the service exports, or one queue of it, as the object the file holds: the document
 * `ruche export` writes. Rows go in as the service sent them. A part that belongs to a queue is
 * { "<slug>": [rows] }; an account-wide part is one list. slug: that queue alone (scope "queue":
 * its row of the "queues" part and its own parts, none of the account's).
 */
export async function collectExport({ slug = null, onProgress } = {}) {
  const manifest = await ownerData.exportManifest();
  if (manifest?.format !== FORMAT) {
    throw new RuchError('bad_export', `This page reads ${FORMAT} and the service sent ${manifest?.format ? String(manifest.format) : 'no format'}; nothing was saved.`);
  }
  // A list with no queues or no parts would save a file that looks whole and holds nothing.
  if (!Array.isArray(manifest.queues) || !Array.isArray(manifest.parts)) {
    throw new RuchError('bad_export', 'The export came back without its list of queues or of parts; nothing was saved.');
  }
  if (manifest.queues.some((q) => typeof q?.slug !== 'string' || !q.slug)) {
    throw new RuchError('bad_export', 'The export lists a queue with no address; nothing was saved.');
  }
  const queues = slug ? manifest.queues.filter((q) => q.slug === slug) : manifest.queues;
  if (slug && !queues.length) throw new RuchError('not_found', `The export does not list the queue ${slug}; nothing was saved.`);
  const parts = [];
  for (const part of manifest.parts.map(String)) {
    const perQueue = QUEUE_PARTS.includes(part) || (!ACCOUNT_PARTS.includes(part) && await needsQueue(part, onProgress));
    if (perQueue) {
      const bySlug = [];
      for (const q of queues) bySlug.push([q.slug, await readPart(part, q.slug, onProgress)]);
      parts.push([part, Object.fromEntries(bySlug)]);
    } else if (!slug) {
      parts.push([part, await readPart(part, null, onProgress)]);
    } else if (part === 'queues') {
      parts.push([part, (await readPart(part, null, onProgress)).filter((row) => row?.slug === slug)]);
    }
  }
  const version = consoleVersion();
  // The key order is the file's layout: keep it.
  return {
    format: manifest.format,
    version: manifest.version ?? null,
    generatedAt: manifest.generatedAt ?? null,
    owner: manifest.owner ?? null,
    scope: slug ? 'queue' : 'account',
    client: version ? `ruche-console/${version}` : 'ruche-console',
    queues,
    parts: Object.fromEntries(parts),
  };
}

// Rows in the file: an account-wide part is a list, a part kept per queue a list for each slug.
const rowCount = (file) => Object.values(file.parts)
  .reduce((n, part) => n + (Array.isArray(part) ? part.length : Object.values(part).reduce((m, rows) => m + rows.length, 0)), 0);

function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
  return `${Math.round(bytes / (1024 * 102.4)) / 10} MB`;
}

const day = (ms) => new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString().slice(0, 10);

/** A link that saves `text` as a file. The caller revokes link.href when it drops the link. */
function fileLink(name, text, type, label) {
  const blob = new Blob([text], { type });
  const a = el('a', { class: 'btn btn--primary btn--sm', download: name, text: `${label} (${sizeText(blob.size)})` });
  a.href = URL.createObjectURL(blob);
  return a;
}

// A button that is switched off while it works drops the keyboard's focus to the page. Once it
// is back on, it takes the focus again, unless the owner has put it somewhere else meanwhile.
function regainFocus(button) {
  const at = document.activeElement;
  if (button.isConnected && (!at || at === document.body)) button.focus();
}

function exportControl({ slug = null, action, about }) {
  const status = statusLine();
  const slot = el('div', { class: 'toolbar', hidden: true });
  const go = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: action });
  let link = null;
  // The live region speaks when the part changes and at most once a second in between.
  let told = { key: '', at: 0 };
  const progress = ({ part, queue, rows, wait }) => {
    const of = `${part}${queue ? ` of ${queue}` : ''}`;
    if (wait) {
      told = { key: '', at: 0 };
      return say(status, `The API asked this page to slow down while reading ${of}. Waiting ${wait} seconds, then carrying on from the same place.`);
    }
    const now = Date.now();
    if (of === told.key && now - told.at < 1000) return undefined;
    told = { key: of, at: now };
    return say(status, `Reading ${of}: ${rows} row${rows === 1 ? '' : 's'} so far.`);
  };
  go.addEventListener('click', async () => {
    go.disabled = true;
    if (link) URL.revokeObjectURL(link.href);
    link = null;
    slot.hidden = true;
    slot.replaceChildren();
    say(status, 'Reading the list of what there is.');
    try {
      const file = await collectExport({ slug, onProgress: progress });
      const name = `ruche-export-${slug || 'all'}-${day(file.generatedAt)}.json`;
      link = fileLink(name, `${JSON.stringify(file, null, 2)}\n`, 'application/json', `Save ${name}`);
      slot.replaceChildren(link);
      slot.hidden = false;
      const n = rowCount(file);
      say(status, `Ready: ${n} row${n === 1 ? '' : 's'} from ${file.queues.length} queue${file.queues.length === 1 ? '' : 's'}, put together in this browser. If the download did not start, use the link.`);
      link.click();
      link.focus();
    } catch (e) {
      say(status, notServed(e) ? 'This deployment does not serve export yet.' : e.message || 'The export failed; nothing was saved.', 'error');
    } finally {
      go.disabled = false;
      regainFocus(go);
    }
  });
  return el('div', { class: 'stack stack--tight' }, el('p', { class: 'small', text: about }), el('div', { class: 'toolbar' }, go), slot, status);
}

// ── Delete for good ───────────────────────────────────────────────────────────

/**
 * What a deletion that failed may claim. Only the service's own refusal proves that nothing
 * changed. A request that got no answer ("offline"), or an answer that was not the service's
 * envelope ("error": a gateway's page, a cut connection), may still have gone through.
 */
function refusal(e) {
  if (notServed(e)) return 'This deployment does not serve deletion yet. Nothing was deleted.';
  if (e?.code === 'offline' || e?.code === 'error') {
    return 'No answer came back from the service, so this page cannot tell whether the deletion went through. Reload the page and look before you try again.';
  }
  // The service writes its refusals without a closing full stop ("No such queue").
  const why = String(e?.message || '').trim() || 'The request failed.';
  return `${/[.!?]$/.test(why) ? why : `${why}.`} Nothing was deleted.`;
}

/**
 * A deletion armed twice. The button stays off until `phrase` is typed exactly; the first press
 * arms it and says what the second will do; the second press runs `go`. Typing again, Cancel and
 * Escape all disarm. There is no form around it on purpose: Enter in the field does nothing, so
 * two quick Enters there cannot delete anything.
 */
function armedDelete({ id, title, what, phrase, typeLabel, action, confirm, warning, go, done }) {
  const status = statusLine();
  const input = el('input', { class: 'input', id: `${id}Confirm`, type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-describedby': `${id}What` });
  const fire = el('button', { type: 'button', class: 'btn btn--sm btn--danger-quiet', text: action, disabled: true });
  const cancel = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'Cancel', hidden: true });
  const typed = () => input.value.trim() === phrase;
  const gate = twoStep(fire);
  // True from the second press until the service has answered: nothing may disarm, or say that
  // nothing was deleted, while the request that deletes is on its way.
  let sent = false;
  const disarm = () => {
    gate.disarm();
    fire.className = 'btn btn--sm btn--danger-quiet';
    fire.textContent = action;
    cancel.hidden = true;
  };
  input.addEventListener('input', () => {
    if (sent) return;
    if (gate.armed) {
      disarm();
      say(status, 'Disarmed. Nothing was deleted.');
    }
    fire.disabled = !typed();
  });
  const stop = () => {
    if (sent) return;
    disarm();
    input.value = '';
    fire.disabled = true;
    say(status, 'Cancelled. Nothing was deleted.');
    input.focus();
  };
  cancel.addEventListener('click', stop);
  // Two presses means two decisions. A held key that repeats, the later clicks of a double click
  // and any press that comes straight after the arming one are not the second (twostep.js).
  ignoreRepeats(fire);
  fire.addEventListener('click', async (event) => {
    if (!typed()) return;
    if (!gate.armed) {
      gate.arm();
      fire.className = 'btn btn--sm btn--danger';
      fire.textContent = confirm;
      cancel.hidden = false;
      say(status, warning, 'warn');
      return;
    }
    if (!gate.confirms(event) || sent) return;
    sent = true;
    const controls = [input, fire, cancel];
    controls.forEach((c) => { c.disabled = true; });
    say(status, 'Deleting.');
    let out;
    try {
      out = await go(input.value.trim());
    } catch (e) {
      sent = false;
      controls.forEach((c) => { c.disabled = false; });
      disarm();
      say(status, refusal(e), 'error');
      regainFocus(fire);
      return;
    }
    // The service said yes: from here on nothing may say that nothing was deleted. If the page
    // cannot move on to the receipt's own view, the receipt is shown here and the controls stay off.
    const receipt = out?.receipt ?? null;
    try {
      await done(receipt);
    } catch {
      say(status, 'Deleted for good. This page could not move on by itself, so the receipt is here: keep it if you want it, then reload the page.', 'error');
      zone.append(receiptCard(receipt));
    }
  });
  const zone = el('div', { class: 'danger-zone stack stack--tight', role: 'group', 'aria-labelledby': `${id}Title` },
    el('h4', { class: 'danger-zone__title', id: `${id}Title`, text: title }),
    el('div', { class: 'stack stack--tight', id: `${id}What` }, what),
    el('div', { class: 'field' }, el('label', { for: `${id}Confirm` }, typeLabel, ' ', el('code', { text: phrase })), input),
    el('div', { class: 'toolbar' }, fire, cancel),
    status);
  zone.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && gate.armed) stop();
  });
  return zone;
}

// The overview lists a queue's newest 500 items and counts those (the service's cap): at that
// number the queue may hold more, and what is about to be deleted is never understated.
const OVERVIEW_CAP = 500;

function itemCount(q) {
  const items = state.overview?.queue?.slug === q.slug && Number.isFinite(state.overview?.total) ? state.overview.total : null;
  return items === null ? '' : items >= OVERVIEW_CAP ? ` and its ${OVERVIEW_CAP} or more items` : ` and its ${items} item${items === 1 ? '' : 's'}`;
}

/**
 * The overview was drawn again (a poll, a filter, a save): say what Delete for good would take
 * now. Only the two texts change, in place, so a typed confirmation and an armed button stay.
 */
export function refreshQueueData() {
  const q = state.overview?.queue;
  const name = $('eraseQueueName');
  const count = $('eraseQueueCount');
  if (!q || !name || !count || name.dataset.slug !== q.slug) return;
  if (name.textContent !== q.name) name.textContent = q.name;
  if (count.textContent !== itemCount(q)) count.textContent = itemCount(q);
}

function eraseQueueControl(q) {
  return armedDelete({
    id: 'eraseQueue',
    title: 'Delete this queue for good',
    what: [
      el('p', { class: 'small' }, 'Deletes ', el('strong', { id: 'eraseQueueName', dataset: { slug: q.slug }, text: q.name }),
        el('span', { id: 'eraseQueueCount', text: itemCount(q) }),
        ', with every finding and assertion on them, their claims, checklist rounds and ledger rows, and the queue\'s event log.'),
      el('p', { class: 'small' }, el('strong', { text: 'This cannot be undone.' }),
        ' The queue stops answering at once, for you and for every agent, and its rows are removed in the background. Ruche keeps no copy: export the queue first if you want any of it.'),
      // The same words as the service's docs/DESIGN.md, "What stays": the erase revokes a key pinned
      // to the queue and takes the queue off it; the key's row goes only with the account.
      el('p', { class: 'small muted', text: 'What stays is a receipt: a hash of the queue\'s id, where its event chain ended, dates and counts, kept with no end date. No text and no ids. A key that was pinned to this queue stays in your key list, revoked and naming no queue, until the account goes.' }),
    ],
    phrase: q.slug,
    typeLabel: 'To arm, type the queue\'s address:',
    action: 'Delete for good',
    confirm: `Confirm: delete ${q.slug} for good`,
    warning: `Armed. Press again to delete ${q.slug} and everything in it. This cannot be undone.`,
    go: (confirm) => ownerData.eraseQueue({ queueId: q.id, slug: q.slug, confirm }),
    done: async (receipt) => {
      state.erased = { what: `The queue ${q.slug}`, receipt };
      await hooks.queueErased(q, receipt);
    },
  });
}

function eraseAccountControl() {
  // Whether a master key asked. Read when the deletion is sent, not when its answer is back: the
  // key dies with the account, and another call may have been refused, and the key dropped, by then.
  let hadKey = false;
  return armedDelete({
    id: 'eraseAccount',
    title: 'Delete my owner account',
    what: [
      el('p', { class: 'small', text: 'Deletes every queue you own with everything in it, as Delete for good does for one queue; then your keys, the standing you hold on contributors, your reliability numbers and your private known facts.' }),
      el('p', { class: 'small' }, el('strong', { text: 'This cannot be undone.' }),
        ' Your queues stop answering at once and their rows are removed in the background. Ruche keeps no copy of them: export everything first if you want any of it.',
        keyMode()
          ? ' The master key in this tab stops working with the rest, so this page closes on the receipt: save it there.'
          : ' Your Neorgon sign-in is not part of Ruche and stays as it is.'),
      // What an erase leaves, in the one wording every page follows (docs/DESIGN.md of the
      // service, "What stays"). An owner's keys may have worked on other owners' queues.
      el('p', { class: 'small muted', text: 'What stays is a receipt of hashes, numbers and dates, kept with no end date, and what your keys left with other owners. Lines already written in another owner\'s event log keep the name they were written with, and any progress note, until that owner erases the queue. Findings another owner already accepted stay with that owner under "erased contributor". Items your keys filed in another owner\'s team queue stay with their text under no name.' }),
    ],
    phrase: ACCOUNT_PHRASE,
    typeLabel: 'To arm, type:',
    action: 'Delete my owner account',
    confirm: 'Confirm: delete my owner account for good',
    warning: 'Armed. Press again to delete your owner account and every queue in it. This cannot be undone.',
    go: (confirm) => {
      hadKey = keyMode();
      return ownerData.eraseAccount({ confirm });
    },
    done: (receipt) => hooks.accountErased(receipt, { hadKey }),
  });
}

/** What Queue settings shows under the form, or null when the deployment serves neither. */
export function queueData(q) {
  const out = serves('export');
  const gone = serves('erase');
  if (!q || (!out && !gone)) return null;
  return el('section', { class: 'data-block stack stack--tight', 'aria-labelledby': 'queueDataTitle' },
    el('h3', { class: 'data-block__title', id: 'queueDataTitle', text: 'Your data in this queue' }),
    out ? exportControl({
      slug: q.slug,
      action: 'Export this queue',
      about: `One JSON file in the open ${FORMAT} format: this queue's settings, its items with their private context, findings with your review notes, assertions, claims, checklist rounds, the ledger, and the event log with its hash chain. No key hashes, passphrase hashes or salts are in it.`,
    }) : null,
    gone ? eraseQueueControl(q) : null);
}

// ── Receipts ──────────────────────────────────────────────────────────────────

const KIND = { queue: 'A queue', owner: 'The owner account', identity: 'A contributor identity' };
const short = (hex) => (typeof hex === 'string' && hex.length > 12 ? `${hex.slice(0, 12)}...` : String(hex ?? ''));

// counts is null until the rows are gone, then numbers by table. Drawn from whatever keys it has.
function countsText(counts) {
  if (counts === null || counts === undefined) return '';
  if (typeof counts === 'number') return String(counts);
  const parts = Object.entries(counts).filter(([, n]) => typeof n === 'number').map(([k, n]) => `${n} ${k}`);
  return parts.length ? parts.join(', ') : 'nothing to remove';
}

/** One receipt in full, for the moment it is issued. */
export function receiptCard(r, { title = 'Receipt' } = {}) {
  if (!r) return el('p', { class: 'muted small', text: 'The service sent no receipt.' });
  const row = (k, v) => el('div', {}, el('dt', { text: k }), el('dd', {}, v));
  return el('dl', { class: 'receipt', 'aria-label': title },
    row('Receipt', el('code', { text: String(r.id ?? '') })),
    row('Deleted', KIND[r.kind] || String(r.kind ?? '')),
    row('Subject (SHA-256)', el('code', { text: String(r.subject ?? '') })),
    row('Event chain ended at', Number.isFinite(r.eventSeq) ? [`event ${r.eventSeq}, head `, el('code', { text: String(r.eventHead ?? '') })] : 'not recorded'),
    row('Requested', r.requestedAt ? absTime(r.requestedAt) : 'not recorded'),
    row('Finished', r.doneAt ? absTime(r.doneAt) : 'Not yet: the rows are being removed in the background.'),
    row('Removed', r.doneAt ? countsText(r.counts) : 'Counted when it finishes.'));
}

function erasuresTable(list) {
  if (!list.length) return el('p', { class: 'muted small', text: 'Nothing has been deleted from this account.' });
  const head = ['Requested', 'Deleted', 'Subject (SHA-256)', 'Chain ended at', 'Finished', 'Removed'];
  return el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' },
    el('caption', { class: 'visually-hidden', text: 'Receipts of what was deleted, newest first' }),
    el('thead', {}, el('tr', {}, head.map((h) => el('th', { scope: 'col', text: h })))),
    el('tbody', {}, list.map((r) => el('tr', {},
      el('td', {}, timeEl(r.requestedAt)),
      el('td', { text: KIND[r.kind] || String(r.kind ?? '') }),
      el('td', { class: 'ref', title: String(r.subject ?? ''), text: short(r.subject) }),
      el('td', { class: 'ref', title: String(r.eventHead ?? ''), text: Number.isFinite(r.eventSeq) ? `#${r.eventSeq} ${short(r.eventHead)}` : '' }),
      el('td', {}, r.doneAt ? timeEl(r.doneAt) : el('span', { class: 'chip', dataset: { status: 'review' }, text: 'Deleting' })),
      el('td', { text: r.doneAt ? countsText(r.counts) : '' }))))));
}

// ── The account view ──────────────────────────────────────────────────────────

// What the erasures list last drew, so a poll that changed nothing leaves focus where it was;
// whether a deletion is still running; and the list's own slot and live region.
let shown = '';
let pending = false;
let erasures = null;

function identityLine() {
  const me = state.me;
  const h = state.health;
  const site = document.querySelector('meta[name="ruche-version"]')?.content?.trim() || '';
  const service = !h ? '' : h.reachable
    ? `The service answers as version ${h.version || 'unknown'}${h.protocol ? `, protocol ${h.protocol}` : ''}.`
    : 'The service\'s health check could not be read just now.';
  return el('p', { class: 'small' },
    me?.label ? ['You are ', el('strong', { text: me.label }), me.keyless ? ', an owner with a master key and no account. ' : ', signed in with a Neorgon account. '] : null,
    site ? `This console is version ${site}. ` : null,
    service);
}

// The static note in console.html says neither is served, which is the safe thing to say before
// the health check is read. Narrow it to what is missing, or put it away when nothing is.
function nextNote() {
  const note = $('dataNext');
  if (!note) return;
  const out = serves('export');
  const gone = serves('erase');
  note.hidden = out && gone;
  if (state.health && !state.health.reachable) {
    note.textContent = 'The service\'s health check could not be read, so this page cannot tell whether it serves export and deletion. Open this view again to retry.';
  } else if (out !== gone) {
    note.textContent = `${out ? 'Deleting a queue or your owner account for good' : 'Taking your data out as one file'} is not served by this deployment yet. It shows here once the service lists it in its health check.`;
  } else if (!out) {
    note.textContent = 'Taking your data out as one file, and deleting a queue or your owner account for good, are not served by this deployment yet. Both show here once the service lists them in its health check.';
  }
}

async function erasuresSection() {
  const slot = el('div', { id: 'erasuresSlot' });
  const status = statusLine();
  erasures = { slot, status };
  const refresh = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'Refresh' });
  refresh.addEventListener('click', async () => {
    refresh.disabled = true;
    await loadErasures(slot, status);
    if (status.dataset.tone !== 'error') say(status, 'Up to date.');
    refresh.disabled = false;
  });
  shown = '';
  await loadErasures(slot, status);
  return el('section', { class: 'data-block stack stack--tight', 'aria-labelledby': 'erasuresTitle' },
    el('div', { class: 'section__header' },
      el('h3', { class: 'data-block__title', id: 'erasuresTitle', text: 'What was deleted' }), refresh),
    el('p', { class: 'small muted', text: 'One receipt for each deletion, newest first. A receipt holds hashes, numbers and dates only, and is kept with no end date.' }),
    slot, status);
}

// The notice a deletion lands on: what was deleted, and its receipt. The receipt is issued the
// moment the deletion is asked, so it starts out not finished.
function erasedNotice(erased) {
  return [
    el('strong', { text: `${erased.what} is deleted for good.` }),
    el('p', { class: 'small', text: erased.receipt?.doneAt
      ? 'It no longer answers anywhere and its rows are removed; this is the receipt.'
      : 'It no longer answers anywhere. Its rows are being removed in the background; this is the receipt.' }),
    receiptCard(erased.receipt),
  ];
}

// The list has the same receipt, and has it newer: once the deletion is finished there, the notice
// above the list must not go on saying "Not yet". Redrawn inside the notice, which keeps its place.
function followReceipt(list) {
  const mine = state.erased?.receipt?.id ? list.find((r) => r?.id === state.erased.receipt.id) : null;
  if (!mine || JSON.stringify(mine) === JSON.stringify(state.erased.receipt)) return;
  state.erased = { ...state.erased, receipt: mine };
  $('erasedNotice')?.replaceChildren(...erasedNotice(state.erased));
}

async function loadErasures(slot, status) {
  try {
    const r = await ownerData.erasures();
    const list = Array.isArray(r?.erasures) ? r.erasures : [];
    pending = list.some((x) => !x.doneAt);
    followReceipt(list);
    const drawn = JSON.stringify(list);
    if (drawn !== shown || !slot.childElementCount) slot.replaceChildren(erasuresTable(list));
    shown = drawn;
    if (status.dataset.tone === 'error') say(status, '');
  } catch (e) {
    pending = false;
    shown = '';
    slot.replaceChildren();
    say(status, notServed(e) ? 'This deployment does not serve deletion receipts yet.' : e.message || 'The receipts could not be loaded.', 'error');
  }
}

export async function showData() {
  const slot = $('dataSlot');
  if (!slot) return;
  slot.replaceChildren(el('p', { class: 'muted', text: 'Loading.' }));
  await loadFeatures();
  applyFeatures();
  nextNote();
  const out = serves('export');
  const gone = serves('erase');
  // The list is read first: a small queue is finished before this page is drawn, and the notice
  // then shows the receipt as the list has it.
  const receipts = gone ? await erasuresSection() : null;
  const erased = state.erased;
  const parts = [
    identityLine(),
    erased ? el('div', { class: 'notice stack stack--tight', id: 'erasedNotice', role: 'status', tabindex: '-1' }, erasedNotice(erased)) : null,
    out ? el('section', { class: 'data-block stack stack--tight', 'aria-labelledby': 'exportAllTitle' },
      el('h3', { class: 'data-block__title', id: 'exportAllTitle', text: 'Take everything out' }),
      exportControl({
        action: 'Export everything',
        about: `One JSON file in the open ${FORMAT} format with everything you put in: every queue with its items and their private context, findings with your review notes, assertions, claims, checklist rounds, ledgers and event logs with their hash chains; then the list of your keys, standing, reliability and known facts. No key hashes, passphrase hashes or salts are in it.`,
      })) : null,
    receipts,
    gone ? el('section', { class: 'data-block stack stack--tight', 'aria-label': 'Delete the owner account' }, eraseAccountControl()) : null,
  ].filter(Boolean);
  // The owner may have left the view while the receipts loaded.
  if (state.view !== 'data') return;
  slot.replaceChildren(...parts);
  if (erased) $('erasedNotice')?.focus({ preventScroll: false });
}

/** The console's timer: while a deletion is still running, keep its receipt current. */
export async function refreshData({ poll = false } = {}) {
  if (state.view !== 'data' || !serves('erase') || (poll && !pending)) return;
  if (erasures?.slot.isConnected) await loadErasures(erasures.slot, erasures.status);
}

/** The page the console closes on once the owner account is deleted: the receipt, and a way to keep it. */
export function accountErasedPage(receipt, { hadKey = false } = {}) {
  // The file holds what the service answered and nothing else: { receipt }. The 0.3.0 contract
  // names no file format for a receipt, so this page does not make one up.
  const save = receipt ? fileLink(`ruche-erasure-${day(receipt.requestedAt)}.json`, `${JSON.stringify({ receipt }, null, 2)}\n`, 'application/json', 'Save the receipt') : null;
  const again = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'Start again' });
  again.addEventListener('click', () => location.reload());
  return el('section', { class: 'notice stack stack--tight', id: 'accountErased', 'aria-labelledby': 'accountErasedTitle', tabindex: '-1' },
    el('h2', { class: 'section__title', id: 'accountErasedTitle', text: 'Your owner account is deleted for good' }),
    el('p', { text: hadKey
      ? 'Your queues no longer answer anywhere and their rows are being removed in the background. The master key that was in this tab no longer works and has been forgotten.'
      : 'Your queues no longer answer anywhere and their rows are being removed in the background. Your Neorgon sign-in is untouched; once the removal finishes, Ruche keeps only the receipt under it.' }),
    receiptCard(receipt),
    // Only the key-mode half is known here: the key that could ask for the receipt again is gone.
    // What a signed-in owner can still list afterwards is the service's to say, so nothing is claimed.
    el('p', { class: 'small muted', text: hadKey
      ? 'Keep this receipt if you want proof of the deletion: the key that could ask for it is gone, so this page cannot show it to you again.'
      : 'Keep this receipt if you want proof of the deletion.' }),
    el('div', { class: 'toolbar' }, save, again));
}
