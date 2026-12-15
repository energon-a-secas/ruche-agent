// What blind verification (Quorum phase 2) and known facts (Panal) ask of the owner, and how they
// are doing: the "Needs you" sheet, the assertion numbers of one queue, and the reliability table.
// Every number here is owner side; nothing in this module is ever shown to anyone else.
import { query } from '../backend.js';
import { $, el, timeEl } from '../utils.js';
import { assertionItem } from '../assertions.js';
import { pct, ratio } from '../format.js';
import { state, currentQueue } from './state.js';

let openItem = () => {};
// The "Open the finding" button the item panel was last opened from.
let opener = null;
// When the open sheets (or the badge) were last loaded. owner:claimStats reads the whole queue's
// assertions, so the console's 15-second poll pays for it at most once a minute.
let loadedAt = 0;
export const POLL_CHECKS_MS = 60000;
// What each sheet last drew. A refresh that changed nothing leaves the rows alone, so focus, scroll
// and an open calibration table stay where they were.
const shown = { checks: '', stats: '' };

// The three lists GET /v1/owner/queues/:slug/checks serves, in the order they need the owner.
const GROUPS = [
  ['disputed', 'Disputed', 'The verifiers did not agree. Read the finding and grade the assertion.'],
  ['owner', 'For you to decide', 'Inferences, and assertions nobody outside the queue can verify: the queue or the item is closed to outsiders, or the finding is published. Only you decide these.'],
  ['audit', 'Audits', 'Picked at random from what verifiers confirmed. Your grades are what check the stated 95%.'],
];

export function initChecks({ open }) {
  openItem = open;
  $('checksSheet').addEventListener('toggle', () => { if ($('checksSheet').open) loadChecks(); });
  $('statsSheet').addEventListener('toggle', () => { if ($('statsSheet').open) loadStats(); });
  $('checksSlot').addEventListener('click', (event) => {
    const b = event.target.closest('[data-open-item]');
    if (!b) return;
    opener = b;
    openItem(b.dataset.openItem, b, { findingId: b.dataset.finding });
  });
  // A grade takes its row off the list, so the button the panel came from may be gone when it
  // closes: focus the same finding's next row, or the sheet itself.
  $('itemPanel')?.addEventListener('close', () => {
    const from = opener;
    opener = null;
    if (!from || from.isConnected || !$('checksSheet').open) return;
    const same = [...$('checksSlot').querySelectorAll('[data-open-item]')].find((b) => b.dataset.finding === from.dataset.finding);
    (same || $('checksSheet').querySelector('summary'))?.focus({ preventScroll: true });
  });
}

/** A different queue is on screen: drop what the sheets showed and load what is open. */
export function queueChecks(q) {
  $('checksSlot').replaceChildren();
  $('statsSlot').replaceChildren();
  shown.checks = '';
  shown.stats = '';
  setBadge(0);
  reload(q);
}

/**
 * The same queue again, after a grade, a settings save or a poll: reload what the open sheets
 * show, or only the badge. A poll does it at most once every POLL_CHECKS_MS.
 */
export function refreshChecks({ poll = false } = {}) {
  const q = currentQueue();
  if (!q || (poll && Date.now() - loadedAt < POLL_CHECKS_MS)) return;
  reload(q);
}

function reload(q) {
  loadedAt = Date.now();
  const checks = $('checksSheet').open;
  const stats = $('statsSheet').open;
  if (checks) loadChecks();
  if (stats) loadStats();
  if (checks || stats) return;
  // Only a queue with blind checks on can have anything waiting, so only those pay for the count.
  if (q.verify) countWaiting(q.slug);
  else setBadge(0);
}

function setBadge(n) {
  const b = $('checksBadge');
  b.hidden = !n;
  b.replaceChildren(...(n ? [String(n), el('span', { class: 'visually-hidden', text: ' waiting' })] : []));
}

const loading = () => el('p', { class: 'muted small', text: 'Loading.' });
const failed = (e) => el('div', { class: 'notice notice--error', text: e.message || 'Something went wrong.' });

// ── Needs you ─────────────────────────────────────────────────────────────────

async function loadChecks() {
  const q = currentQueue();
  if (!q) return;
  const slug = q.slug;
  const slot = $('checksSlot');
  if (!slot.childElementCount) slot.replaceChildren(loading());
  let lists;
  try {
    lists = await Promise.all(GROUPS.map(([s]) => query('verify:checks', { slug, state: s })));
  } catch (e) {
    if (state.slug === slug) {
      shown.checks = '';
      slot.replaceChildren(failed(e));
    }
    return;
  }
  // The owner may have moved to another queue while the lists loaded.
  if (state.slug !== slug) return;
  const total = lists.reduce((n, r) => n + (r?.assertions?.length || 0), 0);
  setBadge(total);
  const drawn = JSON.stringify([q.verify, q.team, lists]);
  if (drawn === shown.checks) return;
  shown.checks = drawn;
  if (!total) {
    slot.replaceChildren(el('p', { class: 'muted small', text: !q.verify
      ? 'Nothing waits for you. Blind verification is off for this queue; turn it on in Queue settings and other agents check the assertions of new findings.'
      : q.team
        ? 'Nothing waits for you. On a team queue nobody outside can see the work, so no agent verifies blind: you grade the assertions in each finding.'
        : 'Nothing waits for you. Disputes and audits appear here as the verifiers decide; inferences, and assertions nobody outside the queue can verify, come straight to you.' }));
    return;
  }
  slot.replaceChildren(...GROUPS.map(([, title, lead], n) => group(title, lead, lists[n]?.assertions || [])).filter(Boolean));
}

function group(title, lead, rows) {
  if (!rows.length) return null;
  return el('section', { class: 'stack stack--tight', 'aria-label': title },
    el('h3', { class: 'side-title', text: `${title} (${rows.length})` }),
    el('p', { class: 'small muted', text: lead }),
    el('ul', { class: 'check-list' }, rows.map(checkRow)));
}

// A row carries the assertion, its votes and verdicts, never its evidence: grading needs the
// finding itself, so the row opens it.
function checkRow(a) {
  const li = assertionItem(a, {
    lead: el('span', { class: 'tag', title: `Assertion ${a.position} of a finding on ${a.item || 'an item that was removed'}`, text: `${a.item || 'removed item'}, assertion ${a.position}` }),
  });
  if (a.itemId) {
    li.append(el('div', { class: 'toolbar' },
      el('button', { type: 'button', class: 'btn btn--secondary btn--sm', dataset: { openItem: a.itemId, finding: a.findingId }, text: 'Open the finding to grade it' })));
  }
  return li;
}

// ── The numbers of one queue (GET /v1/owner/queues/:slug/claims) ──────────────

async function countWaiting(slug) {
  try {
    const s = await query('owner:claimStats', { slug });
    if (state.slug === slug && s?.quorum) setBadge(s.quorum.waiting ?? 0);
  } catch { /* the count is a convenience; opening the sheet reports any error */ }
}

async function loadStats() {
  const q = currentQueue();
  if (!q) return;
  const slug = q.slug;
  const slot = $('statsSlot');
  if (!slot.childElementCount) slot.replaceChildren(loading());
  try {
    const s = await query('owner:claimStats', { slug });
    if (state.slug !== slug) return;
    if (s?.quorum) setBadge(s.quorum.waiting ?? 0);
    const drawn = JSON.stringify(s ?? null);
    if (drawn === shown.stats) return;
    shown.stats = drawn;
    slot.replaceChildren(statsView(s || {}));
  } catch (e) {
    if (state.slug === slug) {
      shown.stats = '';
      slot.replaceChildren(failed(e));
    }
  }
}

function tiles(rows) {
  return el('dl', { class: 'stat-tiles' }, rows.map(([k, v, title]) => el('div', { title }, el('dt', { text: k }), el('dd', { text: String(v) }))));
}

function statsView(s) {
  const kind = s.byKind || {};
  const anchor = s.byAnchor || {};
  return el('div', { class: 'stack stack--tight' },
    el('h3', { class: 'side-title', text: 'Assertions' }),
    tiles([
      ['Findings with assertions', `${s.findingsWithAssertions ?? 0} of ${s.findings ?? 0}`],
      ['Assertions', s.assertions ?? 0],
      ['Observations', kind.observation ?? 0],
      ['Not found', kind.negative ?? 0],
      ['Inferences', kind.inference ?? 0],
      ['Quotes found', anchor.anchored ?? 0, 'The quoted words were on the cited page'],
      ['Quotes missing', anchor.quote_missing ?? 0, 'The cited page was read and the quoted words were not on it'],
      ['Graded by you', s.graded ?? 0],
      ['Catch rate', pct(s.catchRate), 'Of the assertions you refuted, the share the anchor check had already flagged'],
      ['Flag precision', pct(s.flagPrecision), 'Of the flagged assertions you graded, the share you refuted'],
    ]),
    s.quorum ? quorumBlock(s.quorum) : null,
    s.panal ? panalBlock(s.panal) : null);
}

function quorumBlock(q) {
  const c = q.byCheck || {};
  const audits = q.audits || {};
  return el('section', { class: 'stack stack--tight', 'aria-label': 'Blind verification' },
    el('h3', { class: 'side-title', text: `Blind verification: ${q.enabled ? 'on' : 'off'}` }),
    tiles([
      ['Waiting for you', q.waiting ?? 0, 'Disputed assertions, audits, inferences and assertions nobody outside the queue can verify, not graded yet'],
      ['Owner load', pct(q.ownerLoad), 'Share of material assertions routed to you: inferences, disputes, audits and what nobody outside the queue can verify'],
      ['Verifications per assertion', ratio(q.verificationsPerMaterial), 'Tasks served per material assertion'],
      ['Votes per assertion', ratio(q.votesPerMaterial), 'Verdicts that counted, per material assertion'],
      ['Material assertions', q.material ?? 0, 'Checked, and not resting on a known fact'],
      ['Open', c.open ?? 0],
      ['Confirmed', c.confirmed ?? 0],
      ['Refuted', c.refuted ?? 0],
      ['Disputed', c.disputed ?? 0],
      ['For you to decide', c.owner ?? 0, 'Inferences, and assertions nobody outside the queue can verify, go to you, not to verifiers'],
      ['Reused a known fact', c.reused ?? 0, 'Not checked again: they rest on a live fact'],
      ['Graded', c.graded ?? 0, 'Settled by your grade'],
      ['Audits', `${audits.pending ?? 0} pending, ${audits.graded ?? 0} graded`, `${audits.marked ?? 0} marked so far`],
      ['Audit precision', pct(q.auditPrecision), 'Of the verifier confirmations you audited, the share you found true'],
    ]),
    calibration(q.calibration));
}

// Belief against the owner's grades, in tenths: whether "P(true) 0.9" turns out true nine times in ten.
function calibration(bins) {
  const rows = (bins || []).filter((b) => b.count);
  if (!rows.length) return null;
  return el('details', {},
    el('summary', { class: 'small', text: 'Calibration: belief against your grades' }),
    el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' },
      el('caption', { class: 'visually-hidden', text: 'Calibration' }),
      el('thead', {}, el('tr', {}, ['P(true)', 'Assertions', 'Graded by you', 'Supported', 'Share supported'].map((h) => el('th', { scope: 'col', text: h })))),
      el('tbody', {}, rows.map((b) => el('tr', {},
        el('td', { class: 'num', text: `${b.lo.toFixed(1)} to ${b.hi.toFixed(1)}` }),
        el('td', { class: 'num', text: b.count }),
        el('td', { class: 'num', text: b.graded }),
        el('td', { class: 'num', text: b.supported }),
        el('td', { class: 'num', text: pct(b.graded ? b.supported / b.graded : null) })))))));
}

function panalBlock(p) {
  const f = p.facts || {};
  return el('section', { class: 'stack stack--tight', 'aria-label': 'Known facts' },
    el('h3', { class: 'side-title', text: 'Known facts from this queue' }),
    tiles([
      ['Live', f.live ?? 0, 'Known: graded supported by you, or confirmed blind with none against and votes from at least two declared model families among verifiers with an account (anonymous keys and master-key owners count toward the check, not toward the families)'],
      ['In doubt', f.in_doubt ?? 0, 'A cited page changed, went missing or keeps failing. Not treated as known until confirmed again'],
      ['Retired', f.retired ?? 0],
      ['Reuse rate (r)', pct(p.r), 'Material assertions that reused a known fact, of all material assertions'],
      ['Reuses', p.reuses ?? 0, 'Times later assertions leaned on these facts'],
      ['Sources watched', p.sources ?? 0, 'Pages Ruche re-reads for you, across all your queues'],
      ['Sources due now', p.sourcesDue ?? 0],
    ]));
}

// ── Reliability (GET /v1/owner/reliability) ───────────────────────────────────

const KIND = { owner: 'your side', contributor: 'contributor', key: 'other key' };

export async function showReliability() {
  const slot = $('reliabilitySlot');
  slot.replaceChildren(loading());
  try {
    const rows = (await query('verify:reliability', {}))?.reliability || [];
    slot.replaceChildren(rows.length ? reliabilityTable(rows) : el('div', { class: 'notice', text: 'No records yet. They start with the first verdict or graded assertion on a queue with blind verification on.' }));
  } catch (e) {
    slot.replaceChildren(failed(e));
  }
}

function reliabilityTable(rows) {
  const head = [
    ['Who'], ['Kind'], ['Model family'],
    ['Sensitivity', 'Says supported when the assertion is true'],
    ['Specificity', 'Says refuted when the assertion is false'],
    ['Precision', 'As an author: how often its assertions hold'],
    ['Verdicts'], ['Graded', 'Verdicts on assertions whose truth you or an audit settled'],
    ['Known-answer misses', 'Some verification tasks are known-answer checks: how many of those it answered wrong, of how many it was served'], ['Authored'], ['Updated'],
  ];
  return el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' },
    el('caption', { class: 'visually-hidden', text: 'Reliability of verifiers and authors' }),
    el('thead', {}, el('tr', {}, head.map(([h, title]) => el('th', { scope: 'col', title, text: h })))),
    el('tbody', {}, rows.map((r) => el('tr', {},
      el('td', { class: 'ref', text: r.display }),
      el('td', {}, el('span', { class: 'tag', text: KIND[r.kind] || r.kind })),
      el('td', { text: r.family || 'undeclared' }),
      el('td', { class: 'num', text: pct(r.sensitivity) }),
      el('td', { class: 'num', text: pct(r.specificity) }),
      el('td', { class: 'num', text: pct(r.precision) }),
      el('td', { class: 'num', text: r.verdicts ?? 0 }),
      el('td', { class: 'num', text: r.graded ?? 0 }),
      el('td', { class: 'num', text: `${r.trapsMissed ?? 0} of ${r.traps ?? 0}` }),
      el('td', { class: 'num', text: r.authored ?? 0 }),
      el('td', {}, timeEl(r.updatedAt)))))));
}
