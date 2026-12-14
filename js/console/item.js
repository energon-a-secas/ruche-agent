// The item panel: every field, edit, status, claims with lease countdowns,
// findings, and the item's timeline.
import { mutation, query } from '../backend.js';
import { $, el, statusChip, timeEl, priorityText, relTime } from '../utils.js';
import { budgetMark, fieldList, linkList } from '../board.js';
import { openDialog, bindDialog } from '../dialogs.js';
import { itemFields, readItemForm, run, statusLine } from './ui.js';
import { findingsSection, recordForm } from './findings.js';
import { stepList } from '../steps.js';
import { state } from './state.js';
import { refreshOverview } from './overview.js';

const panel = () => $('itemPanel');
// Which item the panel was opened on, and from what: read when it closes.
let opened = null;
const there = (node) => Boolean(node?.isConnected && node.getClientRects().length);

export function initItemPanel() {
  bindDialog(panel(), $('itemsSlot'));
  panel().addEventListener('close', () => {
    const was = opened;
    opened = null;
    state.itemId = null;
    state.item = null;
    // The dialog gives focus back to the button it came from. Every action in the panel, and the
    // console's timer, draw the list behind it again, and then that button is gone and the focus
    // is at the top of the page. Go to the same item's row, or to the queue's heading.
    if (!was || there(was.opener) || state.view !== 'queue') return;
    const row = [...$('itemsSlot').querySelectorAll('button')].find((b) => b.dataset.item === was.id);
    (row || $('queueName'))?.focus();
  });
}

/** findingId: bring that finding into view once the item is drawn (from "Needs you"). */
export async function openItem(id, opener, { findingId = null } = {}) {
  state.itemId = id;
  opened = { id, opener };
  $('itemPanelTitle').textContent = 'Loading item';
  $('itemPanelBody').replaceChildren(el('p', { class: 'muted', text: 'Loading.' }));
  openDialog(panel(), opener);
  await reloadItem();
  if (!findingId || state.itemId !== id) return;
  const card = [...panel().querySelectorAll('.finding[data-finding]')].find((n) => n.dataset.finding === findingId);
  card?.scrollIntoView({ block: 'start' });
  card?.focus({ preventScroll: true });
}

// What the timer's reload must not draw over: an open edit form, a field that has the keyboard,
// and words typed into a field and not yet sent. Every field in the panel is made by field() in
// ui.js, which records what it was drawn with as its default.
function inUse() {
  const p = panel();
  if (p.querySelector('[data-editing]')) return true;
  const at = document.activeElement;
  let inside = false;
  for (let n = at; n && !inside; n = n.parentNode) inside = n === p;
  if (inside && ['input', 'textarea', 'select'].includes(at.localName)) return true;
  return [...p.querySelectorAll('input, textarea')].some((f) => f.type !== 'checkbox' && String(f.value) !== String(f.defaultValue));
}

/** Fetch the open item again and redraw. A quiet reload leaves a panel that is in use as it is. */
export async function reloadItem({ quiet = false } = {}) {
  if (!state.itemId) return;
  try {
    state.item = await query('owner:item', { itemId: state.itemId });
    if (quiet && inUse()) return;
    renderItem();
  } catch (e) {
    if (!quiet) $('itemPanelBody').replaceChildren(el('div', { class: 'notice notice--error', text: e.message }));
  }
}

async function afterChange() {
  await reloadItem();
  await refreshOverview();
}

function renderItem() {
  const d = state.item;
  const i = d.item;
  $('itemPanelTitle').textContent = `${i.ref}: ${i.title}`;
  const status = statusLine();
  $('itemPanelBody').replaceChildren(
    el('div', { class: 'meta' }, statusChip(i.status), el('span', { class: 'tag', text: i.kind }),
      el('span', { text: priorityText(i.priority) }),
      el('span', { text: i.visibility === 'public' ? 'Public item' : 'Private item' }),
      i.needsAccess ? el('span', { text: 'Needs project access' }) : null,
      i.lapses ? el('span', { text: `${i.lapses} lapsed lease${i.lapses === 1 ? '' : 's'}` }) : null,
      budgetMark(i.budget),
      i.expiresAt ? el('span', { title: new Date(i.expiresAt).toLocaleString() }, i.expired ? 'Timer ran out ' : 'Visible until ', i.expired ? timeEl(i.expiresAt) : new Date(i.expiresAt).toLocaleString()) : null,
      el('span', {}, 'Created ', timeEl(i.createdAt)),
      el('span', {}, 'Updated ', timeEl(i.updatedAt))),
    statusButtons(i, status),
    status,
    el('section', { class: 'panel__section', 'aria-label': 'Details' },
      fieldList([
        ['Brief', i.brief], ['Done when', i.doneWhen], ['Boundaries', i.boundaries],
        ['Private context', i.context], ['References', linkList(i.refs)],
        ['Tags', i.tags?.length ? el('span', { class: 'meta' }, i.tags.map((t) => el('span', { class: 'tag', text: t }))) : null],
        ['Slots', `${i.activeClaims} of ${i.maxParallel} taken`],
      ]),
      editDisclosure(i)),
    checklistSection(i, d.rounds || []),
    claimsSection(d.claims || []),
    findingsSection(d.findings, { onChange: afterChange }),
    el('section', { class: 'panel__section', 'aria-labelledby': 'recordTitle' },
      el('h3', { id: 'recordTitle', text: 'Record a finding' }),
      recordForm(i, { onDone: afterChange })),
    timeline(d.events || []),
  );
}

function statusButtons(i, status) {
  const set = (to) => async (event) => {
    // The second click of a double click: by then the buttons were drawn again with other widths,
    // and it can land on the neighbour of the one that was pressed.
    if (event.detail > 1) return;
    await run(event.currentTarget, status, () => mutation('owner:updateItem', { itemId: i.id, fields: { status: to } }), { done: `Marked ${to}` });
    await afterChange();
  };
  const btn = (to, text, cls) => {
    const b = el('button', { type: 'button', class: `btn btn--sm ${cls}`, text, disabled: i.status === to });
    b.addEventListener('click', set(to));
    return b;
  };
  return el('div', { class: 'toolbar', role: 'group', 'aria-label': 'Set status' },
    btn('open', i.status === 'open' ? 'Open' : 'Reopen', 'btn--secondary'),
    btn('done', 'Mark done', 'btn--primary'),
    btn('dropped', 'Drop', 'btn--secondary'));
}

function editDisclosure(i) {
  const status = statusLine();
  const form = el('form', { class: 'form-grid form-grid--2', novalidate: true },
    ...itemFields(i),
    el('div', { class: 'toolbar span-2' }, el('button', { class: 'btn btn--primary btn--sm', type: 'submit', text: 'Save changes' })),
    el('div', { class: 'span-2' }, status));
  const details = el('details', { class: 'sheet' }, el('summary', { text: 'Edit item' }), el('div', { class: 'sheet__inner' }, form));
  details.addEventListener('toggle', () => {
    if (details.open) details.dataset.editing = '1';
    else delete details.dataset.editing;
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const saved = await run(form, status, () => mutation('owner:updateItem', { itemId: i.id, fields: readItemForm(form, i) }), { done: 'Item saved' });
    if (saved) await afterChange();
  });
  return details;
}

// The standing checklist, the button that closes this run and starts the next, and the runs kept.
function checklistSection(i, rounds) {
  if (!i.steps?.length) return null;
  const status = statusLine();
  const close = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: `Close round ${i.round} and start the next` });
  close.addEventListener('click', async () => {
    const note = window.prompt(`Closing round ${i.round}. Every step goes back to "to do" and this run is kept below. A note for the record (optional):`, '');
    if (note === null) return;
    const done = await run(close, status, () => mutation('owner:updateItem', { itemId: i.id, fields: { newRound: true, roundNote: note || undefined } }), { done: `Round ${i.round} closed` });
    if (done) await afterChange();
  });
  return el('section', { class: 'panel__section', 'aria-labelledby': 'stepsTitle' },
    el('h3', { id: 'stepsTitle', text: 'Checklist' }),
    stepList(i, { title: `Round ${i.round}` }),
    el('div', { class: 'toolbar' }, close),
    status,
    rounds.length
      ? el('details', {}, el('summary', { text: `Earlier rounds (${rounds.length})` }),
        rounds.map((r) => el('div', { class: 'round' },
          el('p', { class: 'small' }, `Round ${r.round}: ${r.progress.done + r.progress.skipped} of ${r.progress.total} ticked, closed `, timeEl(r.closedAt), ` by ${r.closedBy}`, r.note ? `. ${r.note}` : ''),
          stepList({ steps: r.steps, progress: r.progress, round: r.round }, { title: `Round ${r.round}` }))))
      : null);
}

function claimsSection(claims) {
  return el('section', { class: 'panel__section', 'aria-labelledby': 'claimsTitle' },
    el('h3', { id: 'claimsTitle', text: `Active claims (${claims.length})` }),
    claims.length
      ? el('ul', { class: 'claims' }, claims.map((c) => el('li', {},
        el('strong', { text: c.agent }),
        el('span', {}, 'claimed ', timeEl(c.createdAt)),
        el('span', { class: 'lease', dataset: { until: c.leaseUntil }, title: new Date(c.leaseUntil).toLocaleString(), text: leaseText(c.leaseUntil) }))))
      : el('p', { class: 'muted small', text: 'No agent holds this item right now.' }));
}

export function leaseText(until, now = Date.now()) {
  const s = Math.round((until - now) / 1000);
  if (s <= 0) return 'lease lapsed, waiting for the reaper';
  const m = Math.floor(s / 60);
  return `lease ends in ${m ? `${m} min ` : ''}${s % 60} s`;
}

/** Called every second while the panel is open. */
export function tickLeases() {
  if (!panel()?.open) return;
  const now = Date.now();
  panel().querySelectorAll('.lease[data-until]').forEach((n) => {
    const until = Number(n.dataset.until);
    n.textContent = leaseText(until, now);
    n.dataset.urgent = String(until - now < 120000);
  });
}

function timeline(events) {
  return el('section', { class: 'panel__section', 'aria-labelledby': 'timelineTitle' },
    el('h3', { id: 'timelineTitle', text: 'Timeline' }),
    events.length
      ? el('ol', { class: 'timeline' }, events.map((e) => el('li', {},
        el('time', { datetime: new Date(e.at).toISOString(), title: new Date(e.at).toLocaleString(), dataset: { at: e.at }, text: relTime(e.at) }),
        el('span', {}, el('span', { class: 'ev-type', text: e.type }), ' by ', e.actor,
          e.detail ? el('span', { class: 'ev-detail muted', text: `: ${e.detail}` }) : null))))
      : el('p', { class: 'muted small', text: 'Nothing has happened yet.' }));
}

