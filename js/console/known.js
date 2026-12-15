// Known facts (Panal): what the owner's queues established, whether it still holds, and the owner's
// hand on it (confirm, retire, restore). A fact in doubt is never shown as known: its label says so
// in words, not only in colour.
import { mutation, query } from '../backend.js';
import { $, el, extLink, say, timeEl } from '../utils.js';
import { openDialog, bindDialog } from '../dialogs.js';
import { ownsFact, prob } from '../format.js';
import { field, run, statusLine } from './ui.js';
import { state } from './state.js';

const STATUS = {
  live: ['done', 'Known', 'Its evidence held at the last check'],
  in_doubt: ['review', 'In doubt, not known', 'A cited page changed, went missing or kept failing, or a fact it rests on did. Not treated as known until it is confirmed again'],
  retired: ['dropped', 'Retired', 'Out of every lookup but yours'],
};
const BASIS = { owner: 'your grade', quorum: 'blind check' };
const KIND = { observation: 'Observation', negative: 'Not found', inference: 'Inference' };
const JUSTIFICATION = { live: ['done', 'Live'], gone: ['stuck', 'Gone'], withdrawn: ['dropped', 'Withdrawn'] };
const LEAF = {
  ok: ['done', 'Holds', 'The page reads as it did when the fact was checked'],
  changed: ['review', 'Page changed', 'The page changed, and the fact has no quote to look for on it'],
  gone: ['stuck', 'Gone', 'The quoted words, or the page itself, are no longer there'],
  unreachable: ['review', 'Unreachable', 'The page could not be read several times in a row'],
};
const SOURCE = { ok: 'reads fine', gone: 'is gone', failing: 'is failing', blocked: 'is closed to Ruche by robots.txt' };

const filters = { q: '', status: 'all', queue: '' };
let factId = null;
// Which fact the panel was opened on, and from what: read when it closes. Not factId, which
// follows the rest-on links pressed inside the panel.
let opened = null;
const panel = () => $('factPanel');
const there = (node) => Boolean(node?.isConnected && node.getClientRects().length);

export function initKnown() {
  bindDialog(panel(), $('knownSlot'));
  panel().addEventListener('close', () => {
    const was = opened;
    opened = null;
    factId = null;
    // The dialog gives focus back to the button it came from. An action in the panel draws the
    // list behind it again, and the console's timer draws the item panel again: then that button
    // is gone. Go to the button for the same fact where the panel was opened from.
    if (!was || there(was.opener)) return;
    const same = (root, key) => [...root.querySelectorAll('button')].find((b) => b.dataset[key] === was.id);
    const item = $('itemPanel');
    if (item?.open) (same(item, 'reusedFact') || item.querySelector('[data-dialog-close]'))?.focus();
    else if (state.view === 'known') (same($('knownSlot'), 'fact') || $('knownTitle'))?.focus();
  });
  // Rest-on links inside the panel open that fact in the same panel.
  $('factPanelBody').addEventListener('click', (event) => {
    const b = event.target.closest('[data-fact]');
    if (b) { factId = b.dataset.fact; reloadFact(); }
  });
  $('knownSlot').addEventListener('click', (event) => {
    const b = event.target.closest('[data-fact]');
    if (b) openFact(b.dataset.fact, b);
  });
}

// ── The list ──────────────────────────────────────────────────────────────────

/** The session is over: the words and choices last looked up do not carry into the next one. */
export function forgetKnown() {
  Object.assign(filters, { q: '', status: 'all', queue: '' });
}

export async function showKnown() {
  // Rebuilt each time: the queue filter lists the queues as they are now.
  $('knownSlot').replaceChildren(filterForm(), el('p', { class: 'status-line', id: 'knownStatus', role: 'status', 'aria-live': 'polite' }), el('div', { id: 'knownList' }));
  await loadList();
}

function filterForm() {
  const queues = state.me?.queues || [];
  const form = el('form', { class: 'form-grid form-grid--2', role: 'search', novalidate: true },
    field({ name: 'q', label: 'Words', value: filters.q, placeholder: 'node fetch proxy', maxlength: 200, span: true }),
    field({ name: 'status', label: 'Status', kind: 'select', value: filters.status, options: [['all', 'All, retired too'], ['live', 'Known'], ['in_doubt', 'In doubt']] }),
    field({ name: 'queue', label: 'Justified on', kind: 'select', value: filters.queue, options: [['', 'Any of my queues'], ...queues.map((q) => [q.slug, q.name])] }),
    el('div', { class: 'toolbar span-2' }, el('button', { type: 'submit', class: 'btn btn--primary btn--sm', text: 'Search' })));
  const apply = () => {
    filters.q = form.elements.q.value.trim();
    filters.status = form.elements.status.value;
    filters.queue = form.elements.queue.value;
    loadList();
  };
  form.addEventListener('submit', (event) => { event.preventDefault(); apply(); });
  form.elements.status.addEventListener('change', apply);
  form.elements.queue.addEventListener('change', apply);
  return form;
}

async function loadList() {
  const list = $('knownList');
  const status = $('knownStatus');
  if (!list) return;
  say(status, 'Loading.');
  const args = { status: filters.status, ...(filters.q ? { q: filters.q } : {}), ...(filters.queue ? { queue: filters.queue } : {}) };
  try {
    const facts = (await query('known:list', args))?.facts || [];
    if (!list.isConnected) return;
    say(status, facts.length >= 20 ? 'The 20 best matches. Add words to narrow it.' : `${facts.length} fact${facts.length === 1 ? '' : 's'}.`);
    list.replaceChildren(facts.length ? factTable(facts) : el('div', { class: 'notice', text: filters.q || filters.queue || filters.status !== 'all'
      ? 'Nothing matches. Try fewer words or another status.'
      : 'No known facts yet. A fact is made when you grade an assertion supported, or when blind verifiers confirm one with none against and votes from at least two declared model families, counting only verifiers with an account: anonymous keys and master-key owners count toward the check, not toward the families.' }));
  } catch (e) {
    say(status, e.message || 'Something went wrong.', 'error');
    list.replaceChildren();
  }
}

function statusChip(s) {
  const [chip, label, title] = STATUS[s] || ['review', s, ''];
  return el('span', { class: 'chip', dataset: { status: chip }, title, text: label });
}

function factTable(facts) {
  const head = ['Fact', 'Status', 'Basis', 'P(true)', 'Reuses', 'Pages', 'Home queue', 'Checked'];
  return el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' },
    el('caption', { class: 'visually-hidden', text: 'Known facts' }),
    el('thead', {}, el('tr', {}, head.map((h) => el('th', { scope: 'col', text: h })))),
    el('tbody', {}, facts.map((f) => el('tr', {},
      el('td', {},
        el('button', { type: 'button', class: 'link-btn', dataset: { fact: f.id }, text: f.text }),
        f.scope ? el('div', { class: 'small muted' }, 'Scope: ', f.scope) : null,
        f.status === 'in_doubt' && f.doubtWhy ? el('div', { class: 'small muted' }, 'Why: ', f.doubtWhy) : null),
      el('td', {}, statusChip(f.status)),
      el('td', { text: BASIS[f.basis] || f.basis }),
      el('td', { class: 'num', text: prob(f.p) }),
      el('td', { class: 'num', text: f.reuses ?? 0 }),
      el('td', { class: 'num', text: f.sources ?? '' }),
      el('td', { class: 'ref', text: f.homeQueue || '' }),
      el('td', {}, timeEl(f.checkedAt)))))));
}

// ── One fact ──────────────────────────────────────────────────────────────────

export async function openFact(id, opener) {
  factId = id;
  opened = { id, opener };
  $('factPanelTitle').textContent = 'Loading fact';
  $('factPanelBody').replaceChildren(el('p', { class: 'muted', text: 'Loading.' }));
  openDialog(panel(), opener);
  await reloadFact();
}

async function reloadFact() {
  const id = factId;
  if (!id) return;
  try {
    const d = await query('known:detail', { id });
    if (factId === id) renderFact(d || {});
  } catch (e) {
    if (factId === id) $('factPanelBody').replaceChildren(el('div', { class: 'notice notice--error', text: e.message || 'Something went wrong.' }));
  }
}

function renderFact({ fact: f, justifications = [] }) {
  if (!f) return;
  $('factPanelTitle').textContent = f.status === 'in_doubt' ? 'In doubt: not known' : f.status === 'retired' ? 'Retired fact' : 'Known fact';
  // A fact of another owner, opened from an assertion that cited it: theirs to confirm or retire.
  const own = ownsFact(f);
  const status = statusLine();
  // replaceChildren writes a null out as the text "null", so the optional parts are dropped first.
  $('factPanelBody').replaceChildren(...[
    el('div', { class: 'meta' },
      statusChip(f.status),
      el('span', { class: 'chip chip--plain', text: KIND[f.kind] || f.kind }),
      el('span', { text: `by ${BASIS[f.basis] || f.basis}` }),
      el('span', { title: 'P(true) when it was admitted or last confirmed', text: `P(true) ${prob(f.p)}` }),
      el('span', { text: `${f.reuses ?? 0} reuse${f.reuses === 1 ? '' : 's'}` }),
      f.disputes ? el('span', { text: `${f.disputes} dispute${f.disputes === 1 ? '' : 's'}` }) : null,
      own
        ? el('span', { title: 'In the public layer: behind a published finding, on a queue that shares known facts', text: f.shared ? 'In the public lookup' : 'Private to you' })
        : el('span', { title: 'Someone else owns it. You see it because what justifies it is open to you, usually through the public lookup.', text: 'Another owner\'s fact' }),
      el('span', {}, 'Checked ', timeEl(f.checkedAt))),
    el('p', { class: 'fact__text', text: f.text }),
    f.scope ? el('p', { class: 'small muted' }, 'Scope: ', f.scope) : null,
    f.status === 'in_doubt'
      ? el('div', { class: 'notice notice--warn', role: 'note' },
        el('strong', { text: 'Not treated as known. ' }),
        f.doubtAt ? ['In doubt since ', timeEl(f.doubtAt)] : 'In doubt',
        f.doubtWhy ? `: ${f.doubtWhy}.` : '.',
        f.held ? ' Your own feedback raised it, so the watcher will not lift it; confirm or restore it.' : '')
      : null,
    f.status === 'retired'
      ? el('div', { class: 'notice' }, 'Retired', f.retiredAt ? [' ', timeEl(f.retiredAt)] : '', f.retiredWhy ? `: ${f.retiredWhy}.` : '.')
      : null,
    own ? actions(f, status) : el('p', { class: 'small muted', text: 'Another owner\'s fact: only they can confirm, retire or restore it. Below is what justifies it where you can see it, without its state or how it was graded, which stay with its owner.' }),
    own ? status : null,
    el('section', { class: 'panel__section', 'aria-labelledby': 'justTitle' },
      el('h3', { id: 'justTitle', text: `What justifies it (${justifications.length})` }),
      justifications.length ? justifications.map((j) => justification(j, own)) : el('p', { class: 'muted small', text: 'Nothing justifies it any more.' })),
  ].filter(Boolean));
}

function actions(f, status) {
  const note = field({ name: 'factNote', label: 'Note for the record (optional)', maxlength: 1000, placeholder: 'why' });
  const input = note.querySelector('input');
  const button = (action, text, cls, disabled, done) => {
    const b = el('button', { type: 'button', class: `btn btn--sm ${cls}`, text, disabled });
    b.addEventListener('click', async () => {
      const why = input.value.trim();
      const out = await run(b, status, () => mutation('known:update', { id: f.id, fields: { action, ...(why ? { note: why } : {}) } }), { done });
      if (!out) return;
      await reloadFact();
      if ($('knownList')?.isConnected) loadList();
    });
    return b;
  };
  return el('div', { class: 'stack stack--tight' },
    el('div', { class: 'toolbar', role: 'group', 'aria-label': 'Your hand on this fact' },
      button('confirm', 'Confirm', 'btn--primary', f.status === 'live', 'Confirmed'),
      button('retire', 'Retire', 'btn--secondary', f.status === 'retired', 'Retired'),
      button('restore', 'Restore', 'btn--secondary', !(f.status === 'retired' || f.held), 'Restored')),
    el('p', { class: 'small muted', text: 'Confirm accepts the cited pages as they are now, so read them first. Retire takes it out of every lookup but yours. Restore lifts a retirement or a doubt your own feedback raised, then the evidence decides.' }),
    note);
}

// State, basis and date are owner side: another owner's justifications come without them.
function justification(j, own) {
  const [chip, label] = (own && JUSTIFICATION[j.state]) || [null, null];
  return el('article', { class: 'justification' },
    el('div', { class: 'meta' },
      el('span', { class: 'tag', text: j.item || 'removed item' }),
      Number.isInteger(j.position) ? el('span', { text: `assertion ${j.position}` }) : null,
      chip ? el('span', { class: 'chip', dataset: { status: chip }, text: label }) : null,
      own && j.basis ? el('span', { text: `by ${BASIS[j.basis] || j.basis}` }) : null,
      own && j.createdAt ? timeEl(j.createdAt) : null),
    j.rests?.length
      ? el('p', { class: 'small' }, 'Rests on ', j.rests.map((id, n) => [n ? ', ' : '', el('button', { type: 'button', class: 'link-btn', dataset: { fact: id }, title: id, text: `fact ${String(id).slice(0, 8)}` })]))
      : null,
    j.leaves?.length ? el('ul', { class: 'leaves' }, j.leaves.map(leaf)) : el('p', { class: 'small muted', text: 'No pages to watch.' }));
}

function leaf(l) {
  const [chip, label, title] = LEAF[l.state] || ['review', l.state, ''];
  const s = l.source;
  return el('li', { class: 'leaf' },
    el('div', { class: 'meta' },
      el('span', { class: 'chip', dataset: { status: chip }, title, text: label }),
      extLink(l.url),
      l.checkedAt ? el('span', {}, 'checked ', timeEl(l.checkedAt)) : null),
    l.quote ? el('q', { class: 'assertion__quote', text: l.quote }) : null,
    l.lostQuote ? el('p', { class: 'small muted' }, 'No longer on the page, accepted when you confirmed: ', el('q', { text: l.lostQuote })) : null,
    s ? el('p', { class: 'small muted' },
      `The page ${SOURCE[s.state] || s.state}${s.reason ? ` (${s.reason})` : ''}; ${s.changes ?? 0} change${s.changes === 1 ? '' : 's'} seen, ${s.failures ?? 0} failure${s.failures === 1 ? '' : 's'} in a row`,
      s.nextCheckAt ? ['; next read ', timeEl(s.nextCheckAt)] : '', '.') : null);
}
