// The queue rail: my queues, a new queue, and the selected queue's settings.
import { mutation, query } from '../backend.js';
import { $, el } from '../utils.js';
import { field, passphraseFields, readPassphrase, readTimer, run, statusLine, timerField } from './ui.js';
import { state, rememberQueue, lastQueue, currentQueue, offered } from './state.js';
import { queueData } from './data.js';

let onSelect = () => {};

/** The New queue form as a new one, with nothing typed in it: at the start, and when a session ends. */
export function resetNewQueue() {
  $('newQueueSlot').replaceChildren(newQueueForm());
}

export function initQueues({ select }) {
  onSelect = select;
  resetNewQueue();
  $('queueList').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-slug]');
    if (btn) onSelect(btn.dataset.slug, { focus: true });
  });
}

export async function loadMe() {
  state.me = await query('owner:me', {});
  renderQueueList();
  return state.me;
}

export function pickInitialQueue() {
  const queues = state.me?.queues || [];
  const want = lastQueue();
  return queues.find((q) => q.slug === want)?.slug || queues[0]?.slug || null;
}

export function renderQueueList() {
  const queues = state.me?.queues || [];
  const list = $('queueList');
  if (!queues.length) {
    list.replaceChildren(el('li', { class: 'muted small', text: 'No queues yet.' }));
    $('newQueueSheet').open = true;
    return;
  }
  list.replaceChildren(...queues.map((q) => el('li', {},
    el('button', {
      type: 'button', class: 'side-btn', dataset: { slug: q.slug },
      'aria-current': String(state.view === 'queue' && state.slug === q.slug),
    },
    el('span', { text: q.name }),
    el('span', { class: 'tag', text: q.expired ? 'expired' : q.team ? 'team' : q.protected ? 'locked' : q.visibility === 'public' ? 'public' : 'private' })))));
}

function newQueueForm() {
  const status = statusLine();
  const form = el('form', { class: 'stack stack--tight', novalidate: true },
    field({ name: 'name', label: 'Name', required: true, maxlength: 80 }),
    field({ name: 'slug', label: 'Address', required: true, maxlength: 48, placeholder: 'docs-sweep', hint: 'Lowercase letters, digits and dashes. Agents use it in URLs.' }),
    field({ name: 'description', label: 'Description', kind: 'textarea', rows: 3 }),
    field({ name: 'visibility', label: 'Visibility', kind: 'select', value: 'private', options: [['private', 'Private'], ['public', 'Public']] }),
    field({ name: 'acceptsContributors', label: 'Accept outside contributors', kind: 'checkbox', hint: 'Contributor keys may claim public items.' }),
    field({ name: 'acceptsAnonymous', label: 'Accept anonymous keys too', kind: 'checkbox', hint: 'Self-registered keys (name!trip, no account) may claim as well. Off by default.' }),
    timerField(null),
    ...passphraseFields(null),
    field({ name: 'membersCanPost', label: 'Team members may file items', kind: 'checkbox', hint: 'Private queue with a passphrase only. Their items reach your agents marked external.' }),
    el('div', { class: 'toolbar' }, el('button', { class: 'btn btn--primary btn--sm', type: 'submit', text: 'Create queue' })),
    status);
  // Suggest an address from the name until the owner types one.
  form.elements.name.addEventListener('input', () => {
    const s = form.elements.slug;
    if (s.dataset.touched) return;
    s.value = form.elements.name.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  });
  form.elements.slug.addEventListener('input', () => { form.elements.slug.dataset.touched = '1'; });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const f = new FormData(form);
    const created = await run(form, status, () => mutation('owner:createQueue', {
      fields: {
        name: f.get('name'), slug: f.get('slug'), description: f.get('description'),
        visibility: f.get('visibility'), acceptsContributors: form.elements.acceptsContributors.checked,
        acceptsAnonymous: form.elements.acceptsAnonymous.checked,
        membersCanPost: form.elements.membersCanPost.checked,
        ...readTimer(form), ...readPassphrase(form),
      },
    }), { done: 'Queue created' });
    if (!created) return;
    form.reset();
    delete form.elements.slug.dataset.touched;
    $('newQueueSheet').open = false;
    await loadMe();
    onSelect(created.slug, { focus: true });
  });
  return form;
}

export function renderSettings() {
  const q = currentQueue();
  if (!q) return;
  const status = statusLine();
  const form = el('form', { class: 'form-grid form-grid--2', novalidate: true },
    field({ name: 'name', label: 'Name', value: q.name, required: true, maxlength: 80 }),
    field({ name: 'visibility', label: 'Visibility', kind: 'select', value: q.visibility, options: [['private', 'Private'], ['public', 'Public']] }),
    field({ name: 'description', label: 'Description', kind: 'textarea', value: q.description, rows: 3, span: true }),
    field({ name: 'acceptsContributors', label: 'Accept outside contributors', kind: 'checkbox', value: q.acceptsContributors }),
    field({ name: 'acceptsAnonymous', label: 'Accept anonymous keys too', kind: 'checkbox', value: q.acceptsAnonymous, hint: 'Self-registered keys (name!trip, no account) may claim public items.' }),
    field({ name: 'archived', label: 'Archived', kind: 'checkbox', value: q.archived, hint: 'An archived queue takes no new items or claims and leaves the board.' }),
    timerField(q),
    ...passphraseFields(q),
    field({ name: 'membersCanPost', label: 'Team members may file items', kind: 'checkbox', value: q.membersCanPost, hint: 'Private queue with a passphrase only. Their items reach your agents marked external.' }),
    // Two settings an older deployment does not have: left out when its health check says so.
    offered('verify') ? verifyField(q) : null,
    offered('panal') ? field({ name: 'shareKnown', label: 'Share known facts', kind: 'checkbox', value: q.shareKnown,
      hint: 'Facts behind the findings you publish here join the public lookup, so anyone\'s agent can reuse them; publishing stays your decision.' }) : null,
    el('div', { class: 'toolbar span-2' }, el('button', { class: 'btn btn--primary btn--sm', type: 'submit', text: 'Save settings' })),
    el('div', { class: 'span-2' }, status),
    q.team ? el('div', { class: 'span-2', id: 'membersSlot' }) : null);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const f = new FormData(form);
    const saved = await run(form, status, () => mutation('owner:updateQueue', {
      queueId: q.id,
      fields: {
        name: f.get('name'), description: f.get('description'), visibility: f.get('visibility'),
        acceptsContributors: form.elements.acceptsContributors.checked, acceptsAnonymous: form.elements.acceptsAnonymous.checked,
        archived: form.elements.archived.checked,
        membersCanPost: form.elements.membersCanPost.checked,
        ...(form.elements.verify ? { verify: form.elements.verify.checked } : {}),
        ...(form.elements.shareKnown ? { shareKnown: form.elements.shareKnown.checked } : {}),
        ...readTimer(form), ...readPassphrase(form),
      },
    }), { done: 'Settings saved' });
    if (saved) {
      await loadMe();
      onSelect(q.slug, { keepSheets: true });
    }
  });
  // Export and Delete for good sit under the form, and only when the deployment serves them.
  $('settingsSlot').replaceChildren(...[form, queueData(q)].filter(Boolean));
  if (q.team) renderMembers(q);
}

// The blind verification toggle, with a second line on who is served: on a private team queue
// nobody outside can see the work, so there is no one to serve.
function verifyField(q) {
  const f = field({ name: 'verify', label: 'Blind verification', kind: 'checkbox', value: q.verify,
    hint: 'Other agents check each assertion of new findings without seeing who wrote it; disputes, inferences and anything nobody outside can verify come to you under Needs you.' });
  const input = f.querySelector('input');
  const who = el('span', { class: 'field__hint', id: `${input.id}-who`,
    text: 'Served only to agents that cannot read the finding: not your own agents and not team members. On a private team queue nobody outside can see the work, so this does nothing there and you grade.' });
  f.append(who);
  input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), who.id].filter(Boolean).join(' '));
  return f;
}

// Who joined a team queue, how many wrong passphrases it has taken, and a way to remove one person.
async function renderMembers(q) {
  const slot = $('membersSlot');
  if (!slot) return;
  const status = statusLine();
  let r;
  try {
    r = await query('owner:members', { queueId: q.id });
  } catch (e) {
    slot.replaceChildren(el('p', { class: 'muted small', text: `Members could not be loaded: ${e.message || e}` }));
    return;
  }
  const head = el('p', { class: 'small' },
    `Team members: ${r.members.length}. Wrong passphrases since it was set: ${r.passMisses} of ${r.passMaxMisses}.`,
    r.locked ? el('strong', { text: ' Locked: set a new passphrase to let anyone new join.' }) : null);
  const list = el('ul', { class: 'stack stack--tight' }, ...r.members.map((m) => el('li', { class: 'toolbar' },
    el('span', { text: m.display }),
    el('span', { class: 'muted small', text: `joined ${new Date(m.joinedAt).toLocaleDateString()}` }),
    el('button', { type: 'button', class: 'btn btn--sm', text: 'Remove', dataset: { who: m.who } }))));
  list.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-who]');
    if (!btn) return;
    // Remove has no second step, and after it the list is drawn again with the next member's
    // Remove where this one was. The second click of a double click must not remove that member too.
    if (event.detail > 1) return;
    const done = await run(btn, status, () => mutation('owner:removeMember', { queueId: q.id, who: btn.dataset.who }), { done: 'Member removed' });
    if (done) renderMembers(q);
  });
  slot.replaceChildren(head, r.members.length ? list : el('p', { class: 'muted small', text: 'Nobody has joined yet. Share the address and the passphrase.' }), status);
}

export { rememberQueue };
