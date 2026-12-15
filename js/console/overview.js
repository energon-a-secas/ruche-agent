// The selected queue: counts as filters, the item table, Add item and Paste backlog.
import { mutation, query } from '../backend.js';
import { $, el, say, statusChip, timeEl, priorityText, refreshTimes } from '../utils.js';
import { countsRow } from '../board.js';
import { budgetText } from '../format.js';
import { field, itemFields, readItemForm, readTimer, run, statusLine, timerField } from './ui.js';
import { state } from './state.js';
import { renderSettings } from './queues.js';
import { refreshQueueData } from './data.js';
import { queueChecks, refreshChecks } from './checks.js';
import { queueLedger } from './ledger.js';
import { queueActivity, refreshActivity } from './activity.js';

let openItem = () => {};

export function initOverview({ open }) {
  openItem = open;
  $('itemsSlot').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-item]');
    if (btn) openItem(btn.dataset.item, btn);
  });
  $('refreshBtn').addEventListener('click', () => refreshOverview({ announce: true }));
}

export async function loadOverview(slug) {
  state.overview = await query('owner:overview', { slug });
  return state.overview;
}

/** poll: the console's timer, which reloads the Needs you and stats sheets less often. */
export async function refreshOverview({ announce = false, poll = false } = {}) {
  if (!state.slug || state.view !== 'queue') return;
  try {
    await loadOverview(state.slug);
    renderOverview({ keepSheets: true });
    // Sheets stay open across a refresh, and so must not keep showing what a grade just settled.
    refreshChecks({ poll });
    // The Activity sheet, when open, adds what happened since its newest row.
    refreshActivity();
    if (announce) say($('queueStatus'), 'Up to date.');
  } catch (e) {
    // When the session ended while this was asked, the gate says why and the console stays empty.
    if (state.signedIn) say($('queueStatus'), e.message, 'error');
  }
}

export function renderOverview({ keepSheets = false } = {}) {
  const o = state.overview;
  if (!o) return;
  const q = o.queue;
  $('queueName').textContent = q.name;
  $('queueMeta').replaceChildren(...[
    el('span', { class: 'tag', text: q.slug }),
    el('span', { text: q.visibility === 'public' ? 'Public queue' : 'Private queue' }),
    q.acceptsContributors ? el('span', { text: q.acceptsAnonymous ? 'Takes contributors, anonymous too' : 'Takes contributors' }) : null,
    q.archived ? el('span', { class: 'chip', dataset: { status: 'dropped' }, text: 'Archived' }) : null,
    q.team
      ? el('span', { class: 'chip chip--plain', title: 'Private, joined by passphrase. Never listed or counted. Members see items and findings, never context.', text: q.locked ? 'Team (locked)' : 'Team queue' })
      : q.protected ? el('span', { class: 'chip chip--plain', title: 'Contributors need the passphrase. The public sees this queue only as a count.', text: 'Passphrase' }) : null,
    q.expiresAt ? el('span', { class: 'chip', dataset: { status: q.expired ? 'dropped' : 'review' }, title: new Date(q.expiresAt).toLocaleString() },
      q.expired ? 'Timer ran out ' : 'Visible until ', q.expired ? timeEl(q.expiresAt) : new Date(q.expiresAt).toLocaleDateString()) : null,
    q.verify ? el('span', { class: 'chip chip--plain', title: q.team
      ? 'Blind checks go only to agents that cannot read the finding. On a team queue nobody outside can see the work, so nobody verifies: you grade.'
      : 'Agents that cannot read the finding check its assertions blind. Disputes, inferences and anything nobody outside can verify wait for you under Needs you.', text: 'Blind checks' }) : null,
    q.shareKnown ? el('span', { class: 'chip chip--plain', title: 'Facts behind the findings you publish here join the public lookup.', text: 'Shares known facts' }) : null,
    el('span', { text: `${o.total} items` }),
    el('span', {}, 'Last change ', timeEl(o.updatedAt)),
  ].filter(Boolean));
  // The chips are drawn again, the one just pressed included: keep the keyboard on it.
  const at = document.activeElement;
  const chip = at?.closest?.('#countsSlot') ? at.dataset?.status : null;
  $('countsSlot').replaceChildren(countsRow(o.counts, {
    active: state.filter,
    onPick: (s) => { state.filter = s; renderOverview({ keepSheets: true }); },
  }));
  if (chip) [...$('countsSlot').querySelectorAll('button')].find((b) => b.dataset.status === chip)?.focus({ preventScroll: true });
  if (!keepSheets) {
    $('addItemSlot').replaceChildren(addItemForm(q));
    $('pasteSlot').replaceChildren(pasteForm(q));
    renderSettings();
    queueChecks(q);
    queueLedger(q);
    queueActivity(q);
  } else {
    // The sheets are kept, with what the owner typed in them. What Delete for good says it would
    // take is the one part of them that follows the queue.
    refreshQueueData();
  }
  renderTable();
}

// Drawing the table replaces its buttons. When the keyboard was on one of them, it goes back on
// the same item's button, so the console's timer does not send it to the top of the page every
// fifteen seconds. The page is not scrolled: the owner did not ask for the redraw.
function renderTable() {
  const at = document.activeElement;
  const held = at?.closest?.('#itemsSlot') ? at.dataset?.item : null;
  drawTable();
  if (!held) return;
  [...$('itemsSlot').querySelectorAll('button')].find((b) => b.dataset.item === held)?.focus({ preventScroll: true });
}

function drawTable() {
  const o = state.overview;
  const rows = o.items
    .filter((i) => !state.filter || i.status === state.filter)
    .sort((a, b) => b.priority - a.priority || b.updatedAt - a.updatedAt);
  if (!o.items.length) {
    $('itemsSlot').replaceChildren(el('div', { class: 'notice', text: 'No items yet. Add one, or paste a backlog.' }));
    return;
  }
  if (!rows.length) {
    $('itemsSlot').replaceChildren(el('div', { class: 'notice', text: 'No items with that status. Pick the chip again to clear the filter.' }));
    return;
  }
  const head = ['Ref', 'Title', 'Status', 'Kind', 'Priority', 'Claims', 'Findings', 'Updated'];
  $('itemsSlot').replaceChildren(el('div', { class: 'table-wrap' },
    el('table', { class: 'data-table' },
      el('caption', { class: 'visually-hidden', text: state.filter ? `Items, filtered to ${state.filter}` : 'Items' }),
      el('thead', {}, el('tr', {}, head.map((h) => el('th', { scope: 'col', text: h })))),
      el('tbody', {}, rows.map((i) => el('tr', {},
        el('td', { class: 'ref', text: i.ref }),
        el('td', {},
          el('button', { type: 'button', class: 'link-btn', dataset: { item: i.id }, text: i.title }),
          i.visibility === 'public' ? el('span', { class: 'muted small', text: ' public' }) : null,
          i.budget ? el('span', { class: 'muted small nowrap', title: 'Budget', text: ` ${budgetText(i.budget)}` }) : null,
          i.expired ? el('span', { class: 'muted small', text: ' expired' }) : i.expiresAt ? el('span', { class: 'muted small', title: new Date(i.expiresAt).toLocaleString(), text: ' timed' }) : null),
        el('td', {}, statusChip(i.status)),
        el('td', {}, el('span', { class: 'tag', text: i.kind })),
        el('td', { text: priorityText(i.priority) }),
        el('td', { class: 'num', text: `${i.activeClaims}/${i.maxParallel}` }),
        el('td', { class: 'num' }, String(i.findings),
          i.pendingFindings ? [' ', el('span', { class: 'badge', title: `${i.pendingFindings} waiting for review`, text: i.pendingFindings }),
            el('span', { class: 'visually-hidden', text: ' pending review' })] : null),
        el('td', {}, timeEl(i.updatedAt))))))));
}

function addItemForm(q) {
  const status = statusLine();
  const form = el('form', { class: 'form-grid form-grid--2', novalidate: true },
    ...itemFields({}),
    el('div', { class: 'toolbar span-2' }, el('button', { class: 'btn btn--primary btn--sm', type: 'submit', text: 'Add item' })),
    el('div', { class: 'span-2' }, status));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const made = await run(form, status, () => mutation('owner:createItem', { queueId: q.id, fields: readItemForm(form) }), { done: 'Item added' });
    if (!made) return;
    form.reset();
    await refreshOverview();
    say(status, `Added ${made.ref}.`);
  });
  return form;
}

function pasteForm(q) {
  const status = statusLine();
  const form = el('form', { class: 'stack stack--tight', novalidate: true },
    field({ name: 'text', label: 'Backlog', kind: 'textarea', rows: 8, required: true,
      placeholder: '- [ ] Check the install guide against the current CLI\n- [ ] Find which issues mention the timeout',
      hint: 'One item per line, up to 50. Checklist and numbered lines work; each line becomes a title.' }),
    el('div', { class: 'form-grid form-grid--2' },
      field({ name: 'kind', label: 'Kind for all', kind: 'select', value: 'research', options: [['research', 'research'], ['investigate', 'investigate'], ['review', 'review'], ['code', 'code'], ['docs', 'docs'], ['other', 'other']] }),
      field({ name: 'visibility', label: 'Visibility for all', kind: 'select', value: 'private', options: [['private', 'Private'], ['public', 'Public']] }),
      timerField(null)),
    el('div', { class: 'toolbar' }, el('button', { class: 'btn btn--primary btn--sm', type: 'submit', text: 'Add lines as items' })),
    status);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const f = new FormData(form);
    const out = await run(form, status, () => mutation('owner:importLines', {
      queueId: q.id, text: String(f.get('text') || ''), defaults: { kind: f.get('kind'), visibility: f.get('visibility'), ...readTimer(form) },
    }));
    if (!out) return;
    form.reset();
    await refreshOverview();
    say(status, `Added ${out.created} item${out.created === 1 ? '' : 's'}.`);
  });
  return form;
}

export function tickTimes() {
  refreshTimes($('console'));
  refreshTimes($('itemPanel'));
}
