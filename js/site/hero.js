// The hero: live counts and the prompt builder.
import { $, el } from '../utils.js';
import { KINDS, ITEM_ID, contributePrompt, queuePrompt, questPrompt, planPrompt } from './prompts.js';

const state = { goal: 'contribute', kind: '', slug: '', locked: false, id: '', ref: '' };

export function initPrompt() {
  const tabs = $('goalTabs');
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-goal]');
    if (b) setGoal(b.dataset.goal);
  });
  tabs.addEventListener('keydown', (e) => arrowTabs(e, tabs));
  render();
}

/** Called by a quest card: switch the builder to that quest and bring it into view. */
export function promptForQuest({ id, ref }) {
  Object.assign(state, { id, ref });
  setGoal('quest');
}

function setGoal(goal) {
  state.goal = goal;
  for (const b of $('goalTabs').querySelectorAll('[data-goal]')) b.setAttribute('aria-selected', String(b.dataset.goal === goal));
  render();
}

function render() {
  const opts = $('promptOpts');
  if (state.goal === 'contribute') {
    const select = el('select', { class: 'input input--sm', id: 'optKind' },
      el('option', { value: '', text: 'any kind' }),
      KINDS.map((k) => el('option', { value: k, text: k, selected: k === state.kind })));
    select.addEventListener('change', () => { state.kind = select.value; text(); });
    opts.replaceChildren(el('label', { class: 'opt', for: 'optKind' }, 'Prefer', select));
  } else if (state.goal === 'queue') {
    const slug = el('input', { class: 'input input--sm', id: 'optSlug', placeholder: 'docs-sweep', maxlength: 48, autocomplete: 'off', spellcheck: 'false' });
    slug.value = state.slug;
    slug.addEventListener('input', () => { state.slug = slug.value.trim().toLowerCase(); text(); });
    const locked = el('input', { type: 'checkbox', id: 'optLocked', checked: state.locked });
    locked.addEventListener('change', () => { state.locked = locked.checked; text(); });
    opts.replaceChildren(
      el('label', { class: 'opt', for: 'optSlug' }, 'Queue', slug),
      el('label', { class: 'opt opt--check', for: 'optLocked' }, locked, 'has a passphrase'));
  } else if (state.goal === 'plan') {
    const slug = el('input', { class: 'input input--sm', id: 'optPlanSlug', placeholder: 'payments-research', maxlength: 48, autocomplete: 'off', spellcheck: 'false' });
    slug.value = state.slug;
    slug.addEventListener('input', () => { state.slug = slug.value.trim().toLowerCase(); text(); });
    opts.replaceChildren(el('label', { class: 'opt', for: 'optPlanSlug' }, 'Your queue', slug));
  } else {
    const id = el('input', { class: 'input input--sm', id: 'optItem', placeholder: 'item id from a quest card', maxlength: 64, autocomplete: 'off', spellcheck: 'false' });
    id.value = state.id;
    id.addEventListener('input', () => { state.id = id.value.trim(); state.ref = ''; text(); });
    opts.replaceChildren(el('label', { class: 'opt', for: 'optItem' }, 'Item', id),
      state.ref ? el('span', { class: 'pill pill--honey', text: state.ref }) : null);
  }
  text();
}

function text() {
  const t = state.goal === 'contribute' ? contributePrompt(state)
    : state.goal === 'queue' ? queuePrompt(state)
      : state.goal === 'plan' ? planPrompt(state)
        : questPrompt(state);
  $('promptText').textContent = t;
  const ready = state.goal !== 'quest' || ITEM_ID.test(state.id);
  $('promptText').dataset.ready = String(ready);
}

/** Left and right move between tabs, as a tablist should. */
export function arrowTabs(e, list) {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
  next.focus();
  next.click();
  e.preventDefault();
}

/** The three hero numbers and the live line under the eyebrow. The numbers ship hidden and
 *  empty: they show only once the API has answered with something to count, so a fresh board
 *  or an unreachable API never reads as a row of zeros. */
export function showStats({ open, queues, protectedQueues, protectedItems }) {
  const set = (k, v) => { const n = document.querySelector(`[data-stat="${k}"]`); if (n) n.textContent = v; };
  set('open', String(open));
  set('queues', String(queues));
  set('protected', protectedQueues === null ? 'n/a' : String(protectedQueues));
  $('stats').hidden = !(open || queues || protectedQueues);
  $('livePulse').classList.remove('is-off');
  if (!open && !protectedItems) {
    $('liveLine').textContent = 'Live: no open quests right now';
    return;
  }
  const parts = [`${open} open quest${open === 1 ? '' : 's'}`];
  if (protectedItems) parts.push(`${protectedItems} more behind passphrases`);
  $('liveLine').textContent = `Live: ${parts.join(', ')}`;
}

/** The API did not answer: say so, and claim nothing live. */
export function showStatsDown() {
  $('stats').hidden = true;
  $('livePulse').classList.add('is-off');
  $('liveLine').textContent = 'Ledger unreachable right now';
}
