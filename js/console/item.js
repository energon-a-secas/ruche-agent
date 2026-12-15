// The item panel: every field, edit, status, claims with lease countdowns,
// findings, and the item's timeline.
import { mutation, query } from '../backend.js';
import { $, el, say, statusChip, timeEl, priorityText, relTime } from '../utils.js';
import { budgetMark, fieldList, linkList } from '../board.js';
import { openDialog, bindDialog } from '../dialogs.js';
import { field, itemFields, readItemForm, run, statusLine } from './ui.js';
import { findingsSection, recordForm } from './findings.js';
import { stepList } from '../steps.js';
import { state } from './state.js';
import { refreshOverview } from './overview.js';

const panel = () => $('itemPanel');
const body = () => $('itemPanelBody');
const staleLine = () => $('itemPanelStale');
// Which item the panel was opened on, and from what: read when it closes.
let opened = null;
// The answer the panel's body was last drawn from, as text: what a later answer is compared with.
let drawn = null;
const there = (node) => Boolean(node?.isConnected && node.getClientRects().length);
const within = (node, root) => {
  for (let n = node; n; n = n.parentNode) if (n === root) return true;
  return false;
};

export function initItemPanel() {
  bindDialog(panel(), $('itemsSlot'));
  // The line that says the panel is behind: its one button draws what the timer last fetched.
  staleLine().addEventListener('click', (event) => {
    if (!event.target.closest('button') || !state.item) return;
    renderItem();
    // The button is gone with the line. The keyboard goes to the panel's title, not to the page.
    const title = $('itemPanelTitle');
    title.setAttribute('tabindex', '-1');
    title.focus();
  });
  $('itemPanelTitle').addEventListener('blur', (event) => event.currentTarget.removeAttribute('tabindex'));
  // What the button would clear changes as the owner types.
  for (const type of ['input', 'change']) body().addEventListener(type, () => stale(Boolean(staleLine().firstChild)));
  panel().addEventListener('close', () => {
    const was = opened;
    opened = null;
    state.itemId = null;
    state.item = null;
    drawn = null;
    stale(false);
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

// The timer's reload has two duties. It never draws over what the owner is in the middle of, and
// it never leaves the panel silently behind the service.

// Whether a field holds something other than what it was drawn with: words typed, a box ticked,
// another choice in a list. Every field here is made by field() in ui.js, which records what it
// was drawn with as its default; a list with no choice marked shows its first.
function changed(f) {
  if (f.localName === 'select') {
    const options = [...f.querySelectorAll('option')];
    const marked = options.filter((o) => o.defaultSelected);
    return options.find((o) => o.selected) !== (marked.length ? marked[marked.length - 1] : options[0]);
  }
  const type = f.getAttribute('type');
  if (type === 'checkbox' || type === 'radio') return f.checked !== f.defaultChecked;
  return String(f.value) !== String(f.defaultValue);
}
const fields = () => [...body().querySelectorAll('input, textarea, select')];
// A field in a closed disclosure is not on the screen.
function onScreen(node) {
  for (let n = node.parentNode; n && n !== body(); n = n.parentNode) {
    if (n.localName === 'details' && !n.open) return false;
  }
  return true;
}
// What the timer must not draw over: an open edit form, an open warning or an armed confirmation,
// whatever in the panel's body has the keyboard (and the button of the line below, which a redraw
// takes away), and a field on the screen that was changed and not yet sent. The panel's head is
// not drawn again, so the keyboard on Close holds nothing.
function held() {
  if (body().querySelector('[data-editing], [data-armed]')) return true;
  const at = document.activeElement;
  if (within(at, body()) || within(at, staleLine())) return true;
  return fields().some((f) => onScreen(f) && changed(f));
}

// The line in the panel's head that says the panel is behind, with the one button that draws the
// latest. The button says so when pressing it clears something, on the screen or in a closed
// form. A line that is already up keeps its nodes, so the keyboard can rest on the button and
// nothing is read out twice.
function stale(on) {
  const line = staleLine();
  if (!on) {
    if (line.firstChild) line.replaceChildren();
    return;
  }
  const label = fields().some(changed) ? 'Show the latest (clears what you entered)' : 'Show the latest';
  const button = line.querySelector('button');
  if (!button) line.replaceChildren('This item has changed since it was drawn here. ', el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: label }));
  else if (button.textContent !== label) button.textContent = label;
}

/**
 * Fetch the open item again and redraw. A quiet reload (the timer's) leaves a panel that is held
 * as it is, and says so when what the service answered is not what the panel shows.
 */
export async function reloadItem({ quiet = false } = {}) {
  const id = state.itemId;
  if (!id) return;
  try {
    const fresh = await query('owner:item', { itemId: id });
    // The panel was closed, or opened on another item, while the answer was on its way.
    if (state.itemId !== id) return;
    state.item = fresh;
    if (quiet && held()) stale(JSON.stringify(fresh) !== drawn);
    else renderItem();
  } catch (e) {
    if (!quiet && state.itemId === id) body().replaceChildren(el('div', { class: 'notice notice--error', text: e.message }));
  }
}

async function afterChange() {
  await reloadItem();
  await refreshOverview();
}

function renderItem() {
  const d = state.item;
  const i = d.item;
  drawn = JSON.stringify(d);
  stale(false);
  $('itemPanelTitle').textContent = `${i.ref}: ${i.title}`;
  const status = statusLine();
  // A section that does not apply comes back null and is left out: replaceChildren would draw it
  // as the word "null".
  $('itemPanelBody').replaceChildren(...[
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
  ].filter(Boolean));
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
// The button opens the form below it in place of itself; putting the form away brings it back.
function checklistSection(i, rounds) {
  if (!i.steps?.length) return null;
  const status = statusLine();
  const close = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', dataset: { closeRound: '1' }, text: `Close round ${i.round} and start the next` });
  // Hidden while empty: the section is a grid, and an empty row would still take a gap.
  const slot = el('div', { hidden: true });
  close.addEventListener('click', (event) => {
    // The second click of a double click lands on whatever the first one drew under the pointer.
    if (event.detail > 1) return;
    const form = roundForm(i, status, () => {
      slot.replaceChildren();
      slot.hidden = true;
      close.hidden = false;
      close.focus();
    });
    say(status, '');
    close.hidden = true;
    slot.replaceChildren(form);
    slot.hidden = false;
    form.querySelector('textarea').focus();
  });
  return el('section', { class: 'panel__section', 'aria-labelledby': 'stepsTitle' },
    el('h3', { id: 'stepsTitle', text: 'Checklist' }),
    stepList(i, { title: `Round ${i.round}`, round: false }),
    el('div', { class: 'toolbar' }, close),
    slot,
    status,
    rounds.length
      ? el('details', {}, el('summary', { text: `Earlier rounds (${rounds.length})` }),
        rounds.map((r) => el('div', { class: 'round' },
          // A note may run over several lines; its own element keeps them (.round__note).
          el('p', { class: 'small' }, `Round ${r.round}: ${r.progress.done + r.progress.skipped} of ${r.progress.total} ticked, closed `, timeEl(r.closedAt), ` by ${r.closedBy}`, r.note ? ['. ', el('span', { class: 'round__note', text: r.note })] : null),
          stepList({ steps: r.steps, progress: r.progress, round: r.round }, { title: `Round ${r.round}`, round: false }))))
      : null);
}

// The longest note the service keeps with a closed round; it refuses a longer one (too_large).
const ROUND_NOTE_MAX = 1000;

/**
 * What closing round N asks for: what it does, an optional note, and the two buttons. While it is
 * on the page it carries data-editing, as an open Edit item does, so the timer's reload never draws
 * over it, typed in or not. The note is a textarea: Enter there writes a new line and sends
 * nothing; the form is sent with its button. `shut` takes the form away and gives the keyboard back.
 */
function roundForm(i, status, shut) {
  const noteField = field({ name: 'roundNote', label: 'Note for the record (optional)', kind: 'textarea', rows: 2, maxlength: ROUND_NOTE_MAX,
    hint: `Up to ${ROUND_NOTE_MAX} characters, kept with this run.` });
  const note = noteField.querySelector('textarea');
  const what = el('p', { class: 'small', id: `${note.id}-what`, text: `Closing round ${i.round}. Every step goes back to "to do" and this run is kept below.` });
  note.setAttribute('aria-describedby', `${what.id} ${note.getAttribute('aria-describedby')}`);
  const send = el('button', { type: 'submit', class: 'btn btn--primary btn--sm', text: `Close round ${i.round}` });
  const cancel = el('button', { type: 'button', class: 'btn btn--secondary btn--sm', text: 'Cancel' });
  const form = el('form', { class: 'stack stack--tight', novalidate: true, dataset: { editing: '1' } },
    what, noteField, el('div', { class: 'toolbar' }, send, cancel));
  // From the press until the service has answered, and for good once it said yes: a second press,
  // or a submit that reaches the form some other way, sends nothing.
  let sending = false;
  const away = () => {
    if (sending) return;
    say(status, '');
    shut();
  };
  cancel.addEventListener('click', away);
  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    // This Escape puts the form away, not the panel around it.
    event.preventDefault();
    event.stopPropagation();
    away();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (sending) return;
    sending = true;
    const text = note.value.trim();
    const done = await run(form, status, async () => {
      // The panel is held while this form is open, so the round it names may be over: another tab
      // or key closed it. newRound closes whatever round is open, so sending now would close the
      // next one under this one's number and with this one's note. Ask first, and send nothing.
      const fresh = await query('owner:item', { itemId: i.id });
      if (fresh?.item?.round !== i.round) {
        if (state.itemId === i.id) {
          state.item = fresh;
          stale(true);
        }
        throw new Error(`Round ${i.round} is already closed: this item is in round ${fresh?.item?.round} now. Nothing was sent. Show the latest to see it.`);
      }
      return mutation('owner:updateItem', { itemId: i.id, fields: { newRound: true, roundNote: text || undefined } });
    }, { done: `Round ${i.round} closed` });
    if (!done) {
      // Refused: the message is in the status line, and the note stays as it was typed.
      sending = false;
      return;
    }
    send.disabled = true;
    await afterChange();
    // The panel was drawn again and this form went with it: the keyboard goes to the next round's
    // button, not to the top of the page.
    body().querySelector('[data-close-round]')?.focus();
  });
  return form;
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

